import { useState } from "react";
import { isPrivate } from "../visibility.mjs";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Site } from "../../src";
import { l } from "./api";
import { SitePicker } from "./SitePicker";
import { Icon, type SymbolName } from "./Icon";
import mark from "./mark.svg";

export type Filter = "articles" | "draft" | "changes" | "star";
export type Panel = "editor" | "tags" | "images" | "sync" | "publish" | "settings" | "manage";
export type View = {
  panel: Panel; filter: Filter; show(panel: Panel): void; browse(filter: Filter, search?: string): void;
  create(): void; openArticle(path: string): void; mobile: "list" | "editor" | "nav";
  locked?: boolean;
};

export function selectFilter(model: BlogWorkspace, filter: Filter, path: string) {
  const item = model.site?.catalog?.[path];
  if (filter === "draft") return !!item?.draft;
  if (filter === "star") return item?.pinned || item?.recommended || model.homes.has(item?.urlSlug ?? path.replace(/\.mdx?$/, ""));
  if (filter === "changes") return model.workingChanges.has(path) || model.localCommits.has(path) || model.upstreamChanges.has(path);
  return true;
}

export function latest(site: Site, paths = site.paths) {
  return [...paths].sort((a, b) => (site.catalog?.[b]?.pubDate ?? "").localeCompare(site.catalog?.[a]?.pubDate ?? "") || a.localeCompare(b));
}
const filters = (): [Filter, SymbolName, string][] => [
  ["articles", "articles", l("全部文章", "All articles")],
  ["draft", "draft", l("草稿箱", "Drafts")],
  ["star", "star", l("推荐文章", "Featured")],
  ["changes", "sync", l("待同步", "Changes")],
];
export function sectionName(filter: Filter) {
  return filters().find(item => item[0] === filter)![2];
}

export function Navigation({ model, view, theme, toggleTheme }: {
  model: BlogWorkspace; view: View; theme: string; toggleTheme(): void;
}) {
  const [picker, setPicker] = useState(false);
  const { site } = model;
  const tools: [Panel, SymbolName, string][] = [
    ...(site?.siteSettings ? [["manage", "globe", l("站点管理", "Site manager")] as [Panel, SymbolName, string]] : []),
    ["tags", "tag", site?.siteSettings ? l("原文标签", "Source tags") : l("标签管理", "Tags")], ["images", "image", l("图片资源", "Images")],
    ["sync", "sync", l("版本同步", "Git sync")], ["publish", "send", l("发布中心", "Publishing")],
  ];
  return <nav className="navigation" aria-label={l("博客导航", "Blog navigation")}>
    <div className="brand"><img src={mark} alt="" />ZiCode <span>Blog</span></div>
    <button className="site-switch" onClick={() => setPicker(true)} disabled={model.busy || view.locked || !!model.currentBuild?.active}
      aria-haspopup="dialog" title={l("切换站点", "Switch site")}>
      <span className="site-avatar">{site?.name?.slice(0, 1) || "Z"}</span>
      <span><b>{site?.name || l("选择站点", "Select site")}</b><small>{site?.framework === "hugo" ? "Hugo" : "Astro"}</small></span>
      <Icon name="down" size={15} />
    </button>
    {picker && <SitePicker model={model} view={view} close={() => setPicker(false)} />}
    <button className="btn primary create" disabled={model.busy || !model.root} onClick={view.create}>
      <Icon name="add" size={19} />{t("New article")}
    </button>
    <div className="nav-section">
      <h2>{l("内容", "Library")}</h2>
      {filters().map(([key, icon, label]) => <button key={key} onClick={() => view.browse(key)}
        aria-current={view.panel === "editor" && view.filter === key ? "page" : undefined}>
        <Icon name={icon} />{label}<small>{site?.paths.filter(path => selectFilter(model, key, path)).length ?? 0}</small>
      </button>)}
    </div>
    <div className="nav-section">
      <h2>{l("站点", "Site")}</h2>
      {tools.map(([key, icon, label]) => <button key={key} aria-current={view.panel === key ? "page" : undefined}
        onClick={() => view.show(key)}><Icon name={icon} />{label}</button>)}
    </div>
    <div className="nav-footer">
      <button className="text-btn" aria-current={view.panel === "settings" ? "page" : undefined} onClick={() => view.show("settings")}><Icon name="settings" />{l("设置", "Settings")}</button>
      <button className="icon-btn" onClick={toggleTheme} aria-label={theme === "light" ? l("切换深色模式", "Dark mode") : l("切换浅色模式", "Light mode")}
        title={theme === "light" ? l("深色模式", "Dark mode") : l("浅色模式", "Light mode")}><Icon name={theme === "light" ? "moon" : "sun"} /></button>
    </div>
  </nav>;
}

