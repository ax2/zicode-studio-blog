import { useState } from "react";
import { l } from "./api";

type Category = "included" | "missing" | "review" | "hidden";
type Row = { path: string; title: string; output?: string; state: Category;
  reason?: "route" | "multiple" | "collision" | "stale" };
export type ArticleAudit = { counts: Record<Category, number>; rows: Row[] };
export type SourceCheck = {
  expected: string; branch?: string; head?: string; comparison?: string; remote: "cached" | "github";
  blocked: boolean; changed?: number; untracked?: number;
  changes?: { articles: number; assets: number; site: number; other: number };
  state: "unreadable" | "unavailable" | "diverged" | "branch" | "dirty" | "synced" | "cached";
};

export function SourceSummary({ source }: { source: SourceCheck }) {
  const { state, head, branch, expected, comparison, changes, remote } = source;
  const label = {
    unreadable: l("无法读取源码仓库，请检查目录和 Git 配置。", "Check the source folder and Git configuration."),
    unavailable: remote === "cached" ? l("没有本地上游记录", "No cached upstream") :
      l("无法核实上游版本", "Upstream unavailable"),
    diverged: l("本机与上游版本不同", "Local and upstream revisions differ"),
    branch: l("应在分支 ", "Expected branch ") + expected,
    dirty: l("源码未全部提交", "Uncommitted source changes"),
    synced: l("源码已同步", "Source is up to date"),
    cached: l("与本地上游记录一致", "Matches cached upstream"),
  }[state];
  return <section className={"source-check" + (source.blocked ? " caution" : "")}
    aria-label={l("源码同步", "Source sync")}>
    <div><strong>{label}</strong>{head && <code title={head}>{branch || "HEAD"} · {head.slice(0, 8)}</code>}</div>
    {changes && (!!source.changed || !!source.untracked) && <p>
      {l("文章", "Articles")} {changes.articles} · {l("资源", "Assets")} {changes.assets} · {l("站点", "Site")} {changes.site} · {l("其他", "Other")} {changes.other}
      {!!source.untracked && <> · {l("未跟踪文章", "Untracked articles")} {source.untracked}</>}
    </p>}
    {head && <small>{remote === "cached" ? l("仅比较本地记录，未联网", "Cached reference only. No network check.") :
      l("直接核对 GitHub 分支", "Live GitHub branch check")}
      {comparison && <> · <code title={comparison}>{comparison.slice(0, 8)}</code></>}</small>}
  </section>;
}

const groups: Category[] = ["included", "missing", "review", "hidden"];
const limit = 12;

export function ArticleChecklist({ audit, disabled, edit }: {
  audit: ArticleAudit; disabled: boolean; edit?: (path: string) => void;
}) {
  const [show, setShow] = useState<Category | "all">("all");
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const labels = { included: l("已收录", "Included"), missing: l("缺失", "Missing"),
    review: l("待复查", "Review"), hidden: l("暂不公开", "Non-public") };
  const reasons = { route: l("路径无法判断", "Unknown route"), collision: l("路径冲突", "Route conflict"),
    multiple: l("有多个输出", "Multiple pages"), stale: l("文章比页面新", "Source is newer") };
  const keyword = query.trim().toLowerCase();
  const visible = opened ? audit.rows.filter(row => (show === "all" || row.state === show) &&
    (!keyword || [row.title, row.path, row.output].some(s => s?.toLowerCase().includes(keyword)))) : [];
  const start = page * limit;
  const end = Math.min(start + limit, visible.length);
  function select(value: Category | "all") {
    setShow(value);
    setOpened(true);
    setQuery("");
    setPage(0);
  }
  return <section className="article-check" aria-label={l("文章收录", "Article coverage")}>
    <div className="coverage-heading">
      <strong>{l("文章收录", "Article coverage")} · {audit.rows.length.toLocaleString()}</strong>
      <button type="button" className="text-btn" aria-expanded={opened} onClick={() => opened ? setOpened(false) : select("all")}>
        {opened ? l("收起", "Collapse") : l("查看全部", "View all")}
      </button>
    </div>
    <div className="coverage-counts">
      {groups.map(group => <button key={group} type="button" data-state={group} disabled={!audit.counts[group]}
        aria-pressed={opened && show === group} onClick={() => select(group)}>
        <b>{audit.counts[group].toLocaleString()}</b><span>{labels[group]}</span>
      </button>)}
    </div>
    {opened && <>
      <div className="release-filter">
        <input type="search" value={query} aria-label={l("筛选文章", "Filter articles")}
          placeholder={l("搜索标题、文件名或输出路径", "Search title, source or output path")}
          onChange={event => { setQuery(event.target.value); setPage(0); }} />
        {show !== "all" && <button className="text-btn" onClick={() => select("all")}>{l("全部", "All")}</button>}
      </div>
      {!!visible.length && <ul className="article-matches" key={JSON.stringify([query, show, page])}>
        {visible.slice(start, end).map(row => <li key={row.path}>
          <div><strong>{row.title}</strong><code>{row.path}</code>
            {row.output && <code>→ {row.output}</code>}</div>
          <div><span data-state={row.state}>{row.reason ? reasons[row.reason] : labels[row.state]}</span>
            {edit && <button type="button" className="text-btn" disabled={disabled}
              aria-label={l("定位文章 ", "Open article ") + row.title} onClick={() => edit(row.path)}>
              {l("定位", "Open")}</button>}</div>
        </li>)}
      </ul>}
      <div className="release-pages">
        {visible.length > limit && <button className="text-btn" disabled={!page} onClick={() => setPage(page - 1)}>{l("上一页", "Previous")}</button>}
        <small role="status">{visible.length ? (start + 1) + "–" + end + " / " + visible.length : l("没有匹配的文章", "No matching articles")}</small>
        {visible.length > limit && <button className="text-btn" disabled={end === visible.length} onClick={() => setPage(page + 1)}>{l("下一页", "Next")}</button>}
      </div>
    </>}
  </section>;
}
