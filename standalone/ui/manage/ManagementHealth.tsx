import { useState } from "react";
import { l, readableTime } from "../api";
import { Icon, type SymbolName } from "../Icon";
import { LiveReport } from "./LiveReport";
import { ArticleUsage } from "./ArticleUsage";
import { indexTerms } from "./term-index";
import type { Finding, Health, LiveCheck, SiteConfig, SiteData, SiteSection, Statistics } from "./types";

export function sections(): [SiteSection, string][] {
  return [
    ["overview", l("概览", "Overview")], ["placements", l("文章展示", "Placement")],
    ["topics", l("专题", "Topics")], ["columns", l("专栏", "Columns")],
    ["categories", l("分类", "Categories")], ["tags", l("标签", "Tags")],
    ["pages", l("静态页", "Pages")], ["menu", l("菜单", "Menus")], ["seo", "SEO / GEO"],
    ["health", l("站点检查", "Checks")],
  ];
}
export const sectionTitle = (section: SiteSection) => sections().find(([key]) => key === section)?.[1] || "";

function reason(code: string) {
  const labels: Record<string, string> = {
    missingPost: l("找不到公开文章，请移除或替换", "Replace or remove this unavailable post"),
    localUnreadable: l("无法读取本机选文，请检查文章文件", "Cannot read the selected local article"),
    sourceMissing: l("GitHub 主分支缺少这篇选文，请先同步文章或更换选文", "Article missing on GitHub. Sync it first or choose another post."),
    sourceChanged: l("选文与 GitHub 上的版本不同，请先核对文章", "Article differs from GitHub. Review the source first."),
    sourceUnavailable: l("无法确认 GitHub 上的选文，请检查源目录后重试", "Cannot verify this article on GitHub. Check the source folder and retry."),
    missingColumn: l("专栏没有公开文章，请恢复默认设置", "Restore defaults for columns without public posts"),
    outsideColumn: l("文章不属于该专栏，请移除或替换", "Remove or replace posts from outside this column"),
    archiveLimit: l("归档置顶最多 18 篇", "Use up to 18 archive pins"),
    termLimit: l("热门分类和标签数量应为 0–30", "Use 0–30 popular categories or tags"),
    popularConflict: l("不能同时设为热门和排除热门", "An item cannot be featured and excluded"),
    conflict: l("同一篇文章同时被选入与排除", "A post is both included and excluded"),
    duplicate: l("存在重复项，请保留一个", "Remove duplicates"),
    limit: l("最新应为 1–50，热门应为 1–20", "Use 1–50 latest and 1–20 popular posts"),
    slug: l("地址无效或为系统保留", "Invalid or reserved slug"),
    term: l("请检查名称、保留字、路径符号和长度", "Check the name, reserved words, path characters and length"),
    alias: l("同一来源不能并入多个名称", "A source belongs to multiple names"),
    link: l("请使用有效站内路径或 HTTPS 地址", "Use a valid site path or HTTPS URL"),
    text: l("请检查必填文字和长度限制", "Check required text and field lengths"),
    body: l("已上线页面需要正文，最多 60,000 字符", "Published pages need a body of up to 60,000 characters"),
    removed: l("目标页已下线，请更新或移除链接", "Update or remove this link to an offline page"),
    metadata: l("无法读取文章信息，请检查文件头", "Check the article frontmatter"),
    collision: l("多篇文章使用同一地址", "Multiple articles share a URL"),
    notBuilt: l("没有站点地图，请完整构建站点", "Build the site to check the sitemap"),
    outdated: l("配置比站点地图新，请重新构建", "Rebuild to include the latest settings"),
    staleSearch: l("搜索索引与文章目录不一致", "Search index differs from the post catalog"),
    sitemapRoute: l("地图链接重复或站点地址不一致", "Duplicate or mismatched URL in sitemap"),
    sitemapMissing: l("地图中的地址没有对应页面", "A sitemap entry has no corresponding page"),
    stillIndexed: l("上次地图仍包含此页，请重建后核对", "Check this URL after rebuilding the sitemap"),
    missingOutput: l("构建结果与预期不一致", "Expected output differs from the last build"),
    unknown: l("上次构建中未找到目标，请核对地址", "Target missing from last build, check the URL"),
    emptyTopic: l("专题还没有文章", "Topic has no articles"),
    directTopic: l("指定了跳转链接，选文不会生成独立专题页", "A direct link takes precedence over selected posts"),
    missingDescription: l("未填写摘要", "Missing description"),
    repeatTitle: l("文章标题重复", "Duplicate title"),
    homeNoindex: l("首页将禁止索引", "The homepage will be excluded from indexing"),
    unsafeMarkdown: l("正文中的链接或格式无法完整显示", "Check Markdown links or formatting"),
    image: l("未找到本地图片，请核对引用路径", "Check the missing local image"),
  };
  return labels[code] ?? l("请核对设置", "Check settings");
}

