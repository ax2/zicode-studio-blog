import { lexer, walkTokens } from "marked";
import { indexTerms } from "./term-index";
import type { Post, SiteConfig, SiteSection, TagAlias } from "./types";

export type Usage = { title: string; note: string; caution: boolean };
type Translate = (zh: string, en: string) => string;

// Match the raw public path before URL normalization. A foreign origin, credentials,
// traversal, encoded separator or similarly named article must not create a reference.
export function articleSlug(href: string, origin?: string) {
  if (!href || href.length > 1024 || /[\s\\\p{Cc}\p{Cf}]/u.test(href)) return;
  try {
    let path = href.split(/[?#]/, 1)[0];
    if (!path.startsWith("/")) {
      if (!origin || !/^https:\/\/[^/@]+(?:\/|$)/i.test(path)) return;
      const target = new URL(href);
      if (target.username || target.password || target.origin !== new URL(origin).origin) return;
      path = path.slice(path.indexOf("/", "https://".length));
    }
    const match = /^\/blog\/([^/]+)\/?$/.exec(path);
    if (!match) return;
    const slug = decodeURIComponent(match[1]).normalize("NFC");
    if (slug !== "." && slug !== ".." && !/[/\\%#?\p{Cc}\p{Cf}]/u.test(slug)) return slug;
  } catch { /* An incomplete draft URL has no confirmed target. */ }
}

function pageReferences(body: string, slug: string, origin?: string) {
  if (!body.includes("/blog/")) return 0;
  let count = 0;
  try {
    walkTokens(lexer(body), token => {
      if (token.type === "link" && articleSlug(token.href, origin) === slug) count++;
    });
  } catch { return 0; }
  return count;
}

export function articleUsage(value: SiteConfig, post: Post, origin: string | undefined, l: Translate, aliases?: TagAlias[]) {
  const result = new Map<SiteSection, Usage[]>();
  const { slug } = post;
  const normalized = slug.normalize("NFC");
  const link = (href: string) => articleSlug(href, origin) === normalized;
  const hidden = l("已隐藏", "Hidden");
  const manual = l("手动编排", "Manual");
  const original = l("原文归属", "From article");
  const order = (i: number) => " #" + (i + 1);
  function add(section: SiteSection, title: string, notes: (string | false | undefined)[], caution = false) {
    if (!result.has(section)) result.set(section, []);
    result.get(section)!.push({ title, note: notes.filter(Boolean).join(" · "), caution });
  }

  const p = value.placements;
  if (p.hero === slug) add("placements", l("首页大卡", "Hero"), [manual]);
  const areas = [
    ["featured", l("更多推荐", "Featured")],
    ["pinned", l("首页列表置顶", "Pinned on homepage")],
    ["hidden", l("首页排除", "Homepage exclusions")],
    ["archive", l("归档置顶", "Archive pins")],
    ["related", l("文章页推荐", "Related articles")],
    ["popular", l("热门文章", "Popular articles")],
    ["popularHidden", l("热门排除", "Popular exclusions")],
  ] as const;
  for (const [key, title] of areas) {
    const i = p[key]?.indexOf(slug) ?? -1;
    if (i < 0) continue;
    const excluded = key === "hidden" || key === "popularHidden";
    const beyond = key === "popular" && i >= p.popularLimit;
    const skipped = key === "featured" && p.hero === slug;
    add("placements", title, [
      excluded ? l("手动排除", "Excluded manually") : manual + order(i),
      beyond && l("超出当前展示数量", "Beyond the display limit"),
      skipped && l("已在大卡中，推荐区跳过", "Skipped while in the hero"),
    ], excluded || beyond || skipped);
  }
  const card = p.promotion;
  if (card && link(card.href)) {
    add("placements", card.title || card.name, [l("推荐卡片链接", "Promotion link"), card.hidden && hidden], card.hidden);
  }

  value.topics.forEach((topic, index) => {
    const i = topic.posts.indexOf(slug);
    const direct = link(topic.href);
    if (i < 0 && !direct) return;
    add("topics", topic.title || topic.slug, [
      l("专题", "Topic") + order(index), i >= 0 && manual + order(i),
      direct ? l("专题直接链接", "Direct topic link") : topic.href && l("使用已有页面", "Uses existing page"),
      topic.featured && l("重点专题", "Featured topic"), topic.hidden && hidden,
    ], topic.hidden);
  });

  const column = post.column.trim();
  const rules = value.columns ?? [];
  if (column && !rules.some(rule => rule.name === column)) add("columns", column, [original]);
  rules.forEach((rule, index) => {
    const i = rule.posts.indexOf(slug);
    if (rule.name !== column && i < 0) return;
    add("columns", rule.name, [
      rule.name === column ? original : l("与原文专栏不符", "Outside this column"),
      l("专栏", "Column") + order(index), i >= 0 && l("手动优先", "Prioritized") + order(i),
      rule.home ? l("专栏在首页展示", "Column on homepage") : l("专栏不在首页展示", "Column off homepage"),
      rule.menu ? l("导航可见", "In navigation") : l("导航隐藏", "Hidden in navigation"),
    ], rule.name !== column || !rule.home || !rule.menu);
  });

  for (const kind of ["categories", "tags"] as const) {
    const index = indexTerms(kind, [post], value[kind], aliases);
    const fromArticle = (title: string, names: string[]) =>
      names.length > 0 && (names.length === 1 && names[0] === title ? original : original + " · " + names.join(" / "));
    const disabled = (kind === "categories" ? p.popularCategoryLimit : p.popularTagLimit) === 0;
    const off = disabled && l("热门区已关闭", "Popular section disabled");
    for (const term of value[kind]) {
      const names = index.spellings(index.sources(term));
      const i = term.posts.indexOf(slug);
      if (!names.length && i < 0) continue;
      add(kind, term.name, [
        fromArticle(term.name, names),
        i >= 0 && l("手动关联", "Manually linked") + order(i),
        term.featured && l("热门优先", "Popular priority"), term.excludePopular && l("排除热门", "Excluded from popular"),
        term.hidden && hidden, off,
      ], term.hidden || term.excludePopular || disabled);
    }
    for (const name of index.automatic) add(kind, name, [fromArticle(name, index.spellings([name])), off], disabled);
  }

  for (const page of value.pages) {
    const count = pageReferences(page.body, normalized, origin);
    if (count) add("pages", page.title || page.slug, [
      l("正文链接", "Body links") + " × " + count, page.hidden && l("已下线", "Offline"),
    ], page.hidden);
  }
  for (const key of ["header", "footer"] as const) {
    value.menu[key].forEach((item, i) => {
      if (link(item.href)) add("menu", item.label, [
        (key === "header" ? l("页头", "Header") : l("页脚", "Footer")) + order(i), item.hidden && hidden,
      ], item.hidden);
    });
  }
  for (const rule of value.seo.rules) {
    if (!rule.path.startsWith("/") || rule.path.startsWith("//") || /[?#]/.test(rule.path)) continue;
    if (link(rule.path)) {
      add("seo", rule.path, [
        l("单页规则", "Page rule"), !!rule.title && l("标题覆盖", "Custom title"),
        !!rule.description && l("摘要覆盖", "Custom description"),
        !!rule.canonical && l("已设置规范链接", "Custom canonical"), rule.noindex && "noindex",
      ], rule.noindex);
    } else if (link(rule.canonical)) {
      add("seo", rule.path, [l("规范链接指向本文", "Canonical points here")]);
    }
  }
  return result;
}
