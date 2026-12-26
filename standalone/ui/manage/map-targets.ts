import { l } from "../api";
import { indexTerms } from "./term-index";
import type { PanelProps } from "./types";

export type Target = {
  title: string; href: string; description: string; kind: string;
  noindex?: boolean; source?: string; direct?: boolean;
};

export function pathKey(path: string) {
  try { return decodeURIComponent(path).normalize("NFC").replace(/\/+$/, "") || "/"; }
  catch { return path; }
}

// Never resolve or follow paths from a sitemap. Distinguish an encoded path
// from a query, an authority, a traversal or a different spelling of a slash.
export function mapPaths(routes?: string[]) {
  const paths = new Map<string, string>();
  for (const href of routes?.slice(0, 5000) ?? []) {
    if (!/^\/(?!\/)/.test(href) || href.length > 1024 || /[\s\\?#]|%(?:2f|5c|25)/i.test(href)) continue;
    const key = pathKey(href);
    if (/[\\?#%\p{Cc}\p{Cf}]|\/\/|\/\./u.test(key) || /^\/(?:__|(?:en|novels?|private)(?:\/|$))/i.test(key)) continue;
    if (!paths.has(key)) paths.set(key, href);
  }
  return paths;
}

export function verifiedRoutes(report: PanelProps["liveMap"]) {
  return report && !report.mixed && report.states.index === "ok" && report.states.sitemap === "ok"
    ? report.routes : undefined;
}

// Only supplement the editable catalog with established public route families.
// A stale sitemap must never bring a deleted page or a private article back.
export function mapTargets(props: PanelProps): Target[] {
  const online = verifiedRoutes(props.liveMap);
  const routes = mapPaths(online ?? props.builtRoutes);
  if (!routes.size) return [];
  const { posts, value, tagAliases } = props;
  const source = online ? l("线上", "Live") : l("上次构建", "Last build");
  const entries = new Map<string, Target>();
  function add(key: string, kind: string, title: string, description = "") {
    key = key.normalize("NFC");
    const href = routes.get(key);
    if (href && !entries.has(key)) entries.set(key, { title, href, description, kind, source });
  }
  const section = l("栏目", "Section");
  const software = l("软件", "Software");
  add("/blog", section, l("文章归档", "Article archive"));
  add("/blog/handbook", section, l("手册", "Handbook"));
  add("/software", section, l("软件目录", "Software catalog"));
  if (value.topics.some(topic => !topic.hidden)) add("/topics", section, l("专题目录", "Topics"));
  for (const field of ["categories", "tags"] as const) {
    const tags = field === "tags";
    const index = indexTerms(field, posts, value[field], tagAliases);
    const kind = tags ? l("标签", "Tag") : l("分类", "Category");
    function term(name: string, description = "") {
      const segment = index.alias(name)?.slug ?? name;
      if (segment && !segment.includes("/") && segment !== "私密")
        add((tags ? "/blog/tag/" : "/blog/category/") + segment, kind, name, description);
    }
    for (const item of value[field]) if (!item.hidden) term(item.name, item.description);
    for (const name of index.automatic) term(name);
  }
  for (const name of new Set(posts.map(post => post.column))) {
    if (!name || name.includes("/") || name === "私密") continue;
    const rule = value.columns?.find(entry => entry.name === name);
    if (rule?.menu === false && props.section === "menu") continue;
    add("/blog/column/" + name, l("专栏", "Column"), name, rule?.description);
  }
  for (const key of routes.keys()) {
    const app = /^\/software\/([a-z0-9]+(?:-[a-z0-9]+)*)$/i.exec(key);
    if (app) add(key, software, app[1]);
    const page = /^\/blog\/page\/([1-9]\d{0,4})$/.exec(key);
    if (page) add(key, l("归档分页", "Archive page"), l("文章归档 · 第 " + page[1] + " 页", "Archive · Page " + page[1]));
    const category = /^(\/blog\/category\/[^/]+)\/page\/([1-9]\d{0,4})$/.exec(key);
    const parent = category && entries.get(category[1]);
    if (category && parent && Number(category[2]) > 1)
      add(key, l("分类分页", "Category page"), parent.title + l(" · 第 " + category[2] + " 页", " · Page " + category[2]));
  }
  return [...entries.values()];
}
