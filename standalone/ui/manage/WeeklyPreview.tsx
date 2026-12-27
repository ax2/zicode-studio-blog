import { Icon } from "../Icon";
import { l } from "../api";
import type { Placement, Post, Statistics } from "./types";
import "./weekly-preview.css";

export type Weekly = {
  state: "ready" | "waiting" | "unavailable";
  generated?: string;
  hours?: number;
  skipped?: number;
  stale?: boolean;
  totals?: Statistics;
  items: { slug: string; views: number }[];
};
export type WeeklyInput = {
  weekly?: Weekly;
  loadWeekly?: () => void;
  loadingWeekly?: boolean;
};
type Props = WeeklyInput & { placement: Placement; posts: Post[] };

function count(value?: number) {
  return value != null && Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : "—";
}

// Preserve both the editor's order and the order published by the weekly feed.
// The feed is a limited snapshot, so never infer weekly growth from total views.
function combine(placement: Placement, posts: Post[], weekly?: Weekly) {
  const bySlug = new Map(posts.map(post => [post.slug, post]));
  const excluded = new Set(placement.popularHidden);
  const deltas = new Map<string, number>();
  const ranked = new Map<string, { post: Post; manual: boolean }>();
  const skipped = { excluded: 0, unknown: 0, duplicate: 0 };
  function add(slug: string, manual: boolean) {
    const post = bySlug.get(slug);
    if (!post) skipped.unknown++;
    else if (excluded.has(slug)) skipped.excluded++;
    else if (ranked.has(slug)) skipped.duplicate++;
    else ranked.set(slug, { post, manual });
  }
  for (const slug of placement.popular) add(slug, true);
  if (weekly?.state === "ready") {
    for (const item of weekly.items) {
      if (!deltas.has(item.slug)) deltas.set(item.slug, item.views);
      add(item.slug, false);
    }
  }
  const rows = [...ranked.values()].slice(0, placement.popularLimit);
  const reasons = [
    weekly?.skipped && l("无效、重复或不在本机 ", "invalid, duplicate or not available locally ") + weekly.skipped,
    skipped.excluded && l("热门排除 ", "excluded ") + skipped.excluded,
    skipped.unknown && l("本地无匹配 ", "unmatched ") + skipped.unknown,
    skipped.duplicate && l("重复 ", "duplicates ") + skipped.duplicate,
  ].filter(Boolean).join(" · ");
  return { rows, deltas, reasons };
}

function snapshot(weekly: Weekly) {
  const date = weekly.generated ? new Date(weekly.generated) : undefined;
  const time = date && Number.isFinite(date.getTime()) ?
    date.toLocaleString(document.documentElement.lang || undefined, { dateStyle: "short", timeStyle: "short" }) : "";
  const hours = weekly.hours && weekly.hours > 0 ? weekly.hours + l(" 小时", " h") : "";
  return [time && l("生成于 ", "Generated ") + time, hours].filter(Boolean).join(" · ");
}

export function WeeklyPreview({ placement, posts, weekly, loadWeekly, loadingWeekly }: Props) {
  const current = loadWeekly ? weekly : undefined;
  const { rows, deltas, reasons } = combine(placement, posts, current);
  const heading = l("热门榜预览", "Popular list preview");
  const missing = placement.popularLimit - rows.length;
  const status = !loadWeekly ? l("未授权读取线上周榜，可继续手选。", "Online access is unavailable. You can still edit picks.") :
    loadingWeekly ? l("正在读取周榜…", "Reading weekly list…") :
    !current ? l("尚未读取线上周榜。", "Weekly list not loaded.") :
    current.state === "waiting" ? l("尚无周榜统计基线，可继续手选。", "Waiting for a weekly baseline. Picks remain editable.") :
    current.state === "unavailable" ? l("周榜读取失败，可重试或继续手选。", "Weekly list unavailable. Retry or keep editing.") :
    missing ? l("当前周榜没有更多可补的文章。", "No more eligible weekly articles.") : "";
  return <section className="weekly-preview" aria-label={heading}>
    <div className="ed-line">
      <h3>{heading}<span className="ed-count">{rows.length} / {placement.popularLimit}</span></h3>
      {loadWeekly && <button type="button" className="btn" disabled={loadingWeekly} onClick={() => loadWeekly()}>
        <Icon name="sync" size={15} />
        {loadingWeekly ? l("读取中…", "Loading…") : current ? l("刷新周榜", "Refresh weekly list") : l("读取线上周榜", "Load weekly list")}
      </button>}
    </div>
    {rows.length > 0 && <div className="weekly-rows">
      <table aria-label={l("预计展示顺序", "Projected order")}>
        <thead><tr>
          <th scope="col">{l("文章", "Article")}</th>
          <th scope="col">{l("来源", "Source")}</th>
          <th scope="col">{l("累计阅读", "Total views")}</th>
          <th scope="col">{l("周增量", "Weekly gain")}</th>
        </tr></thead>
        <tbody>{rows.map(({ post, manual }, index) => <tr key={post.slug}>
          <th scope="row">
            <span className="weekly-title"><span className="ed-count">{index + 1}</span>
              <span className="ed-cut" title={post.title || post.slug}>{post.title || post.slug}</span>
            </span>
          </th>
          <td className={manual ? "weekly-pick" : ""}>{manual ? l("手选", "Manual") : l("周榜", "Weekly")}</td>
          <td data-label={l("累计阅读", "Total views")}>{count(post.views)}</td>
          <td data-label={l("周增量", "Weekly gain")}>{count(deltas.get(post.slug))}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    <div className="weekly-copy" role="status">
      {(missing > 0 || status) && <p>{missing > 0 && <strong>
        {l("空位 ", "Open spots ") + missing} · </strong>}{status}</p>}
      {reasons && <small>{l("已跳过", "Skipped")} · {reasons}</small>}
      {current?.state === "ready" && <small>{snapshot(current)}</small>}
      {current?.stale && <small>{l("周榜已超过 36 小时未更新，请检查统计任务。", "The weekly data is over 36 hours old. Check the statistics job.")}</small>}
      {current && !current.totals && <small>{l("本次未取到累计阅读数，沿用原有读数。", "Lifetime views could not be refreshed. The earlier counts are shown.")}</small>}
    </div>
    {current?.state === "ready" && <small>
      {l("仅按线上已发布的有限候选预览。调整后，下一轮统计可能改变排名。",
        "Only currently published candidates are available. The next update may change rankings after your edits.")}
    </small>}
  </section>;
}