export function Report({ health, go, open }: {
  health: Health; go(section: SiteSection): void; open?(path: string): void;
}) {
  const [limit, setLimit] = useState(12);
  function issue(item: Finding, index: number) {
    const disabled = item.path ? !open : item.section === "health";
    return <button key={index} disabled={disabled} onClick={() => item.path ? open?.(item.path) : go(item.section)}>
      <span>{reason(item.code)}{item.target && <small>{item.target}</small>}</span>
      <small>{sectionTitle(item.section)}{!disabled && <Icon name="right" size={15} />}</small>
    </button>;
  }
  return <div className="sm-report">
    {health.errors.length > 0 && <section className="sm-errors"><h3>{l("需要修复", "Required fixes")} · {health.errors.length}</h3>
      {health.errors.slice(0, limit).map(issue)}</section>}
    {health.warnings.length > 0 && <section><h3>{l("建议核对", "Review")} · {health.warnings.length}</h3>
      {health.warnings.slice(0, limit).map(issue)}</section>}
    {Math.max(health.warnings.length, health.errors.length) > limit && <button className="btn"
      onClick={() => setLimit(limit + 30)}>{l("查看更多", "Show more")}</button>}
  </div>;
}

type SummaryProps = {
  data: SiteData; value: SiteConfig; health: Health; stats: Statistics; live: boolean;
  go(section: SiteSection): void; refresh(): void; busy: boolean;
};
function Stats({ data, stats, live, refresh, busy }: SummaryProps) {
  const missing = data.posts.filter(post => !Object.hasOwn(stats.views, post.slug));
  const extra = stats.extra ?? 0;
  return <div className="sm-stats">
    <div><div>{live ? l("本机文章匹配线上读数", "Local posts with online counts") : l("本地阅读缓存", "Local readings")}</div>
      <strong>{Object.keys(stats.views).length} / {data.posts.length}</strong>
      <small>{l(" 篇有记录", " posts measured")}{stats.updated && " · " + readableTime(stats.updated)}</small>
    </div>
    {data.canReadLive && <button className="btn" disabled={busy} onClick={refresh}>
      <Icon name="sync" size={15} />{l("读取线上统计", "Fetch live counts")}</button>}
    {live && (!!missing.length || !!extra) && <details className="sm-mismatch">
      <summary>{l("按文章地址核对", "Compare URLs")} · {missing.length}{l(" 篇未匹配", " without a match")}
        {!!extra && " · " + extra + l(" 条仅在线上", " online only")}</summary>
      <p>{l("本机和线上目录可能不同。未匹配的读数不计作零，下面每组最多显示 100 个地址。",
        "The catalogs may differ. Missing readings are not counted as zero. Up to 100 URLs per group.")}</p>
      {!!missing.length && <section>
        <h3>{l("本机文章未匹配线上读数", "Local posts without online readings")}</h3>
        {missing.slice(0, 100).map(post => <div key={post.path}>{post.title}<code>/blog/{post.slug}/</code></div>)}
      </section>}
      {!!extra && <section>
        <h3>{l("线上统计中另有的地址", "Additional URLs in live statistics")}</h3>
        {stats.otherSlugs?.map(slug => <code key={slug}>/blog/{slug}/</code>)}
      </section>}
    </details>}
  </div>;
}

