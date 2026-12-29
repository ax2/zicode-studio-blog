import { useState } from "react";
import { Icon } from "../Icon";
import { l } from "../api";
import { EditorialPosts } from "./EditorialPosts";
import { EditorialPromotion } from "./EditorialPromotion";
import { EditorialTerms, TermLimit } from "./EditorialTerms";
import { EditorialTopics } from "./EditorialTopics";
import { WeeklyPreview, type WeeklyInput } from "./WeeklyPreview";
import type { PanelProps, Placement } from "./types";
import "./editorial.css";

type Area = "hero" | "featured" | "pinned" | "hidden" | "archive" | "related" | "popular" | "popularHidden";
const archiveLimit = 18;
const homepage: Area[] = ["hero", "featured", "pinned"];

function conflicts(area: Area): Area[] {
  if (area === "hidden") return homepage;
  if (homepage.includes(area)) return ["hidden"];
  if (area === "popularHidden") return ["popular"];
  if (area === "popular") return ["popularHidden"];
  return [];
}

function selected(placement: Placement, area: Area) {
  return area === "hero" ? (placement.hero ? [placement.hero] : []) : placement[area] ?? [];
}

function edit(placement: Placement, area: Area, slugs: string[]) {
  const next = { ...placement, [area]: area === "hero" ? slugs[0] || "" : slugs };
  for (const key of conflicts(area)) {
    if (key === "hero") {
      if (slugs.includes(next.hero)) next.hero = "";
    } else next[key] = selected(next, key).filter(slug => !slugs.includes(slug));
  }
  return next;
}

type EditorialProps = PanelProps & WeeklyInput & { initialArea?: "featured" | "pinned"; initialSlug?: string };

function Placements({ value, posts, update, weekly, loadWeekly, loadingWeekly, initialArea, initialSlug }: EditorialProps) {
  const [area, choose] = useState<Area | "promotion">(initialArea ?? "hero");
  const placement = value.placements;
  const names: Record<Area, string> = {
    hero: l("首页大卡", "Hero"), featured: l("更多推荐", "Featured"), pinned: l("首页列表置顶", "Pinned on homepage"),
    hidden: l("首页排除", "Homepage exclusions"), archive: l("归档置顶", "Archive pins"),
    related: l("文章页推荐", "Related articles"),
    popular: l("热门优先", "Popular articles"), popularHidden: l("热门排除", "Popular exclusions"),
  };
  const notes: Record<Area, string> = {
    hero: l("选择一篇文章作为首页主推，重新选择会替换当前文章。", "Pick a single lead article. Selecting another replaces it."),
    featured: l("按顺序推荐文章，首页会跳过已在大卡中展示的文章。", "Set the display order. The homepage skips articles already in the hero."),
    pinned: l("按指定顺序排在最新文章之前。", "Place these articles ahead of the latest posts in this order."),
    hidden: l("从首页大卡、推荐和最新列表移除。文章本身仍可访问。", "Remove from the hero, featured picks and latest list. Article URLs remain accessible."),
    archive: l("在文章归档顶部按顺序展示，最多 18 篇。可选所有公开文章，首页置顶和排除设置不影响归档。",
      "Pin up to 18 public articles at the top of the archive. Homepage pins and exclusions do not affect this list."),
    related: l("在文章详情中优先推荐，跳过正在阅读的文章。", "Prioritize these suggestions on article pages, skipping the current article."),
    popular: l("手选文章优先，剩余位置按线上周榜补齐。", "Manual picks come first. The weekly list fills remaining spots."),
    popularHidden: l("从热门榜移除文章，不影响阅读数。首页排除不影响热门榜。", "Exclude posts from this list without changing views. Homepage exclusions do not apply."),
  };
  const slugs = area === "promotion" ? [] : selected(placement, area);
  const archiveFull = area === "archive" && slugs.length >= archiveLimit;
  const limit = (key: "popularLimit" | "latestLimit", name: string, max: number) => <label>{name}
    <select value={placement[key]} onChange={e => update({ placements: { ...placement, [key]: Number(e.target.value) } })}>
      {Array.from({ length: max }, (_, i) => <option key={i + 1}>{i + 1}</option>)}
    </select>
  </label>;
  return <div className="ed-layout">
    <div className="ed-directory">
      <h3>{l("展示区域", "Display areas")}</h3>
      <div className="ed-items ed-areas">
        {(Object.keys(names) as Area[]).map(key =>
          <button type="button" key={key} aria-pressed={area === key} className="ed-item" onClick={() => choose(key)}>
            <span>{names[key]}</span><span className="ed-count">{selected(placement, key).length}</span>
          </button>)}
        <button type="button" aria-pressed={area === "promotion"} className="ed-item" onClick={() => choose("promotion")}>
          <span>{l("推荐卡片", "Promotion")}</span>
          <small>{!placement.promotion ? l("默认", "Default") : placement.promotion.hidden ? l("隐藏", "Hidden") : l("自定义", "Custom")}</small>
        </button>
      </div>
      <div className="ed-limits">
        {limit("latestLimit", l("最新文章数", "Latest count"), 50)}
        {limit("popularLimit", l("热门文章数", "Popular count"), 20)}
        <TermLimit kind="categories" placement={placement} update={update} />
        <TermLimit kind="tags" placement={placement} update={update} />
      </div>
    </div>
    {area === "promotion" ? <EditorialPromotion placement={placement} update={update} /> : <div className="ed-detail">
      <div className="ed-lede">
        <h3><Icon name="panel" size={17} />{names[area]}</h3>
        <p>{notes[area]}</p>
        {archiveFull && <p className="ed-warning" role="status">
          {l("归档置顶已达上限，当前仅显示已选文章。移除一篇后可以继续选择。",
            "Archive limit reached. Only pinned articles are shown. Remove a pin to add another.")}
        </p>}
        {area === "popular" && slugs.length > placement.popularLimit && <p className="ed-warning">
          {l("当前仅展示前 ", "Only the first ") + placement.popularLimit + l(" 篇，可调高热门文章数。", " are shown. Increase the popular count to show more.")}
        </p>}
      </div>
      {(area === "popular" || area === "popularHidden") &&
        <WeeklyPreview placement={placement} posts={posts} weekly={weekly} loadWeekly={loadWeekly} loadingWeekly={loadingWeekly} />}
      <EditorialPosts key={area} posts={archiveFull ? posts.filter(post => slugs.includes(post.slug)) : posts}
        selected={slugs} single={area === "hero"} initialQuery={area === initialArea ? initialSlug : undefined}
        empty={area === "hidden" || area === "popularHidden" ? l("没有排除文章", "No excluded articles") :
          l("暂无手动选择，沿用站点默认规则", "No manual selection. Site defaults apply.")}
        hint={slug => {
          const areas = conflicts(area).filter(key => selected(placement, key).includes(slug));
          return areas.length ? l("将移出", "Will remove from ") + areas.map(key => names[key]).join(" / ") : "";
        }}
        onChange={next => {
          if (area !== "archive" || next.length <= Math.max(slugs.length, archiveLimit)) {
            update({ placements: edit(placement, area, next) });
          }
        }} />
    </div>}
  </div>;
}

export function Editorial(props: EditorialProps) {
  const { section, disabled } = props;
  return <fieldset className="ed-root" disabled={disabled} key={section}>
    {section === "placements" && <Placements {...props} />}
    {section === "topics" && <EditorialTopics {...props} />}
    {(section === "categories" || section === "tags") && <EditorialTerms {...props} kind={section} />}
  </fieldset>;
}
