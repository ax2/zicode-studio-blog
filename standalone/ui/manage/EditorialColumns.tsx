import { useMemo, useState } from "react";
import { Icon } from "../Icon";
import { l } from "../api";
import { Confirm, directorySize, moveItem, Pager, Reorder, Search } from "./EditorialControls";
import { EditorialPosts } from "./EditorialPosts";
import type { PanelProps, Post, SiteConfig } from "./types";
import "./editorial.css";

type Column = NonNullable<SiteConfig["columns"]>[number];

function byColumn(posts: Post[]) {
  const groups = new Map<string, Post[]>();
  for (const post of posts) {
    const name = post.column.trim();
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(post);
  }
  return groups;
}

function OrderPreview({ articles, priority }: { articles: Post[]; priority: string[] }) {
  const [open, setOpen] = useState(false);
  const [page, go] = useState(0);
  const size = 6;
  const ordered = new Map(articles.map(post => [post.slug, post]));
  const pinned = priority.map(slug => ordered.get(slug)!);
  for (const slug of priority) ordered.delete(slug);
  const all = [...pinned, ...ordered.values()];
  const current = Math.min(page, Math.max(0, Math.ceil(all.length / size) - 1));
  const start = current * size;
  const label = l("专栏文章顺序", "Column article order");
  return <div className="ed-source">
    <div className="ed-line">
      <strong>{l("优先展示", "Prioritized")} · {priority.length} / {all.length}</strong>
      <button type="button" className="text-btn" aria-expanded={open} onClick={() => { setOpen(!open); go(0); }}>
        <Icon name="preview" size={15} />{open ? l("收起预览", "Hide preview") : l("预览文章顺序", "Preview article order")}
      </button>
    </div>
    <small>{l("已选文章按手动顺序排在前面，其余保留站点原有顺序。", "Selected articles come first. The others keep their original site order.")}</small>
    {open && <>
      <ol className="ed-chosen" aria-label={label} start={start + 1}>
        {all.slice(start, start + size).map((article, i) => <li key={article.slug}>
          <span className="ed-number">{start + i + 1}</span>
          <span className="ed-article"><span className="ed-cut" title={article.title}>{article.title || article.slug}</span>
            <small>{start + i < priority.length ? l("手动优先", "Prioritized") : l("沿用原顺序", "Original order")}</small>
          </span>
        </li>)}
      </ol>
      <Pager name={label} size={size} total={all.length} page={current} go={go} />
    </>}
  </div>;
}

