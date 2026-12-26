import { useId, useMemo, useRef, useState } from "react";
import { l } from "../api";
import { Icon } from "../Icon";
import { articleSlug, articleUsage } from "./article-usage";
import type { Post, SiteConfig, SiteSection, TagAlias } from "./types";
import "./article-usage.css";

type Props = { value: SiteConfig; posts: Post[]; go: (section: SiteSection) => void; origin?: string; tagAliases?: TagAlias[] };
const pageSize = 5;

function References({ value, post, go, origin, tagAliases }: Omit<Props, "posts"> & { post: Post }) {
  const groups = useMemo(() => articleUsage(value, post, origin, l, tagAliases), [value, post, origin, tagAliases]);
  const names: Partial<Record<SiteSection, string>> = {
    placements: l("文章展示", "Placement"), topics: l("专题", "Topics"), columns: l("专栏", "Columns"),
    categories: l("分类", "Categories"), tags: l("标签", "Tags"), menu: l("菜单", "Menus"),
    pages: l("静态页", "Pages"), seo: "SEO / GEO",
  };
  return <>
    {Array.from(groups, ([section, entries]) => <div key={section} className="au-group">
      <button className="text-btn" type="button" onClick={() => go(section)}>
        {names[section]}<Icon name="right" size={15} />
      </button>
      <div>{entries.map((entry, i) => <div key={i} className="au-reference">
        <span>{entry.title}</span>
        <small className={entry.caution ? "au-attention" : undefined}>{entry.note}</small>
      </div>)}</div>
    </div>)}
    {!groups.size && <p className="au-empty">{l("当前草稿没有找到这篇文章的引用。", "No references found in the current draft.")}</p>}
    <small className="au-disclaimer">{l("序号表示草稿中的手动顺序。最新文章、自动推荐和实际排名以构建结果为准。",
      "Numbers show draft order. Check the build for recent articles, automatic suggestions and final rankings.")}</small>
  </>;
}

export function ArticleUsage({ value, posts, go, origin, tagAliases }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selected, select] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const active = selected && posts.find(post => post.slug === selected);
  const matches = useMemo(() => {
    const text = query.trim();
    if (!open || !text) return posts;
    const target = articleSlug(text, origin);
    if (target) return posts.filter(post => post.slug.normalize("NFC") === target);
    const words = text.toLowerCase().split(/\s+/);
    return posts.filter(post => {
      const haystack = [post.title, "/blog/" + post.slug + "/", post.column].join(" ").toLowerCase();
      return words.every(word => haystack.includes(word));
    });
  }, [open, query, posts, origin]);
  const start = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1)) * pageSize;
  const visible = matches.slice(start, start + pageSize);
  const title = l("文章引用", "Article references");
  return <section className="article-usage" aria-label={title} onKeyDown={event => {
    if (event.key === "Escape" && open && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      select("");
      input.current?.focus();
    }
  }}>
    <div className="au-heading">
      <h2>{title}</h2>
      {posts.length ? <>
        <label className="au-search">
          <Icon name="search" size={16} />
          <input ref={input} type="search" aria-label={l("查找公开文章", "Find a public article")}
            value={query} placeholder={l("输入标题、专栏或文章地址", "Title, column or article URL")}
            onChange={event => { setQuery(event.target.value); setPage(0); select(""); setOpen(true); }}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (open && !active && visible.length) select(visible[0].slug);
                setOpen(true);
              }
            }} />
        </label>
        <button type="button" className="text-btn" aria-controls={id} aria-expanded={open} onClick={() => { select(""); setOpen(!open); }}>
          {open ? l("收起", "Collapse") : l("浏览文章", "Browse articles")}<Icon name="down" size={15} />
        </button>
      </> : <small>{l("暂无公开文章", "No public articles yet")}</small>}
    </div>
    <div id={id} hidden={!open}>
      {open && posts.length > 0 && (active ? <>
        <div className="au-selection">
          <div><strong>{active.title || active.slug}</strong><code>/blog/{active.slug}/</code></div>
          <button type="button" className="text-btn" onClick={() => { select(""); input.current?.focus(); }}>
            {l("切换文章", "Change article")}
          </button>
        </div>
        <References value={value} post={active} origin={origin} go={go} tagAliases={tagAliases} />
      </> : <>
        <div className="au-results">
          {visible.map(post => <button type="button" key={post.slug} onClick={() => select(post.slug)}>
            <span>{post.title || post.slug}<code>/blog/{post.slug}/</code></span>
            <small>{post.date.slice(0, 10)}</small><Icon name="right" size={15} />
          </button>)}
        </div>
        {!matches.length && <p className="au-empty">{l("没有匹配的公开文章，试试标题或公开地址。",
          "No matching articles. Try a title or public URL.")}</p>}
        {matches.length > pageSize && <div className="au-pager">
          <small>{start + 1}–{start + visible.length} / {matches.length}</small>
          <button type="button" className="text-btn" disabled={start === 0} onClick={() => setPage(start / pageSize - 1)}>{l("上一页", "Previous")}</button>
          <button type="button" className="text-btn" disabled={start + pageSize >= matches.length} onClick={() => setPage(start / pageSize + 1)}>{l("下一页", "Next")}</button>
        </div>}
      </>)}
    </div>
  </section>;
}
