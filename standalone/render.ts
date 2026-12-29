import { marked } from "marked";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { formatting, omit } from "../src/previewMarkup";
import { articleMetadata, homepagePicks, readArticle, type Framework } from "../src/article";
import { articleTarget } from "../src/permalinks";
import { isHidden } from "./visibility.mjs";

type Input = {
  name: string; framework: Framework; collection: string; picks?: string;
  articles: { path: string; text: string }[];
  missing?: Set<string>;
};
type Article = {
  path: string; url: string; title: string; description: string; body: string;
  date: string; category: string; tags: string[]; cover: string; rank: number;
};
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const encode = (route: string) => route.split("/").map(encodeURIComponent).join("/");
function safeRoute(value: string) {
  return value && value === value.trim() && !/^[a-z][a-z0-9+.-]*:|^\/\/|[\\\p{Cc}\p{Cf}]/iu.test(value) && !value.split("/").includes("..");
}

function preview(body: string, image: (path: string) => string) {
  function visit(node: DefaultTreeAdapterMap["childNode"], depth: number): string {
    if (node.nodeName === "#text" && "value" in node) return escape(node.value);
    if (!("tagName" in node) || depth > 80 || omit.has(node.tagName)) return "";
    const tag = node.tagName;
    const attr = (key: string) => node.attrs.find(a => a.name === key)?.value ?? "";
    if (tag === "img") {
      const alt = escape(attr("alt"));
      const src = image(attr("src"));
      return src ? '<img src="' + escape(src) + '" alt="' + alt + '">' : alt;
    }
    if (tag === "br" || tag === "hr") return "<" + tag + ">";
    const children = node.childNodes.map(child => visit(child, depth + 1)).join("");
    if (tag === "a" && safeRoute(attr("href")))
      return '<a href="' + escape(attr("href")) + '">' + children + "</a>";
    if (!formatting.has(tag)) return children;
    let attrs = attr("class").split(/\s+/).includes("post-site-intro") ? ' class="post-site-intro"' : "";
    if (attr("role") === "note") {
      attrs += ' role="note"';
      if (attr("aria-label")) attrs += ' aria-label="' + escape(attr("aria-label")) + '"';
    }
    return "<" + tag + attrs + ">" + children + "</" + tag + ">";
  }
  const tree = parseFragment(marked.parse(body, { async: false }));
  return tree.childNodes.map(node => visit(node, 0)).join("");
}

// This theme deliberately does not evaluate MDX, user configuration or scripts.
// Reuse the editor's parser, route rules and homepage picks. Only referenced local images are included.
export function render({ name, framework, collection, picks, articles, missing }: Input) {
  const selected = picks ? homepagePicks(picks).slugs : [];
  const images = new Map<string, string>();
  const pages = new Map<string, string>();
  const notes: Article[] = [];
  const section = collection.split("/").at(-1)!;
  for (const { path, text } of articles) {
    const target = articleTarget(path, text, framework, section);
    if (!target) continue;
    const meta = articleMetadata(text);
    if (meta.draft != null && typeof meta.draft !== "boolean") throw Error("blog_build_metadata");
    if (meta.offline != null && typeof meta.offline !== "boolean") throw Error("blog_build_metadata");
    const { article, urlSlug } = readArticle(text, path, framework);
    if (isHidden(article, framework)) continue;
    const route = (target.language ? "/" + target.language : "") + target.url;
    if (!safeRoute(route) || route === "/") throw Error("blog_build_route");
    const url = encode(route) + (/\.html$/.test(route) ? "" : "/");
    const pick = selected.indexOf(urlSlug);
    const rank = pick >= 0 ? 3 : meta.pinned === true ? 2 : meta.recommended || meta.featured ? 1 : 0;

    function image(value: string) {
      let raw: string;
      try { raw = decodeURIComponent(value.split(/[?#]/, 1)[0]).replace(/^\.\//, ""); } catch { return ""; }
      if (!safeRoute(raw) || !/\.(png|jpe?g|webp|avif|gif|svg)$/i.test(raw)) return "";
      const absolute = raw.startsWith("/");
      const name = absolute ? raw.slice(1) : route.slice(1) + "/" + raw;
      const source = absolute ? (framework === "hugo" ? "static" : "public") + raw
        : collection + "/" + path.slice(0, path.lastIndexOf("/") + 1) + raw;
      if (missing?.has(source)) return "";
      if (images.has(name) && images.get(name) !== source) throw Error("blog_build_route");
      images.set(name, source);
      return "/" + encode(name);
    }

    notes.push({
      path, url, rank, title: article.title, description: article.description, date: article.pubDate.slice(0, 10),
      body: preview(article.body, image), tags: article.tags, category: article.category[0] ?? "",
      cover: typeof meta.heroImage === "string" ? image(meta.heroImage) : "",
    });
  }
  notes.sort((a, b) => b.rank - a.rank || b.date.localeCompare(a.date) || a.path.localeCompare(b.path));
  const title = escape(name);
  function page(label: string, content: string) {
    return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escape(label) + '</title>' +
      '<link rel="stylesheet" href="/journal.css"></head><body><header><a href="/"><i></i>' + title +
      '</a><a href="/#archive">文章归档</a></header><main>' + content + '</main><footer>' + title +
      '<a href="/">返回首页 ↑</a></footer></body></html>';
  }
  const byline = (note: Article) => '<div class="byline">' + [note.category, note.date].filter(Boolean).map(escape).join("　/　") + "</div>";
  const cover = (note: Article) => note.cover ? '<img alt="" src="' + escape(note.cover) + '">' : "";
  const link = (note: Article, content: string) => '<a href="' + escape(note.url) + '">' + content + '</a>';
  const first = notes[0];
  const hero = first ? '<section class="lead">' + link(first, cover(first) + '<div>' + byline(first) +
    '<h1>' + escape(first.title) + '</h1><p>' + escape(first.description) + '</p><strong>阅读全文 →</strong></div>') +
    '</section>' : '<h1>尚无公开文章</h1>';
  const list = notes.map(note => link(note,
    '<time>' + escape(note.date) + '</time><span>' + escape(note.title) + '</span><small>' + escape(note.category) + '</small>')).join("");
  pages.set("index.html", page(name, hero + '<section id="archive"><h2>文章归档</h2>' + list + '</section>'));
  for (const note of notes) {
    const file = decodeURIComponent(note.url.slice(1)) + (note.url.endsWith("/") ? "index.html" : "");
    if (pages.has(file)) throw Error("blog_build_route");
    pages.set(file, page(note.title + " · " + name, '<article>' + byline(note) + '<h1>' + escape(note.title) +
      '</h1>' + (note.cover && !note.body.includes('src="' + escape(note.cover) + '"') ? cover(note) : "") +
      note.body + '<p class="tags">' + note.tags.map(tag => "#" + escape(tag)).join("　") + '</p></article>'));
  }
  return { pages, images, posts: notes.map(({ path, url, title }) => ({ path, url, title })) };
}
