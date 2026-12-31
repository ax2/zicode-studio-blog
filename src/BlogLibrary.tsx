import { useRef, useState, type ComponentType } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Site } from "./index";
import { ArticleArt } from "./ArticleArt";
import { MissingDrafts } from "./MissingDrafts";
import { useTerms } from "./BlogTerms";
import { Icon, type SymbolName } from "./BlogIcon";

// Fixed Astro front matter token (U+79C1 U+5BC6), independent of UI locale.
// Keep in sync with standalone/visibility.mjs. Only the badge uses t("Private").
export const ASTRO_PRIVATE_TAG = "\u79c1\u5bc6";

export type Filter = "articles" | "draft" | "changes" | "star" | "pinned";
export type Panel = "editor" | "tags" | "images" | "sync" | "publish" | "settings" | "manage";
export type View = {
  panel: Panel; filter: Filter; show(panel: Panel): void; browse(filter: Filter, tag?: string): void;
  terms: { tag: string; category: string };
  setTerms(terms: View["terms"]): void;
  backToList(): void;
  create(): void; openArticle(path: string): void; mobile: "list" | "editor" | "nav";
  locked?: boolean;
  placements?(area: "pinned" | "featured"): void;
  placementView?: "pinned" | "featured";
};

function pinned(model: BlogWorkspace, path: string) {
  const item = model.site?.catalog?.[path];
  return item?.pinned || model.site?.managedPins?.includes(item?.urlSlug ?? path.replace(/\.mdx?$/i, "")) || false;
}

function recommended(model: BlogWorkspace, path: string) {
  const item = model.site?.catalog?.[path];
  return item?.recommended || model.homes.has(item?.urlSlug ?? path.replace(/\.mdx?$/i, ""));
}

export function selectFilter(model: BlogWorkspace, filter: Filter, path: string) {
  const item = model.site?.catalog?.[path];
  if (filter === "draft") return !!item?.draft;
  if (filter === "star") return recommended(model, path);
  if (filter === "pinned") return pinned(model, path);
  if (filter === "changes") return model.workingChanges.has(path) || model.localCommits.has(path) || model.upstreamChanges.has(path);
  return true;
}

export function latest(site: Site, paths = site.paths) {
  return [...paths].sort((a, b) => (site.catalog?.[b]?.pubDate ?? "").localeCompare(site.catalog?.[a]?.pubDate ?? "") || a.localeCompare(b));
}
const filters = (): [Filter, SymbolName, string][] => [
  ["articles", "articles", t("All articles")],
  ["draft", "draft", t("Drafts")],
  ["pinned", "pin", t("Pinned posts")],
  ["star", "star", t("Featured")],
  ["changes", "sync", t("Pending changes")],
];
export function sectionName(filter: Filter) {
  return filters().find(item => item[0] === filter)![2];
}

export type SiteChooser = ComponentType<{ model: BlogWorkspace; view: View; close(): void }>;

export function siteLabel(site: Site | null) {
  return site?.name || site?.root?.split(/[\\/]/).pop() || t("Choose blog folder");
}

