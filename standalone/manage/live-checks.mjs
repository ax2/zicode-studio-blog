import { SaxesParser } from "saxes";
import { MiB, fail } from "../files.mjs";
import { destination } from "./rules.mjs";
import { applyStats, siteOrigin } from "./catalog.mjs";

// Every URL below is a constant. Menu targets, configured canonical URLs and
// links inside the responses are data, never a source for a follow-up request.
const json = /^application\/json\b/i;
const xml = /^(?:(?:application|text)\/xml|application\/rss\+xml)\b/i;
const plain = /^text\/plain\b/i;
const sources = {
  search: ["search-index.json", json, 8 * MiB],
  index: ["sitemap-index.xml", xml, 128 * 1024],
  sitemap: ["sitemap-0.xml", xml, 8 * MiB],
  rss: ["rss.xml", xml, 8 * MiB],
  robots: ["robots.txt", plain, 128 * 1024],
  guide: ["llms.txt", plain, 4 * MiB],
  views: ["view-counts.json", json, 4 * MiB],
};
const requireValid = condition => { if (!condition) fail("blog_settings_stats"); };
const validSlug = slug => typeof slug === "string" && /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,239}$/u.test(slug);

function boundOrigin(site) {
  const origin = site.liveOrigin;
  requireValid(origin && origin !== "https://preview.invalid" && origin === siteOrigin(site.dir));
  return origin;
}

async function read(origin, id, request) {
  // The weekly ranking is requested separately from the seven health checks.
  const [path, type, max] = id === "weekly" ? ["popular-posts.json", json, 256 * 1024] : sources[id];
  const response = await request(origin + "/" + path, {
    signal: AbortSignal.timeout(10000), redirect: "error", credentials: "omit", cache: "no-store",
  });
  if (response.status !== 200 || !type.test(response.headers.get("content-type") ?? "") ||
    Number(response.headers.get("content-length")) > max) {
    await response.body?.cancel();
    return { state: response.status === 404 ? "absent" : response.status === 200 ? "invalid" : "unavailable" };
  }
  const version = response.headers.get("x-blog-version");
  const chunks = [];
  let size = 0;
  for await (const part of response.body) {
    if ((size += part.length) > max) return { state: "invalid" };
    chunks.push(part);
  }
  return { state: "ok", text: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    version: /^[a-f0-9]{64}$/.test(version ?? "") ? version : "" };
}

function paths(text, field, origin) {
  const parser = new SaxesParser();
  const stack = [], result = new Map();
  const expected = field.split("/");
  let content = null, count = 0;
  parser.on("doctype", () => requireValid(false));
  parser.on("opentag", node => {
    requireValid(stack.length < 32 && ++count <= 200000 && content === null);
    stack.push(node.name);
    if (stack.length === 1) requireValid(stack[0] === expected[0]);
    if (stack.length === expected.length && stack.every((name, i) => name === expected[i])) content = "";
  });
  const append = part => {
    if (content !== null) {
      requireValid(content.length + part.length <= 2048);
      content += part;
    }
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    if (content !== null) {
      const url = content.trim();
      const entry = destination(url, origin);
      requireValid(url.startsWith(origin + "/") && !/[?#]/.test(url) && entry?.local && !result.has(entry.path));
      result.set(entry.path, new URL(url).pathname);
      content = null;
    }
    stack.pop();
  });
  parser.write(text).close();
  requireValid(result.size > 0);
  return result;
}

function parse(id, text, origin) {
  if (id === "search") {
    const entries = JSON.parse(text);
    requireValid(Array.isArray(entries) && entries.length <= 25000);
    const posts = new Set();
    for (const post of entries) {
      if (post?.lang && !/^zh(-cn)?$/i.test(post.lang)) continue;
      requireValid(validSlug(post?.slug) && !posts.has(post.slug));
      posts.add(post.slug);
    }
    requireValid(!entries.length || posts.size > 0);
    return posts;
  }
  if (id === "index") {
    const maps = paths(text, "sitemapindex/sitemap/loc", origin);
    requireValid(maps.size === 1 && maps.has("/sitemap-0.xml"));
  }
  if (id === "sitemap") return paths(text, "urlset/url/loc", origin);
  if (id === "rss") return paths(text, "rss/channel/item/link", origin);
  if (id === "robots") {
    const lines = text.split(/\r?\n/).map(line => line.split("#", 1)[0].trim());
    requireValid(lines.some(line => /^sitemap:\s*/i.test(line) &&
      line.replace(/^sitemap:\s*/i, "") === origin + "/sitemap-index.xml"));
    let all = false;
    for (const line of lines) {
      if (/^user-agent:/i.test(line)) all = /^user-agent:\s*\*$/i.test(line);
      if (all && /^disallow:\s*\/$/i.test(line)) requireValid(false);
    }
  }
  if (id === "guide") {
    requireValid(/^#\s+\S/.test(text));
    const links = new Set();
    for (const [, url] of text.matchAll(/\]\((https:\/\/[^\s()]{1,1024})\)/g)) {
      const entry = destination(url, origin);
      if (entry?.local && url.startsWith(origin + "/")) links.add(entry.path);
    }
    requireValid(links.size > 0);
    return links;
  }
  if (id === "views") {
    const counts = JSON.parse(text);
    const values = counts?.posts ?? counts;
    // Allow zero as a real measurement. A broken response must not erase an
    // earlier successful reading or masquerade as an empty catalog.
    requireValid(values && !Array.isArray(values) && typeof values === "object" &&
      Object.keys(values).some(slug => validSlug(slug) && Number.isSafeInteger(values[slug]) && values[slug] >= 0));
    return counts;
  }
}

export async function liveStats(site, posts, request = fetch) {
  const origin = boundOrigin(site);
  try {
    const { state, text } = await read(origin, "views", request);
    requireValid(state === "ok");
    return applyStats(posts, parse("views", text, origin));
  } catch { fail("blog_settings_stats"); }
}

// A timestamp without a timezone would change its meaning on another editor's machine.
function weeklyTime(value) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) : NaN;
}

