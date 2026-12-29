import { useMemo, useState } from "react";
import { Icon } from "../Icon";
import { l } from "../api";
import { moveItem, Pager, Reorder, Search } from "./EditorialControls";
import type { Post } from "./types";

const pageSize = 6;
type PickerProps = {
  initialQuery?: string;
  posts: Post[];
  selected: string[];
  onChange: (slugs: string[]) => void;
  single?: boolean;
  inherited?: Set<string>;
  hint?: (slug: string) => string;
  empty?: string;
};

function Article({ post, note }: { post: Post; note?: string }) {
  return <span className="ed-article">
    <span className="ed-cut" title={post.title}>{post.title || post.slug}</span>
    <small className="ed-cut" title={post.slug}>
      {post.date.slice(0, 10)}{post.categories[0] && " · " + post.categories[0]}
      {post.views != null && " · " + post.views.toLocaleString() + l(" 阅读", " views")}
      {note && <span className="ed-warning"> · {note}</span>}
    </small>
  </span>;
}

export function EditorialPosts({ posts, selected, onChange, single, inherited, hint, empty, initialQuery }: PickerProps) {
  const [query, setQuery] = useState(initialQuery ?? "");
  const [sort, setSort] = useState("date");
  const [showInherited, setShowInherited] = useState(false);
  const [page, go] = useState(0);
  const index = useMemo(() => new Map(posts.map(post => [post.slug, post])), [posts]);
  const search = useMemo(() => posts.map(post => ({
    post,
    text: [post.title, post.slug, post.column, ...post.categories, ...post.tags].join(" ").toLowerCase(),
  })), [posts]);
  const results = useMemo(() => {
    const words = query.toLowerCase().trim().split(/\s+/);
    return search.filter(({ post, text }) =>
      (!showInherited || inherited?.has(post.slug)) && words.every(word => text.includes(word))
    ).map(hit => hit.post).sort((a, b) =>
      (sort === "views" ? (b.views ?? -1) - (a.views ?? -1) : 0) ||
      (sort === "title" ? a.title.localeCompare(b.title) : b.date.localeCompare(a.date)) ||
      a.slug.localeCompare(b.slug));
  }, [search, query, sort, inherited, showInherited]);
  const current = Math.min(page, Math.max(0, Math.ceil(results.length / pageSize) - 1));
  const chosen = new Set(selected);
  const remove = (slug: string) => onChange(selected.filter(item => item !== slug));
  return <div className="ed-picker">
    <div className="ed-line">
      <h3>{inherited ? l("手动关联", "Manually linked") : l("已选文章", "Selected articles")} <span className="ed-count">{selected.length}</span></h3>
      {inherited && <label className="ed-inherited"><input type="checkbox" checked={showInherited}
        onChange={e => { setShowInherited(e.target.checked); go(0); }} />
        {l("仅看原文归属", "From originals")} · {inherited.size}
      </label>}
    </div>
    {selected.length > 0 ? <ol className="ed-chosen">
      {selected.map((slug, i) => {
        const post = index.get(slug);
        const title = post?.title || slug;
        const label = l("移除", "Remove") + " · " + title;
        return <li key={slug}>
          <span className="ed-number">{String(i + 1).padStart(2, "0")}</span>
          {post ? <Article post={post} note={inherited?.has(slug) ? l("也来自原文", "Also inherited") : undefined} />
            : <span className="ed-article ed-alert">{l("找不到文章", "Article not found")} · {slug}</span>}
          <Reorder name={title} index={i} count={selected.length} move={to => onChange(moveItem(selected, i, to))} />
          <button type="button" aria-label={label} title={label} className="icon-btn" onClick={() => remove(slug)}>
            <Icon name="close" size={16} />
          </button>
        </li>;
      })}
    </ol> : <p className="ed-empty">{empty ?? l("从下方选择文章", "Choose articles below")}</p>}
    <div className="ed-filter">
      <Search label={l("搜索文章、路径、分类或标签", "Search articles, slugs, categories or tags")}
        value={query} onChange={s => { setQuery(s); go(0); }} />
      <select aria-label={l("文章排序", "Sort articles")} value={sort} onChange={e => { setSort(e.target.value); go(0); }}>
        <option value="date">{l("最新", "Newest")}</option>
        <option value="views">{l("阅读量", "Views")}</option>
        <option value="title">{l("标题", "Title")}</option>
      </select>
    </div>
    <div className="ed-results">
      {results.slice(current * pageSize, (current + 1) * pageSize).map(post => {
        const active = chosen.has(post.slug);
        const original = inherited?.has(post.slug) && !active;
        const note = original ? l("原文归属", "From original") : hint?.(post.slug);
        return <button className="ed-result" type="button" key={post.slug}
          aria-pressed={active || original} disabled={original}
          aria-label={(original ? l("原文归属", "Inherited") : active ? l("取消选择", "Unselect") : l("选择", "Select")) + " · " + (post.title || post.slug)}
          title={note || post.slug} onClick={() => active ? remove(post.slug) : onChange(single ? [post.slug] : [...selected, post.slug])}>
          <Article post={post} note={note} />
          <Icon name={active || original ? "check" : "add"} size={17} />
        </button>;
      })}
      {!results.length && <p className="ed-empty">{!posts.length ? l("站点中还没有可选文章", "No articles available")
        : l("找不到文章，请尝试其他筛选条件", "No matches. Try a different filter.")}</p>}
    </div>
    <Pager name={l("文章", "Articles")} page={current} size={pageSize} total={results.length} go={go} />
  </div>;
}