export function Navigation({ model, view, theme, toggleTheme, SitePicker, isolated }: {
  model: BlogWorkspace; view: View; theme?: string; toggleTheme?: () => void; SitePicker?: SiteChooser; isolated?: boolean;
}) {
  const [picker, setPicker] = useState(false);
  const { site } = model;
  const tools: [Panel, SymbolName, string][] = [
    ...(SitePicker && site?.siteSettings ? [["manage", "globe", t("Site manager")] as [Panel, SymbolName, string]] : []),
    ["tags", "tag", site?.siteSettings ? t("Source tags") : t("Tags")], ["images", "image", t("Images")],
    ["sync", "sync", t("Version sync")], ["publish", "send", t("Publishing")],
  ];
  return <nav className="navigation" aria-label={t("Blog navigation")}>
    <div className="brand"><svg aria-hidden="true" width="32" height="32" viewBox="0 0 40 40"><rect width="40" height="40" rx="12" fill="#126353"/><path fill="#fff" d="M8 12a3 3 0 0 1 3-3h20L16 26h14v2a3 3 0 0 1-3 3H7l15-17H8z"/><path fill="#badb8c" d="M33 14c-6 1-10 5-11 10 7-1 10-4 11-10Z"/></svg>ZiCode <span>{t("Blog")}</span></div>
    <button className="site-switch" onClick={() => SitePicker ? setPicker(true) : model.choose()}
      disabled={isolated || model.busy || view.locked || !!model.currentBuild?.active}
      aria-haspopup={SitePicker ? "dialog" : undefined} aria-label={SitePicker ? undefined : t("Choose blog folder")}
      aria-describedby={SitePicker || isolated ? undefined : model.directoryHelpId}
      title={SitePicker ? t("Switch site") : t("Choose blog folder")}>
      <span className="site-avatar">{siteLabel(site).slice(0, 1).toUpperCase()}</span>
      <span><b className="blog-site" title={model.root}>{siteLabel(site)}</b>{site?.framework &&
        <small className="blog-framework" translate="no">{site.framework === "hugo" ? "Hugo" : "Astro"}</small>}</span>
      {!isolated && <Icon name={SitePicker ? "down" : "folder"} size={15} />}
    </button>
    {!SitePicker && !isolated && <span id={model.directoryHelpId} hidden>
      {t("Choose the folder with the site configuration. If the site is inside a Git repository, choose the site folder inside it.")}
    </span>}
    {picker && SitePicker && <SitePicker model={model} view={view} close={() => setPicker(false)} />}
    <button className="btn primary create" disabled={model.busy || !model.root} onClick={view.create}>
      <Icon name="add" size={19} />{t("New article")}
    </button>
    <div className="nav-section">
      <h2>{t("Library")}</h2>
      {filters().map(([key, icon, label]) => <button key={key} disabled={!model.root} onClick={() => view.browse(key)}
        aria-current={view.panel === "editor" && view.filter === key ? "page" : undefined}>
        <Icon name={icon} />{label}<small>{site?.paths.filter(path => selectFilter(model, key, path)).length ?? 0}</small>
      </button>)}
    </div>
    <div className="nav-section">
      <h2>{t("Site")}</h2>
      {tools.map(([key, icon, label]) => <button key={key} data-tool={key} aria-current={view.panel === key ? "page" : undefined}
        aria-description={key === "sync" && site?.pendingPush ? t("Local commit saved · waiting to push") : undefined}
        disabled={!model.root} onClick={() => view.show(key)}>
        <Icon name={icon} />{label}
        {key === "sync" && site?.pendingPush && <small className="change" aria-hidden title={t("Local commit saved · waiting to push")}>↑</small>}
      </button>)}
    </div>
    <div className="nav-footer">
      <button className="text-btn" aria-current={view.panel === "settings" ? "page" : undefined} onClick={() => view.show("settings")}><Icon name="settings" />{t("Settings")}</button>
      {toggleTheme && <button className="icon-btn" onClick={toggleTheme} aria-label={theme === "light" ? t("Dark mode") : t("Light mode")}
        title={theme === "light" ? t("Dark mode") : t("Light mode")}><Icon name={theme === "light" ? "moon" : "sun"} /></button>}
    </div>
  </nav>;
}

