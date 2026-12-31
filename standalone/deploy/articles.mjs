import { lstat, readFile } from "node:fs/promises";
import { digest, fail, limits, resolveFile, safeName } from "../files.mjs";
import { parallel } from "./parallel.mjs";
import { isHidden, isPrivate } from "../visibility.mjs";

const key = name => name.normalize("NFC").toLowerCase();
export function nonPublic(item, framework) {
  return !!(isHidden(item, framework) || isPrivate(item) || Date.parse(item.pubDate) > Date.now());
}

// A language field alone does not tell us the site's default language. Infer
// a prefix only for an Astro translation in the matching locale directory.
export function articleLocation(list, path, item) {
  const section = list.framework === "astro" ? "blog" : list.collection.split("/").at(-1);
  const source = path.replace(/\.mdx?$/i, "").replace(/\/index$/, "");
  const lang = item.lang?.trim().replaceAll("_", "-").toLowerCase();
  const locale = list.framework === "astro" && /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(lang) ? lang : "";
  const prefix = locale && source.toLowerCase().startsWith(locale + "/") ? locale + "/" : "";
  let stem = source.slice(prefix.length);
  if (prefix && stem.toLowerCase().endsWith("." + lang)) stem = stem.slice(0, -lang.length - 1);
  // Old workers may lack lang. Protect stale outputs under the locale too,
  // but never infer a shared primary page from a filename alone.
  const alias = list.framework === "astro" && /^([a-z]{2,3}(?:-[a-z0-9]{2,8})*)\/.+\.\1$/i.exec(source);
  return { section, prefix, source, stem, locale: locale || (alias ? alias[1].toLowerCase() : "") };
}

// Only match an unambiguous local route. A Hugo site can use either pretty or
// flat URLs. Do not infer a custom theme's routes by matching just the basename.
function routes(list, path, item) {
  const custom = item.customUrl;
  if (custom && (!custom.startsWith("/") || custom.startsWith("//"))) return [];
  const { section, prefix, stem } = articleLocation(list, path, item);
  const base = custom ? custom.slice(1) : prefix + section + "/" + (item.urlSlug || stem);
  const route = base.replace(/\/$/, "");
  try {
    if (!route || /[%#]/u.test(route)) return [];
    safeName(route);
  } catch { return []; }
  if (custom && /\.html?$/i.test(route)) return [route];
  if (custom?.endsWith("/")) return [route + "/index.html"];
  return [route + "/index.html", route + ".html"];
}

export function privateArticleOutputs(list, path, item) {
  return routes(list, path, item).map(key);
}

// Review information is local. Never put source names, titles or Git status in
// a delivery manifest, receipt or log.
export async function inspectArticles(site, list, files, output, external, signal, pages) {
  const emitted = new Set(files.map(f => f.path));
  const claims = new Map();
  const rows = [];
  const evidence = [], checks = [];
  const counts = { included: 0, hidden: 0, missing: 0, review: 0 };
  for (const path of list.paths) {
    signal?.throwIfAborted();
    const item = list.catalog[path];
    if (!item) fail("blog_build_metadata");
    const title = item.title || path;
    if (nonPublic(item, list.framework)) {
      rows.push({ path, title, state: "hidden" });
      continue;
    }
    const options = routes(list, path, item);
    const hits = options.filter(candidate => emitted.has(candidate));
    const dest = hits[0] || options[0];
    const row = { path, title, ...(dest && { output: dest }),
      state: !dest || hits.length > 1 ? "review" : hits.length ? "included" : "missing" };
    if (!dest) row.reason = "route";
    if (hits.length > 1) row.reason = "multiple";
    if (dest) {
      const owner = claims.get(key(dest));
      if (owner) {
        owner.state = row.state = "review";
        owner.reason = row.reason = "collision";
      } else claims.set(key(dest), row);
    }
    if (list.collectionGuard) checks.push({ row, index: checks.length });
    rows.push(row);
  }
  // Bind approval to the source bodies in catalog order. Resolve all
  // collisions before starting I/O so stale files cannot mask a conflict.
  await parallel(checks, async ({ row, index }, stop) => {
    const file = resolveFile(site.dir, list.collection + "/" + row.path);
    const info = await lstat(file);
    if (info.size > limits.file) fail("blog_publish_too_large");
    const body = digest(await readFile(file, { signal: stop }));
    evidence[index] = [row.path, body];
    if (external && row.state === "included") {
      const built = pages?.get(row.output) ?? await lstat(resolveFile(output, row.output));
      if (info.mtimeMs > built.mtimeMs) {
        row.state = "review";
        row.reason = "stale";
      }
    }
  }, signal);
  for (const row of rows) counts[row.state]++;
  const input = digest(JSON.stringify([list.catalog, evidence, rows.map(row => [row.state, row.reason])]));
  return { articles: { rows, counts }, input };
}

// Author and receiver independently choose which public page paths to retain.
// This also works with old clients whose manifests do not carry article metadata.
export function pageProtection(value) {
  if (value === undefined || value === false) return [];
  if (value === true) return ["blog/", "posts/", "post/", "en/blog/", "en/posts/", "en/post/"];
  if (!Array.isArray(value) || !value.length || value.length > 64) fail("blog_deploy_config");
  try {
    return value.map(prefix => {
      if (typeof prefix !== "string" || !prefix.endsWith("/") || /[%#]/.test(prefix)) fail("blog_deploy_config");
      return key(safeName(prefix.slice(0, -1))) + "/";
    });
  } catch { fail("blog_deploy_config"); }
}

// Only a single ordinary article route can be retired. Never grant an
// exception for indexes, taxonomies, pagination, custom pages or a subtree.
export function singleArticleRemoval(removed, target) {
  if (removed.length !== 1 || removed[0] !== target || typeof target !== "string") return false;
  const match = /^(?:en\/)?(?:blog|posts?)\/([\p{L}\p{N}][\p{L}\p{N}._-]*?)(?:\/index\.html|\.html)$/u.exec(target);
  return !!match && !/^(?:index|category|tag|page|column|handbook|paths)$/i.test(match[1]);
}

export function draftRemoval(list, removed) {
  if (!singleArticleRemoval(removed, removed[0])) return;
  const owners = list.paths.filter(path => routes(list, path, list.catalog[path]).includes(removed[0]));
  const item = owners.length === 1 && list.catalog[owners[0]];
  if (item?.draft === true && !item.customUrl) return removed[0];
}

export function removedArticles(earlier, next, protection) {
  const sections = pageProtection(protection);
  if (!sections.length) return [];
  const present = new Set(next.map(file => file.path));
  return [...earlier].filter(path => !present.has(path) && /\.html?$/i.test(path) &&
    sections.some(section => key(path).startsWith(section) && key(path) !== section + "index.html"));
}
