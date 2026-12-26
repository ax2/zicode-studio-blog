import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { articleLocation, nonPublic } from "../deploy/articles.mjs";
import { digest, fail, MiB, resolveFile } from "../files.mjs";
import { pageSlugs, settingsPath, parseSettings, maxSettings, key, tagAliasesPath, maxTagAliases, parseTagAliases, serialize } from "./rules.mjs";

export const previewOrigin = "https://preview.invalid";
export function limited(root, relative, max, twin) {
  const path = resolveFile(root, relative, twin);
  if (lstatSync(path).size > max) fail("blog_file_too_large");
  const data = readFileSync(path);
  if (data.length > max) fail("blog_file_too_large");
  return data;
}
export function optional(root, relative, max, twin) {
  try { return limited(root, relative, max, twin).toString("utf8"); }
  catch { return ""; }
}

export function siteOrigin(dir) {
  for (const name of ["astro.config.mjs", "astro.config.ts", "astro.config.js"]) {
    const data = optional(dir, name, 128 * 1024);
    const match = data.match(/^\s*site\s*:\s*['"](https:\/\/[^'"\s]+)['"]/m);
    if (match) {
      try {
        const origin = new URL(match[1]);
        if (origin.origin && !origin.username && !origin.password) return origin.origin;
      } catch { /* Use a display-only origin. Never request URLs parsed from site code. */ }
    }
  }
  return previewOrigin;
}

function plainText(source) {
  return source.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "").replace(/\{[^{}]*\}/g, "")
    .replace(/<\/(?:li|h[1-6]|p|div|section|aside)>/gi, "\n\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ").replace(/ *\r?\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function templates(dir) {
  const pages = [];
  for (const slug of pageSlugs) {
    const src = optional(dir, "src/templates/" + slug + ".astro", 256 * 1024) ||
      optional(dir, "src/pages/" + slug + ".astro", 256 * 1024);
    if (!src) continue;
    const markup = src.replace(/^\uFEFF?---[\s\S]*?\r?\n---\s*/, "");
    const heading = markup.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    const title = plainText(markup.match(/\btitle="([^"]+)"/)?.[1]?.split("|")[0] || heading || slug);
    // About/contact templates may contain multiple article cards and a
    // separate header. Never reduce their editable reference to a single card.
    const body = plainText(markup.replace(/^[\s\S]*?<BaseLayout\b[\s\S]*?>/i, "").replace(/<\/BaseLayout>[\s\S]*$/i, ""));
    pages.push({ slug, title: title.slice(0, 120) || slug, description: (markup.match(/\bdescription="([^"]+)"/)?.[1] || "").slice(0, 600),
      body: (body.startsWith(title + "\n") ? body.slice(title.length).trimStart() : body).slice(0, 60000),
      hidden: false, noindex: false });
  }
  return pages;
}

// The presence of a versioned adapter is an explicit opt-in. Never seed a file
// in an unrelated site's source, or execute website JavaScript in the editor.
export function settings(site) {
  if (site.framework !== "astro" || site.collection !== "src/content/blog" ||
      !existsSync(join(site.dir, settingsPath))) return null;
  try {
    const raw = limited(site.dir, settingsPath, maxSettings);
    const value = parseSettings(raw.toString("utf8").replace(/^\uFEFF/, ""));
    return { value, hash: digest(raw) };
  } catch { fail("blog_settings_invalid"); }
}

export function tagAliases(dir) {
  try {
    if (!lstatSync(join(dir, tagAliasesPath), { throwIfNoEntry: false })) return {};
    const raw = limited(dir, tagAliasesPath, maxTagAliases);
    const groups = parseTagAliases(raw);
    return { groups, hash: digest(raw), normalized: digest(serialize(groups)) };
  } catch { fail("blog_settings_aliases"); }
}

export async function catalog(site) {
  const list = await site.worker.call({ action: "list" });
  if (list.framework !== site.framework || list.collection !== site.collection) fail("blog_site_changed");
  const posts = [], issues = [], bySlug = new Set(), covers = new Map();
  for (const path of list.paths) {
    const item = list.catalog?.[path];
    if (!item) {
      issues.push({ section: "health", code: "metadata", target: path, path });
      continue;
    }
    if (nonPublic(item, site.framework) || (item.lang && !/^zh(-cn)?$/i.test(item.lang))) continue;
    const slug = item.urlSlug || articleLocation(list, path, item).stem;
    if (!slug || bySlug.has(key(slug))) {
      issues.push({ section: "health", code: "collision", target: slug || path, path });
      continue;
    }
    bySlug.add(key(slug));
    if (item.heroImage) covers.set(path, item.heroImage);
    posts.push({ slug, title: item.title, date: item.pubDate || "", description: item.description || "",
      path, categories: item.categories || [], tags: item.tags || [], column: item.column || "" });
  }
  posts.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  return { posts, covers, issues, excluded: list.paths.length - posts.length };
}

function readings(value) {
  return Number.isSafeInteger(value) && value >= 0;
}
export function applyStats(posts, data) {
  const values = data?.posts ?? data;
  if (!values || typeof values !== "object" || Array.isArray(values)) fail("blog_settings_stats");
  const views = Object.create(null);
  for (const { slug } of posts) {
    if (Object.hasOwn(values, slug) && readings(values[slug])) views[slug] = values[slug];
  }
  const updated = typeof data.updatedAt === "string" && Number.isFinite(Date.parse(data.updatedAt))
    ? new Date(data.updatedAt).toISOString() : null;
  const outside = data.posts ? Object.keys(values).filter(slug =>
    !Object.hasOwn(views, slug) && readings(values[slug]) && /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,239}$/u.test(slug)) : [];
  return { updated, views, extra: outside.length, otherSlugs: outside.slice(0, 100) };
}

export function localStats(dir, posts) {
  for (const name of ["dist", "public"]) {
    try {
      const data = optional(join(dir, name), "view-counts.json", 4 * MiB, name === "dist" ? join(dir, "public") : undefined);
      if (data) return applyStats(posts, JSON.parse(data));
    } catch { /* A malformed cache is never a reason to prevent editing. */ }
  }
  return { updated: null, views: {} };
}