export function Library({ model, view }: { model: BlogWorkspace; view: View }) {
  const { site, edit, dirty, limit, query, setQuery, setLimit } = model;
  const batchButton = useRef<HTMLButtonElement>(null);
  const [batch, setBatch] = useState(false);
  const [order, setOrder] = useState("new");
  const { category, tag } = view.terms;
  const categories = useTerms(site, "categories");
  const tags = useTerms(site, "tags");
  const filtering = category || tag;
  const paths = site ? latest(site, model.paths.filter(path => {
    const item = site.catalog?.[path];
    return selectFilter(model, view.filter, path) && (!category || item?.categories?.includes(category))
      && (!tag || item?.tags?.includes(tag));
  })) : [];
  function reset() {
    view.setTerms({ category: "", tag: "" }); setLimit(100);
  }
  if (order === "old") paths.reverse();
  if (order === "name") paths.sort((a, b) => (site?.catalog?.[a]?.title || a).localeCompare(site?.catalog?.[b]?.title || b, document.documentElement.lang));
  return <aside className="library" hidden={!model.showArticleList} id={model.articleListId} aria-label={t("Article list")}>
    <header><h2>{sectionName(view.filter)}</h2><small>{paths.length}</small>
      {edit && <button ref={batchButton} type="button" className="text-btn" disabled={model.busy} onClick={() => setBatch(true)}>{t("Batch images")}</button>}
      <label className="icon-btn sort" title={t("Sort")}><Icon name="sort" size={19} />
        <select aria-label={t("Sort articles")} value={order} onChange={e => setOrder(e.target.value)}>
          <option value="new">{t("Newest posts first")}</option><option value="old">{t("Oldest first")}</option>
          <option value="name">{t("Title")}</option>
        </select>
      </label>
      <button className="icon-btn compact-create" disabled={model.busy} onClick={view.create} aria-label={t("New article in list")}><Icon name="add" /></button>
    </header>
    {batch && edit && <ArticleArt key={edit.path} model={model} batch close={() => { setBatch(false); batchButton.current?.focus(); }} />}
    <div className="search-box blog-filter"><Icon name="search" size={17} />
      <input type="search" placeholder={t("Search articles, categories, tags")} value={query}
        aria-label={t("Find articles, categories or tags")} onChange={e => { setQuery(e.target.value); setLimit(100); }} />
      {!query && <kbd>/</kbd>}
    </div>
    {!!(categories.length || tags.length || filtering) && <div className="term-filters">
      <select aria-label={t("Filter by category")} value={category}
        onChange={e => { view.setTerms({ category: e.target.value, tag }); setLimit(100); }}>
        <option value="">{t("All categories")}</option>
        {category && !categories.some(([name]) => name === category) && <option>{category}</option>}
        {categories.map(([name]) => <option key={name}>{name}</option>)}
      </select>
      <select aria-label={t("Filter by tag")} value={tag}
        onChange={e => { view.setTerms({ category, tag: e.target.value }); setLimit(100); }}>
        <option value="">{t("All tags")}</option>
        {tag && !tags.some(([name]) => name === tag) && <option>{tag}</option>}
        {tags.map(([name]) => <option key={name}>{name}</option>)}
      </select>
      {filtering && <button className="icon-btn" aria-label={t("Clear filters")} onClick={reset}><Icon name="close" size={15} /></button>}
    </div>}
    <div className="entries blog-files" ref={model.articleList}>
      {site?.root && (view.filter === "articles" || view.filter === "draft") &&
        <MissingDrafts model={model} site={site} showList={view.backToList} />}
      {paths.slice(0, limit).map(path => {
        const item = site?.catalog?.[path];
        const selected = edit?.path === path;
        const featured = recommended(model, path);
        return <button className="entry" key={path} disabled={model.busy} aria-label={item?.title || path} aria-current={selected ? "page" : undefined}
          onClick={() => view.openArticle(path)} title={path}>
          <strong>{dirty && selected && <i className="dirty-dot" role="img" aria-label={t("Unsaved changes")} />}{item?.title || path}</strong>
          <span className="excerpt">{item?.description || (item?.title ? path : "")}</span>
          <span className="entry-foot"><time>{item?.pubDate?.slice(0, 10) || "—"}</time>
            {item?.offline ? <em role="img" aria-label={t("Article marked offline in source")}>{t("Offline article")}</em> : item?.draft ? <em role="img" aria-label={t("Draft article")} className="draft-chip">{t("Draft")}</em> :
              item && site?.framework === "astro" && item.tags?.some(tag => tag.trim() === ASTRO_PRIVATE_TAG) ? <em>{t("Private")}</em> :
              item?.categories?.[0] && <span>{item.categories[0]}</span>}
            <span className="blog-article-statuses">
              <span className="deployment-status" role="img" aria-label={t("Article deployment unknown")} title={t("Article deployment unknown")}><Icon name="cloud" size={13} /></span>
              {item?.offline && item.draft && <span role="img" title={t("Draft article")} aria-label={t("Draft article")}><Icon name="draft" size={13} /></span>}
              {pinned(model, path) && <span role="img" title={t("Pinned article")} aria-label={t("Pinned article")}><Icon name="pin" size={13} /></span>}
              {featured && <span role="img" className="featured" title={t("Recommended article")} aria-label={t("Recommended article")}><Icon name="star" size={13} solid /></span>}
              {(model.workingChanges.has(path) || dirty && selected) && <span role="img" className="change" title={t("Local article changes")} aria-label={t("Local article changes")}><Icon name="draft" size={13} /></span>}
              {model.localCommits.has(path) && <span role="img" className="change" title={t("Local article commits awaiting push")} aria-label={t("Local article commits awaiting push")}>↑</span>}
              {model.upstreamChanges.has(path) && <span role="img" className="change" title={t("Article changed in last fetched upstream")} aria-label={t("Article changed in last fetched upstream")}>↓</span>}
            </span>
          </span>
        </button>;
      })}
      {!paths.length && <div className="empty"><Icon name="articles" size={28} />
        <p role="status">{query || filtering ? t("No matching articles") : t("No articles yet")}</p>
        {query || filtering ? <button className="btn" onClick={() => { reset(); setQuery(""); }}>{filtering ? t("Reset search and filters") : t("Clear search")}</button>
          : null}</div>}
      {limit < paths.length && <button className="btn" onClick={() => setLimit(limit + 100)}>{t("Show more")}</button>}
    </div>
  </aside>;
}