async function weeklyCandidates(origin, posts, request) {
  const { state, text } = await read(origin, "weekly", request);
  requireValid(state === "ok");
  const data = JSON.parse(text);
  requireValid(data?.version === 1 && data.window_days === 7 && typeof data.ready === "boolean");
  if (!data.ready) return { state: "waiting", items: [] };
  const { generated_at: generated, actual_window_hours: hours } = data;
  const generatedAt = weeklyTime(generated);
  const baseline = weeklyTime(data.baseline_at);
  requireValid(Number.isFinite(generatedAt) && generatedAt <= Date.now() + 300000 && Number.isFinite(baseline) &&
    Number.isFinite(hours) && Math.abs(hours - 168) <= 12 && Math.abs((generatedAt - baseline) / 3600000 - hours) <= 0.1);
  const weekly = data.locales?.zh;
  requireValid(Array.isArray(weekly) && weekly.length <= 20);
  const known = new Set(posts.map(post => post.slug));
  const items = [];
  let skipped = 0, invalid = 0;
  for (const entry of weekly) {
    // Use the editor's public catalog for titles and never follow URLs from statistics.
    if (!validSlug(entry?.slug) || typeof entry.title !== "string" || !entry.title.trim() ||
        !Number.isSafeInteger(entry.views) || entry.views < 0) {
      invalid++;
      continue;
    }
    if (!known.delete(entry.slug)) {
      skipped++;
      continue;
    }
    items.push({ slug: entry.slug, views: entry.views });
  }
  requireValid(!weekly.length || invalid < weekly.length);
  return { state: "ready", generated: new Date(generatedAt).toISOString(), hours, items, skipped: skipped + invalid,
    stale: Date.now() - generatedAt > 36 * 3600000 };
}

export async function liveWeekly(site, posts, request = fetch) {
  const origin = boundOrigin(site);
  const [weekly, totals] = await Promise.all([
    weeklyCandidates(origin, posts, request).catch(() => ({ state: "unavailable", items: [] })),
    liveStats(site, posts, request).catch(() => undefined),
  ]);
  return { ...weekly, totals };
}

export async function liveChecks(site, posts, request = fetch) {
  const origin = boundOrigin(site);
  const ids = Object.keys(sources);
  const records = await Promise.all(ids.map(async id => {
    try {
      const { state, text, version } = await read(origin, id, request);
      if (state !== "ok") return { state };
      try { return { state, version, value: parse(id, text, origin) }; }
      catch { return { state: "invalid" }; }
    } catch { return { state: "unavailable" }; }
  }));
  const result = Object.fromEntries(ids.map((id, i) => [id, records[i]]));
  const states = Object.fromEntries(ids.map(id => [id, result[id].state]));
  const versions = new Set(["search", "index", "sitemap", "rss", "guide"].map(id => result[id].version).filter(Boolean));
  const catalog = result.search.value;
  const slugs = catalog && Array.from(catalog);
  const local = new Set(posts.map(p => p.slug));
  const online = slugs?.map(slug => ({ slug }));
  const counts = result.views.value;
  const values = counts && online && applyStats(online, counts).views;
  const coverage = {};
  for (const id of ["sitemap", "rss", "guide", "views"]) {
    const set = result[id].value;
    if (!set || !slugs) continue;
    const missing = slugs.filter(slug => id === "views" ? !Object.hasOwn(values, slug) : !set.has("/blog/" + slug));
    coverage[id] = { measured: slugs.length - missing.length, missing: missing.slice(0, 100) };
  }
  const localOnly = catalog && [...local].filter(slug => !catalog.has(slug));
  const onlineOnly = slugs?.filter(slug => !local.has(slug));
  const difference = list => list && { count: list.length, slugs: list.slice(0, 100) };
  // Keep the site's exact encoded path. Never fetch a URL found in the XML.
  const sitemap = result.sitemap.value;
  const routes = sitemap && result.index.state === "ok" && versions.size <= 1
    ? [...sitemap.values()].slice(0, 5000) : undefined;
  return {
    checked: new Date().toISOString(), states, coverage, mixed: versions.size > 1,
    articles: catalog?.size, sitemap: sitemap?.size, routes, stats: counts && applyStats(posts, counts),
    localOnly: difference(localOnly), onlineOnly: difference(onlineOnly),
  };
}