export function Library({ model, view }: { model: BlogWorkspace; view: View }) {
  const { site, edit, dirty, limit, query, setQuery, setLimit } = model;
  const [order, setOrder] = useState("new");
  const paths = site ? latest(site, model.paths.filter(path => selectFilter(model, view.filter, path))) : [];
  if (order === "old") paths.reverse();
  if (order === "name") paths.sort((a, b) => (site?.catalog?.[a]?.title || a).localeCompare(site?.catalog?.[b]?.title || b, document.documentElement.lang));
  return <aside className="library" aria-label={t("Article list")}>
    <header><h2>{sectionName(view.filter)}</h2><small>{paths.length}</small>
      <label className="icon-btn sort" title={l("排序", "Sort")}><Icon name="sort" size={19} />
        <select aria-label={l("文章排序", "Sort articles")} value={order} onChange={e => setOrder(e.target.value)}>
          <option value="new">{l("日期从新到旧", "Newest first")}</option><option value="old">{l("日期从旧到新", "Oldest first")}</option>
          <option value="name">{l("标题顺序", "Title")}</option>
        </select>
      </label>
      <button className="icon-btn compact-create" onClick={view.create} aria-label={t("New article")}><Icon name="add" /></button>
    </header>
    <div className="search-box"><Icon name="search" size={17} />
      <input type="search" placeholder={l("搜索文章、分类或标签", "Search articles, categories, tags")} value={query}
        aria-label={t("Find articles, categories or tags")} onChange={e => { setQuery(e.target.value); setLimit(100); }} />
      {!query && <kbd>/</kbd>}
    </div>
    <div className="entries">
      {paths.slice(0, limit).map(path => {
        const item = site?.catalog?.[path];
        const selected = edit?.path === path;
        const featured = selectFilter(model, "star", path);
        return <button className="entry" key={path} disabled={model.busy} aria-current={selected ? "page" : undefined}
          onClick={() => view.openArticle(path)} title={path}>
          <strong>{dirty && selected && <i className="dirty-dot" aria-label={t("Unsaved changes")} />}{item?.title || path}</strong>
          <span className="excerpt">{item?.description || path}</span>
          <span className="entry-foot"><time>{item?.pubDate?.slice(0, 10) || "—"}</time>
            {item?.offline ? <em>{l("已下线", "Offline")}</em> : item?.draft ? <em className="draft-chip">{t("Draft")}</em> :
              item && site?.framework === "astro" && isPrivate(item) ? <em>{l("私密", "Private")}</em> :
              item?.categories?.[0] && <span>{item.categories[0]}</span>}
            {featured && <span className="featured" title={l("推荐", "Featured")}><Icon name="star" size={13} solid /></span>}
            {selectFilter(model, "changes", path) && <span className="change" title={l("待同步", "Changes")}><Icon name="sync" size={13} /></span>}
          </span>
        </button>;
      })}
      {!paths.length && <div className="empty"><Icon name="articles" size={28} />
        <p>{query ? t("No matching articles") : t("No articles yet")}</p>
        {query ? <button className="btn" onClick={() => setQuery("")}>{l("清空搜索", "Clear search")}</button>
          : <button className="btn" onClick={view.create}>{t("New article")}</button>}</div>}
      {limit < paths.length && <button className="btn" onClick={() => setLimit(limit + 100)}>{t("Show more")}</button>}
    </div>
  </aside>;
}
