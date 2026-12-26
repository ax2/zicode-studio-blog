import { l, readableTime } from "../api";
import { Icon } from "../Icon";
import type { LiveCheck } from "./types";

function Differences({ title, info }: { title: string; info?: LiveCheck["localOnly"] }) {
  if (!info?.count) return null;
  return <details className="sm-mismatch">
    <summary>{title} · {info.count}</summary>
    {info.slugs.map(slug => <code key={slug}>/blog/{slug}/</code>)}
    {info.count > info.slugs.length && <small>{l("仅列出前 100 个地址", "First 100 URLs shown")}</small>}
  </details>;
}

function Rows({ report }: { report: LiveCheck }) {
  const status = {
    ok: l("已读取", "Read"), absent: l("文件不存在", "Not found"),
    invalid: l("内容不符合约定", "Unexpected format"), unavailable: l("读取失败", "Unavailable"),
  };
  const scope = report.articles;
  const rows: [keyof LiveCheck["states"], string, string?][] = [
    ["search", l("线上搜索文章", "Online search catalog"), scope?.toLocaleString()],
    ["index", l("地图索引", "Sitemap index")],
    ["robots", "robots.txt", l("已声明地图", "Sitemap declared")],
    ["sitemap", l("地图收录", "Sitemap coverage") + (report.sitemap === undefined ? "" : " · " + report.sitemap + " URLs")],
    ["rss", "RSS"], ["guide", "llms.txt"], ["views", l("线上阅读统计", "Online view counts")],
  ];
  return <dl>{rows.map(([id, label, info]) => {
    const state = report.states[id];
    const measured = id === "search" || id === "index" || id === "robots" ? undefined : report.coverage[id];
    const value = measured ? measured.measured + " / " + scope : info;
    const absent = scope !== undefined && measured && scope - measured.measured;
    return <div key={id}>
      <dt>{label}</dt><dd data-issue={state !== "ok" || !!absent}>{state === "ok" && value ? value : status[state]}</dd>
      {measured && !!absent && <Differences title={l("未覆盖的地址", "URLs without a match")}
        info={{ count: absent, slugs: measured.missing }} />}
    </div>;
  })}</dl>;
}

type Props = { origin: string; report?: LiveCheck; busy: boolean; checking: boolean; run(): void };
export function LiveReport({ origin, report, busy, checking, run }: Props) {
  return <section className="sm-live" aria-busy={checking}>
    <div className="sm-line"><h2>{l("线上站点", "Live site")}</h2>
      <button className="btn" onClick={run} disabled={busy}><Icon name="sync" size={15} />
        {checking ? l("正在核对…", "Checking…") : l("核对线上站点", "Check live site")}</button></div>
    <small>{origin}{report && " · " + readableTime(report.checked)}</small>
    {!report && <p>{l("只读取线上公开索引和阅读统计，比较本机与线上文章目录。", "Compare catalogs using public indexes and view counts.")}</p>}
    {report && <>
      {report.mixed && <p role="alert">{l("读到多个发布版本，请在切换完成后重新核对。", "Multiple versions detected. Recheck after deployment.")}</p>}
      <Rows report={report} />
      <small>{report.articles === undefined ?
        l("未读到线上搜索索引，无法计算覆盖率。", "The online search catalog is unavailable. Coverage cannot be calculated.") :
        l("以线上搜索文章为基准。排除索引或另设规范网址的页面可能不在地图和机器索引中。",
          "Coverage uses the live search catalog. Canonical and indexing rules can exclude URLs.")}</small>
      {report.states.views !== "ok" && <p>{l("未更新阅读数，保留上次数据。", "Reading counts were not updated. Previous values are retained.")}</p>}
      <Differences title={l("仅见于本机公开目录", "Only in the local catalog")} info={report.localOnly} />
      <Differences title={l("仅见于线上搜索", "Only in online search")} info={report.onlineOnly} />
    </>}
  </section>;
}