export function EditorialColumns({ value, posts, update, disabled }: PanelProps) {
  const groups = useMemo(() => byColumn(posts), [posts]);
  const rules = value.columns ?? [];
  const configured = new Set(rules.map(rule => rule.name));
  const automatic = [...groups.keys()].filter(name => !configured.has(name)).map(name => ({
    name, description: "", home: true, menu: true, posts: [] as string[],
  }));
  const entries = [...rules, ...automatic];
  const [selection, select] = useState("");
  const [query, search] = useState("");
  const [page, go] = useState(0);
  const index = Math.max(0, entries.findIndex(entry => entry.name === selection));
  const column = entries[index];
  const managed = index < rules.length;
  const articles = groups.get(column?.name) ?? [];
  const allowed = new Set(articles.map(article => article.slug));
  const clean = (slugs: string[]) => [...new Set(slugs.filter(slug => allowed.has(slug)))];
  const priority = clean(column?.posts ?? []);
  const matches = entries.filter(entry => (entry.name + " " + entry.description).toLowerCase().includes(query.trim().toLowerCase()));
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / directorySize) - 1));
  const start = current * directorySize;
  const name = l("专栏", "Columns");

  function focus(position: number) {
    select(column.name);
    search("");
    go(Math.floor(position / directorySize));
  }
  function change(patch: Partial<Omit<Column, "name">>) {
    const next = { ...column, ...patch, posts: clean(patch.posts ?? priority) };
    update({ columns: managed ? rules.map((rule, i) => i === index ? next : rule) : [...rules, next] });
    if (!managed) focus(rules.length);
  }
  function restore() {
    const remaining = rules.filter((_, i) => i !== index);
    update({ columns: remaining });
    const inherited = [...groups.keys()].filter(key => key === column.name || !configured.has(key));
    const restored = inherited.indexOf(column.name);
    if (restored === -1) { select(""); search(""); go(0); }
    else focus(remaining.length + restored);
  }

  return <fieldset className="ed-root" disabled={disabled}>
    {!entries.length ? <div className="ed-welcome">
      <strong>{l("暂无专栏", "No columns yet")}</strong>
      <p>{l("在公开文章中填写专栏名称后，这里会自动汇总。", "Assign a column in a public article to list it here.")}</p>
    </div> : <div className="ed-layout">
      <div className="ed-directory">
        <h3>{name} <span className="ed-count">{entries.length}</span></h3>
        <Search label={l("搜索专栏", "Search columns")} value={query} onChange={next => { search(next); go(0); }} />
        <div className="ed-items">
          {matches.slice(start, start + directorySize).map(entry =>
            <button className="ed-item" type="button" key={entry.name} aria-pressed={entry === column} onClick={() => select(entry.name)}>
              <span className="ed-cut" title={entry.name}>{entry.name}</span>
              {configured.has(entry.name) && <small>{l("已设置", "Custom")}</small>}
              <span className="ed-count">{groups.get(entry.name)?.length ?? 0}</span>
            </button>)}
        </div>
        {!matches.length && <p className="ed-empty">{l("没有匹配项", "No matches")}</p>}
        <Pager name={name} total={matches.length} page={current} size={directorySize} go={go} />
        <small>{l("已设置的专栏优先排列。调整展示不会更改文章原文。", "Customized columns come first. Display settings leave the articles unchanged.")}</small>
      </div>

      <div className="ed-detail" key={column.name}>
        <div className="ed-line">
          <h3>{l("专栏设置", "Column settings")} <span className="ed-count">{articles.length} {l("篇", "articles")}</span></h3>
          {managed ? <Reorder name={column.name} index={index} count={rules.length} move={to => {
            update({ columns: moveItem(rules, index, to) });
            focus(to);
          }} /> : <button type="button" className="btn" onClick={() => change({})}>
            <Icon name="sort" size={15} />{l("加入优先排序", "Prioritize column")}
          </button>}
        </div>
        <label className="ed-field">{l("原始专栏名称", "Original column name")}<input readOnly value={column.name} /></label>
        {!articles.length ? <p className="ed-empty">{l("没有公开文章归属此专栏。可恢复默认设置以移除旧规则。",
          "No public articles belong to this column. Restore defaults to remove the old rule.")}</p> : <>
          <label className="ed-field">{l("专栏简介", "Column description")}
            <textarea value={column.description} rows={3} maxLength={600} onChange={event => change({ description: event.target.value })} />
          </label>
          <div className="ed-switches">
            <label><input type="checkbox" checked={column.home} onChange={event => change({ home: event.target.checked })} />{l("首页展示", "Show on homepage")}</label>
            <label><input type="checkbox" checked={column.menu} onChange={event => change({ menu: event.target.checked })} />{l("导航可见", "Show in navigation")}</label>
          </div>
          {column.posts.length !== priority.length && <div className="ed-preview">
            <small className="ed-warning">{l("部分优先项重复或不属于本栏，已从预览排除。更新本栏时将移除这些引用。",
              "Duplicate or non-member entries are excluded. Updating this column removes those references.")}</small>
            <button type="button" className="btn" onClick={() => change({ posts: priority })}>{l("清理无效引用", "Remove invalid references")}</button>
          </div>}
          <OrderPreview articles={articles} priority={priority} />
          <EditorialPosts posts={articles} selected={priority} onChange={slugs => change({ posts: slugs })}
            empty={l("当前沿用原顺序。可从本栏文章中选出优先项。", "Original order applies. Choose articles from this column to prioritize them.")} />
        </>}
        {managed && <Confirm action={l("恢复默认设置", "Restore defaults")}
          note={l("移除当前专栏的展示与排序规则？文章内容和归属保持不变。", "Remove this column’s display and ordering rule? Articles and membership stay intact.")}
          onConfirm={restore} />}
      </div>
    </div>}
  </fieldset>;
}
