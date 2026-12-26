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
  const [path, type, max] = sources[id];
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
  const stack = [], result = new Set();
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
      result.add(entry.path);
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
  return {
    checked: new Date().toISOString(), states, coverage, mixed: versions.size > 1,
    articles: catalog?.size, sitemap: result.sitemap.value?.size, stats: counts && applyStats(posts, counts),
    localOnly: difference(localOnly), onlineOnly: difference(onlineOnly),
  };
}
