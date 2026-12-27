import { createHash } from "node:crypto";
import { lexer, walkTokens } from "marked";
import { digest, fingerprint, limits } from "../files.mjs";
import { limited } from "./catalog.mjs";
import { destination } from "./rules.mjs";

// Only the local settings file will travel. Before allowing that, verify the
// articles it selects, independently of unrelated edits in the working tree.
function referenced({ source, context, value }) {
  const posts = new Map(source.posts.map(post => [post.slug.normalize("NFC"), post]));
  const selected = new Map();
  function select(section, slug) {
    const post = posts.get(slug?.normalize("NFC"));
    if (!post) return; // The normal validator reports unavailable local selections.
    if (!selected.has(post)) selected.set(post, new Set());
    selected.get(post).add(section);
  }
  function link(section, href) {
    const url = destination(href, context.origin);
    if (url?.local && url.path.startsWith("/blog/")) select(section, url.path.slice(6));
  }

  const placement = value.placements;
  select("placements", placement.hero);
  for (const key of ["featured", "pinned", "hidden", "archive", "related", "popular", "popularHidden"]) {
    for (const slug of placement[key] ?? []) select("placements", slug);
  }
  if (placement.promotion && !placement.promotion.hidden) link("placements", placement.promotion.href);
  for (const section of ["topics", "columns", "categories", "tags"]) {
    for (const item of value[section] ?? []) {
      for (const slug of item.posts) select(section, slug);
      if (section === "topics" && !item.hidden) link(section, item.href);
    }
  }
  for (const item of [...value.menu.header, ...value.menu.footer]) if (!item.hidden) link("menu", item.href);
  for (const item of value.seo.rules) {
    link("seo", item.path);
    link("seo", item.canonical);
  }
  for (const page of value.pages) {
    if (!page.hidden && page.body.includes("/blog/")) {
      walkTokens(lexer(page.body), token => { if (token.type === "link") link("pages", token.href); });
    }
  }
  return selected;
}

// Standard Git blob IDs. A clean Windows checkout can have different line
// endings. Do not normalize anything else, or run repository clean filters.
function blob(bytes) {
  return createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
}
function versions(raw) {
  const ids = [blob(raw)];
  const text = raw.toString("utf8");
  if (text.includes("\n") && Buffer.from(text).equals(raw)) {
    if (!text.includes("\r")) ids.push(blob(Buffer.from(text.replaceAll("\n", "\r\n"))));
    else if (!/\r(?!\n)|(?<!\r)\n/.test(text)) ids.push(blob(Buffer.from(text.replaceAll("\r\n", "\n"))));
  }
  return ids;
}

export function articleReferences(site, local) {
  const rows = [];
  const articles = [];
  for (const [post, sections] of referenced(local)) {
    let ids = [];
    try { ids = versions(limited(site.dir, site.collection + "/" + post.path, limits.file)); }
    catch { /* Keep the read-only review available if a source file disappeared. */ }
    rows.push({ slug: post.slug, sections: [...sections] });
    articles.push({ key: digest(post.path), ids });
  }
  return { rows, articles, guard: fingerprint([local.guard, articles]) };
}

export function referenceReport({ rows, articles }, states, health) {
  const total = rows.length;
  if (!total) return undefined;
  let matched = 0;
  const valid = Array.isArray(states) && states.length === total;
  rows.forEach(({ slug, sections }, i) => {
    const state = valid && states[i];
    if (state === "ok" && articles[i].ids.length) {
      matched++;
      return;
    }
    const code = !articles[i].ids.length ? "localUnreadable" : state === "missing" ? "sourceMissing" :
      state === "different" ? "sourceChanged" : "sourceUnavailable";
    for (const section of sections) {
      if (health.errors.length < 200) health.errors.push({ section, code, target: "/blog/" + slug + "/" });
    }
  });
  return { total, matched };
}
