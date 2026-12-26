import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { lexer, walkTokens } from "marked";
import { MiB, resolveFile } from "../files.mjs";
import { optional } from "./catalog.mjs";
import { destination, key, settingsPath, validate } from "./rules.mjs";

function publishedFile(dist, path) {
  try {
    resolveFile(dist, path === "/" ? "index.html" : path.slice(1) + (/\.\w+$/.test(path) ? "" : "/index.html"));
    return true;
  } catch { return false; }
}

function media(dir, href, origin) {
  const link = destination(href, origin);
  if (!link) return false;
  if (!link.local) return true; // Do not request arbitrary media or check remote link targets.
  const file = link.path.slice(1);
  const source = join(dir, "public"), output = join(dir, "dist");
  for (const [root, twin] of [[source, output], [output, source]]) {
    try { resolveFile(root, file, twin); return true; }
    catch { /* Missing, invalid, or an unexpected link. */ }
  }
  return false;
}

function outputHealth(dir, origin, posts, config, warn) {
  const dist = join(dir, "dist");
  const xml = optional(dist, "sitemap-0.xml", 8 * MiB);
  const output = { built: null, sitemap: 0, indexed: 0, search: 0, outdated: false, rss: false, llms: false, routes: [] };
  if (!xml) {
    warn("health", "notBuilt", "dist");
    return output;
  }
  output.built = lstatSync(join(dist, "sitemap-0.xml")).mtime.toISOString();
  output.outdated = lstatSync(join(dir, settingsPath)).mtimeMs > Date.parse(output.built) + 1000;
  const urls = new Set();
  for (const [, url] of xml.matchAll(/<loc>([^<]*)<\/loc>/g)) {
    const link = destination(url.replaceAll("&amp;", "&"), origin);
    if (!link?.local || !url.startsWith(origin + "/") || urls.has(link.path)) warn("seo", "sitemapRoute", url);
    else {
      urls.add(link.path);
      if (output.routes.length < 5000) output.routes.push(new URL(url).pathname);
      if (!publishedFile(dist, link.path)) warn("seo", "sitemapMissing", link.path);
    }
  }
  output.sitemap = urls.size;
  output.indexed = posts.filter(item => urls.has("/blog/" + item.slug)).length;
  try {
    const entries = JSON.parse(optional(dist, "search-index.json", 8 * MiB));
    const active = new Set(posts.map(item => item.slug));
    const slugs = new Set(entries.filter(item => !item.lang || item.lang === "zh").map(item => item.slug));
    output.search = slugs.size;
    if (slugs.size !== active.size || [...slugs].some(slug => !active.has(slug))) warn("health", "staleSearch", "search-index.json");
  } catch { warn("health", "staleSearch", "search-index.json"); }
  if (output.outdated) warn("health", "outdated", "dist");
  for (const page of config.pages) {
    if ((page.noindex || page.hidden) && urls.has("/" + page.slug)) warn("seo", "stillIndexed", page.slug);
  }
  for (const rule of config.seo.rules) {
    const route = destination(rule.path, origin, true);
    if (!route) continue;
    const canonical = rule.canonical && destination(rule.canonical, origin);
    if ((rule.noindex || (canonical && (!canonical.local || canonical.path !== route.path))) && urls.has(route.path))
      warn("seo", "stillIndexed", route.path);
  }
  output.rss = publishedFile(dist, "/rss.xml");
  output.llms = publishedFile(dist, "/llms.txt");
  if (!output.rss) warn("health", "missingOutput", "rss.xml");
  if (config.seo.llms !== output.llms) warn("seo", "missingOutput", "llms.txt");
  return output;
}

// Inspect the proposed settings against the current public catalog. The
// separate build summary always describes the last output on disk.
export function inspectSite(site, source, config, context) {
  const { posts, covers, issues } = source;
  const { origin, builtins, original } = context;
  const errors = [...issues, ...validate(config, posts, origin)];
  const warnings = [];
  const warn = (section, code, target, path) => {
    if (warnings.length < 500) warnings.push({ section, code, target: target.slice(0, 140), path });
  };
  const known = new Set(["/", "/blog", "/blog/category", "/blog/column", "/topics", "/rss.xml", "/sitemap-index.xml"]);
  const removed = new Set();
  for (const page of [...builtins, ...config.pages]) {
    known.add("/" + page.slug);
    if (page.hidden) removed.add("/" + page.slug);
  }
  for (const page of original.pages) {
    if (!known.has("/" + page.slug)) removed.add("/" + page.slug);
  }
  for (const item of config.topics) if (!item.hidden && !item.href) known.add("/topics/" + item.slug);
  for (const item of [...original.topics, ...config.topics]) {
    if (!item.href && !known.has("/topics/" + item.slug)) removed.add("/topics/" + item.slug);
  }
  for (const post of posts) known.add("/blog/" + post.slug);
  const dist = join(site.dir, "dist");
  const built = existsSync(join(dist, "index.html"));
  function check(section, href, label) {
    const route = destination(href, origin);
    if (!route?.local) return;
    const { path } = route;
    if (removed.has(path)) {
      if (errors.length < 200) errors.push({ section, code: "removed", target: (label + " · " + path).slice(0, 140) });
    } else if (!known.has(path) && built && !publishedFile(dist, path) && !media(site.dir, href, origin)) {
      warn(section, "unknown", label + " · " + path);
    }
  }
  for (const topic of config.topics) {
    if (topic.hidden) continue;
    if (topic.href) check("topics", topic.href, topic.title);
    else if (!topic.posts.length) warn("topics", "emptyTopic", topic.title);
    if (topic.href && topic.posts.length) warn("topics", "directTopic", topic.title);
  }
  const card = config.placements.promotion;
  if (card && !card.hidden) check("placements", card.href, card.name);
  for (const item of [...config.menu.header, ...config.menu.footer])
    if (!item.hidden) check("menu", item.href, item.label);
  for (const rule of config.seo.rules) {
    check("seo", rule.path, rule.title);
    if (rule.canonical) check("seo", rule.canonical, rule.path);
    if (rule.noindex && rule.path === "/") warn("seo", "homeNoindex", "/");
  }
  if (!config.seo.description.trim()) warn("seo", "missingDescription", "/");
  for (const page of config.pages) {
    if (page.hidden) continue;
    if (!page.description.trim()) warn("pages", "missingDescription", page.title);
    try {
      walkTokens(lexer(page.body), token => {
        if (token.type === "link") {
          if (!destination(token.href, origin)) warn("pages", "unsafeMarkdown", page.title);
          else check("pages", token.href, page.title);
        }
        if (token.type === "image" && !media(site.dir, token.href, origin)) warn("pages", "image", page.title);
      });
    } catch { warn("pages", "unsafeMarkdown", page.title); }
  }
  const names = new Set();
  for (const post of posts) {
    if (!post.description.trim()) warn("health", "missingDescription", post.title, post.path);
    const title = key(post.title.trim());
    if (names.has(title)) warn("health", "repeatTitle", post.title, post.path);
    names.add(title);
    const cover = covers.get(post.path);
    if (cover && !media(site.dir, cover, origin)) warn("health", "image", post.title, post.path);
  }
  const output = outputHealth(site.dir, origin, posts, config, warn);
  return { errors, warnings, output };
}