export function Overview(props: SummaryProps) {
  const { data, value, health, go } = props;
  const posts = new Map(data.posts.map(entry => [entry.slug, entry]));
  const p = value.placements;
  const grouped = (field: "categories" | "tags") => {
    return value[field].length + indexTerms(field, data.posts, value[field], data.tagAliases).automatic.length;
  };
  const quantities: [SiteSection, string, number][] = [
    ["placements", l("公开文章", "Public articles"), data.posts.length],
    ["topics", l("在用专题", "Active topics"), value.topics.filter(item => !item.hidden).length],
    ["categories", sectionTitle("categories"), grouped("categories")], ["tags", sectionTitle("tags"), grouped("tags")],
  ];
  const links: [SiteSection, SymbolName, string][] = [
    ["pages", "articles", l("管理页面内容与上线状态", "Edit page content and visibility")],
    ["menu", "menu", l("调整页头、页脚和链接顺序", "Order header and footer links")],
    ["seo", "search", l("维护搜索摘要与索引规则", "Edit summaries and indexing")],
  ];
  const n = health.errors.length + health.warnings.length;
  return <>
    <div className="sm-facts">{quantities.map(([section, title, count]) => <button key={section} onClick={() => go(section)}>
      <small>{title}<Icon name="right" size={14} /></small><strong>{count.toLocaleString()}</strong></button>)}</div>
    <ArticleUsage value={value} posts={data.posts} go={go} origin={data.origin} tagAliases={data.tagAliases} />
    <div className="sm-grid">
      <div>
        <div className="sm-line"><h2>{l("首页编排", "Homepage")}</h2>
          <button className="text-btn" onClick={() => go("placements")}>{l("调整展示", "Edit placement")}<Icon name="right" size={15} /></button></div>
        <div className="sm-hero"><small><Icon name="star" size={15} />{l("首屏文章", "Lead story")}</small>
          <h2>{posts.get(p.hero)?.title ?? (p.hero || l("按站点规则自动选取", "Automatic selection"))}</h2>
          <small>{l("置顶", "Pinned")} {p.pinned.length} · {l("推荐", "Featured")} {p.featured.length} · {l("最新", "Latest")} {p.latestLimit}</small>
        </div>
        {p.featured.slice(0, 4).map((slug, i) => <div className="sm-row" key={slug}>
          <span>{String(i + 1).padStart(2, "0")}</span><div>{posts.get(slug)?.title || slug}</div></div>)}
      </div>
      <div>
        <h2>{l("站点维护", "Site maintenance")}</h2>
        {links.map(([section, icon, description]) => <button className="sm-link" key={section} onClick={() => go(section)}>
          <Icon name={icon} /><span><b>{sectionTitle(section)}</b><small>{description}</small></span><Icon name="right" size={16} /></button>)}
        <button className={"sm-check" + (n ? " check-needed" : "")} onClick={() => go("health")}>
          <Icon name={n ? "search" : "check"} size={18} /><span>{n ? n + l(" 项本机检查提示", " local findings") :
            l("未发现配置问题", "No configuration issues")}<small>{l("本机站点地图", "Local sitemap")} · {health.output.sitemap} URLs</small></span>
          <Icon name="right" size={16} /></button>
      </div>
    </div>
    <Stats {...props} />
    <small>{data.excluded}{l(" 篇未纳入公开选文范围。所有设置需保存、构建并发布后才会在线上生效。", " excluded. Save, rebuild and publish to update the live site.")}</small>
  </>;
}

export function Diagnostics(props: SummaryProps & { open?(path: string): void; check(): void; pending: boolean;
  online?: LiveCheck; checking: boolean; checkLive(): void }) {
  const { health, data, busy } = props;
  const { output, errors, warnings } = health;
  return <div className="sm-health">
    {data.canReadLive && <LiveReport report={props.online} origin={data.origin} busy={busy}
      run={props.checkLive} checking={props.checking} />}
    <div className="sm-line">
      <h2>{props.pending ? l("草稿有变更，等待检查", "Check the changed draft") :
        !errors.length && !warnings.length ? l("未发现配置问题", "No configuration issues") :
          l("本机 · ", "Local · ") + errors.length + l(" 项错误，", " errors, ") + warnings.length + l(" 项提示", " warnings")}</h2>
      <button className="btn" onClick={props.check} disabled={busy}><Icon name="checks" />{l("重新检查", "Run checks")}</button>
    </div>
    <p>{l("检查公开文章、封面、栏目引用、站内链接和最近一次本机构建。外部链接只检查格式。", "Checks public posts, covers, references, internal links and the last local build. Only the format of external URLs is checked.")}</p>
    <Report health={health} go={props.go} open={props.open} />
    <div className="sm-line"><h3>{l("上次本机构建", "Last local build")}</h3><small>{output.built ? readableTime(output.built) : "—"}</small></div>
    <dl>{[
      [l("地图地址", "Sitemap URLs"), output.sitemap],
      [l("地图中的公开文章", "Public articles in sitemap"), output.indexed + " / " + data.posts.length],
      [l("站内搜索", "Site search"), output.search + " / " + data.posts.length],
      ["RSS", output.rss ? l("已生成", "Present") : l("未生成", "Absent")],
      ["llms.txt", output.llms ? l("已生成", "Present") : l("未生成", "Absent")],
    ].map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
    <Stats {...props} />
  </div>;
}
