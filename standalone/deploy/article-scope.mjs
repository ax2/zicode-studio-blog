import { posix } from "node:path";
import { fail, mediaType } from "../files.mjs";
import { articleLocation, nonPublic, privateArticleOutputs } from "./articles.mjs";

const fold = path => path.normalize("NFC").toLowerCase();

// Published articles may share an exact image with a draft, including one
// located in the draft's asset directory. A reference never opens a directory
// or a similarly named format, and it cannot override an excluded page.
function mediaScope(list, usage, owners) {
  const blocked = new Set(), shared = new Set(), folders = [];
  function image(path, visible) {
    if (!path || path.startsWith("//")) return;
    const raw = path.replace(/^\/+/, "").split(/[?#]/, 1)[0];
    if (visible && !mediaType(raw)?.startsWith("image/")) return;
    const name = visible ? raw : fold(raw);
    const target = visible ? shared : blocked;
    target.add(name);
    const { dir, name: stem } = posix.parse(name);
    if (!visible) {
      for (const ext of ["jpg", "jpeg", "png", "webp", "avif"]) blocked.add(posix.join(dir, stem + "." + ext));
    }
    target.add(posix.join(dir, "thumbs", stem + "-480.webp"));
    target.add(posix.join(dir, "featured", stem + "-960.webp"));
  }
  for (const { item, visible, slugs } of owners.values()) {
    image(item.heroImage, visible);
    if (!visible) {
      for (const slug of slugs) folders.push("images/" + slug + "/", "heroes/" + slug + "-hero");
    }
  }
  const prefix = list.framework === "astro" ? "public/" : "static/";
  for (const [path, refs] of Object.entries(usage.used)) {
    if (!path.startsWith(prefix)) continue;
    const sources = refs.map(ref => owners.get(ref.replace(/:\d+$/, ""))).filter(Boolean);
    if (sources.some(source => !source.visible)) image(path.slice(prefix.length), false);
    if (sources.some(source => source.visible)) image(path.slice(prefix.length), true);
  }
  for (const path of usage.unused) {
    if (path.startsWith(prefix + "uploads/")) image(path.slice(prefix.length), false);
  }
  return (path, name) => !shared.has(path) && (blocked.has(name) || folders.some(dir => name.startsWith(dir)));
}

export function hiddenPaths(list, usage) {
  const hidden = new Set(), folders = [], owners = new Map();
  const primary = new Set(), translations = new Map();
  const routes = new Set(["/private/", "/blog/tag/私密/"]);
  function block(route) {
    hidden.add(route + ".html");
    folders.push(route + "/");
    routes.add("/" + route + "/");
  }
  for (const path of list.paths) {
    const item = list.catalog?.[path];
    if (!item) fail("blog_build_metadata");
    const { section, prefix, source, stem, locale } = articleLocation(list, path, item);
    const visible = !nonPublic(item, list.framework);
    const slugs = new Set([source, stem, item.urlSlug].filter(Boolean).map(s => fold(s.replace(/^\/+|\/+$/g, ""))));
    owners.set(list.collection + "/" + path, { path, item, visible, section, prefix, slugs, locale });
    if (!visible || item.customUrl) continue;
    const base = fold(section + "/" + (item.urlSlug || stem));
    if (prefix) {
      if (!translations.has(base)) translations.set(base, new Set());
      translations.get(base).add("/" + prefix.slice(0, -1));
    } else primary.add(base);
  }
  for (const { item, visible, path, section, prefix, slugs, locale } of owners.values()) {
    if (visible) continue;
    for (const output of privateArticleOutputs(list, path, item)) hidden.add(output);
    for (const slug of slugs) {
      const route = section + "/" + slug;
      if (locale) block(locale + "/" + route);
      // Keep the old unprefixed alias private unless the primary language
      // independently claims it. Same-language collisions must stay blocked.
      if (!prefix || !primary.has(route)) block(route);
    }
    if (item.customUrl) {
      const route = fold(item.customUrl.replace(/^\/+|\/+$/g, ""));
      if (route) block(route);
      hidden.add(route);
    }
  }
  const media = mediaScope(list, usage, owners);
  return {
    hidden: (path, name) => hidden.has(name) || folders.some(dir => name.startsWith(dir)) || media(path, name),
    check: aggregateCheck(routes, translations),
  };
}

// A stale public feed, search index or listing can still contain the body of
// an excluded article. Flag explicit references without rewriting the output.
function aggregateCheck(routes, translations) {
  const needles = new Map();
  let overlap = 0;
  for (const route of routes) {
    const allowed = Array.from(translations.get(route.slice(1, -1)) ?? []);
    const prefixSize = Math.max(0, ...allowed.map(s => s.length));
    for (const name of [route, encodeURI(route).toLowerCase()]) {
      const bare = name.slice(0, -1);
      for (const needle of [name, bare + ".html", ...['"', "'", "<", "?", "#"].map(end => bare + end)]) {
        needles.set(needle, allowed);
        overlap = Math.max(overlap, needle.length + prefixSize);
      }
    }
  }
  // Reject chunks with no possible route in one pass. Keep the original
  // overlap and translation checks for matches and unusually large catalogs.
  const prefixes = [...routes].flatMap(route => [route, encodeURI(route).toLowerCase()])
    .map(route => route.slice(0, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const candidate = prefixes.length < 32000 ? new RegExp(prefixes) : null;
  return path => {
    if (!/\.(?:html?|xml|atom|rss|json)$/i.test(path) && path.toLowerCase() !== "llms.txt") return;
    let tail = "";
    return text => {
      const carried = tail.endsWith("\\") ? tail.length - 1 : tail.length;
      const value = (tail + fold(text)).replaceAll("\\/", "/");
      tail = value.slice(-overlap);
      if (candidate && !candidate.test(value)) return false;
      for (const [needle, allowed] of needles) {
        // Only recheck matches crossing a chunk boundary. A previous match
        // retained in full might no longer have its locale prefix in tail.
        let index = value.indexOf(needle, Math.max(0, carried - needle.length + 1));
        while (index !== -1) {
          // "/fr/blog/x/" contains "/blog/x/". Only ignore the exact
          // language prefix when the translation itself is public.
          if (!allowed.some(prefix => value.endsWith(prefix, index))) return true;
          index = value.indexOf(needle, index + 1);
        }
      }
      return false;
    };
  };
}
