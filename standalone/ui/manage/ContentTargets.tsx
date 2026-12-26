import { useId, useRef, useState } from "react";
import { l } from "../api";
import { Icon } from "../Icon";
import type { PanelProps, StaticPage } from "./types";

export function validLink(href: string) {
  if (!href || href.length > 1024 || /[\s\\\x00-\x1f\x7f]/.test(href)) return false;
  if (href.startsWith("/")) return !href.startsWith("//");
  if (!/^https:\/\/[^/]/i.test(href)) return false;
  try {
    const url = new URL(href);
    return !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}

export function pagePath(page: StaticPage) {
  return "/" + page.slug + "/";
}

// Menu links may use the public origin, fragments or queries. Count only this site's paths.
export function localRoute(href: string, origin: string) {
  if (!validLink(href)) return undefined;
  try {
    const base = new URL(origin || "https://preview.invalid");
    const target = new URL(href, base);
    if (target.origin !== base.origin) return undefined;
    return target.pathname.replace(/\/+$/, "") || "/";
  } catch { return undefined; }
}

export function visiblePages(pages: StaticPage[], builtins: StaticPage[]) {
  const custom = new Set(pages.map(page => page.slug));
  return [...pages, ...builtins.filter(page => !custom.has(page.slug))].filter(page => !page.hidden);
}

type Target = { title: string; href: string; description: string; kind: string; noindex?: boolean };

export function destinations({ value, builtins, posts }: PanelProps): Target[] {
  const active = new Set(posts.map(post => post.slug));
  return [
    { kind: l("首页", "Home"), title: l("首页", "Home"), href: "/", description: value.seo.description },
    ...visiblePages(value.pages, builtins).map(page => ({
      kind: l("页面", "Page"), href: pagePath(page),
      title: page.title, description: page.description, noindex: page.noindex,
    })),
    ...value.topics.filter(topic => !topic.hidden).map(topic => ({
      kind: l("专题", "Topic"), title: topic.title, description: topic.description,
      href: topic.href || "/topics/" + topic.slug + "/",
      noindex: !topic.href && !topic.posts.some(slug => active.has(slug)),
    })),
    ...posts.map(post => ({
      kind: l("文章", "Article"), title: post.title, description: post.description, href: "/blog/" + post.slug + "/",
    })),
  ].filter(item => validLink(item.href));
}

export function TargetPicker({ targets, onPick }: {
  targets: Target[]; onPick: (item: Target) => void;
}) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(30);
  function close() {
    setOpen(false);
    setSearch("");
    setLimit(30);
    toggle.current?.focus();
  }
  const query = search.trim().toLowerCase();
  const matches = open ? targets.filter(item =>
    (item.kind + " " + item.title + " " + item.href).toLowerCase().includes(query)) : [];
  return <div className="cs-pick" onKeyDown={event => {
    if (open && event.key === "Escape") { event.stopPropagation(); close(); }
  }}>
    <button className="text-btn" type="button" ref={toggle} aria-expanded={open} aria-controls={id}
      onClick={() => open ? close() : setOpen(true)}>
      <Icon name="link" size={16} />{l("选择页面、文章或专题", "Choose a page, article or topic")}
      <Icon name="down" size={15} />
    </button>
    {open && <div id={id} className="cs-picker">
      <input type="search" autoFocus aria-label={l("搜索目标", "Search destinations")}
        placeholder={l("搜索标题、类型或地址", "Search title, type or URL")} value={search}
        onChange={event => { setSearch(event.target.value); setLimit(30); }} />
      <div className="cs-scroll">
        {matches.slice(0, limit).map((item, index) =>
          <button className="cs-choice" type="button" key={item.href + index} onClick={() => { onPick(item); close(); }}>
            <span><b>{item.title}</b><small>{item.kind}</small></span><code>{item.href}</code>
          </button>)}
        {matches.length === 0 && <small>{l("没有匹配的公开内容", "No matching public content")}</small>}
        {matches.length > limit && <button className="text-btn" type="button" onClick={() => setLimit(limit + 30)}>
          {l("显示更多", "Show more")} · {matches.length - limit}
        </button>}
      </div>
    </div>}
  </div>;
}
