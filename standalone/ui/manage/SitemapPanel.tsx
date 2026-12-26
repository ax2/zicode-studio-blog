import { useRef, useState } from "react";
import { l, readableTime } from "../api";
import { Icon } from "../Icon";
import { mapPaths, verifiedRoutes, type Target } from "./map-targets";
import type { PanelProps, SeoRule } from "./types";

type Mode = "draft" | "build" | "live" | "diff";
type Entry = { key: string; href: string; title: string; kind: string; side?: string };

export function MapRefresh({ panel }: { panel: PanelProps }) {
  const { liveMap, checkMap, checkingMap } = panel;
  if (!checkMap) return null;
  return <div className="cs-bar">
    <button type="button" className="text-btn" disabled={checkingMap} onClick={checkMap}>
      <Icon name="search" size={16} />{checkingMap ? l("正在核对…", "Checking…") : l("核对线上地图", "Check live sitemap")}
    </button>
    {!checkingMap && liveMap && (verifiedRoutes(liveMap)?.length
      ? <small>{l("线上", "Live")} {liveMap.sitemap} · {readableTime(liveMap.checked)}</small>
      : <small role="status" className="cs-error">{liveMap.mixed
        ? l("检测到多个线上版本，请稍后重试。", "Multiple versions detected. Retry later.")
        : l("未取得有效的线上地图，请稍后重试。", "Live sitemap unavailable. Retry later.")}</small>)}
  </div>;
}

export function SitemapPanel({ panel, draft, lookup, overrides, edit }: {
  panel: PanelProps; draft: [string, Target][]; lookup: Map<string, Target>;
  overrides: Map<string, SeoRule>; edit: (href: string) => void;
}) {
  const [selected, select] = useState<Mode>("draft");
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(12);
  const [side, setSide] = useState("");
  const list = useRef<HTMLDivElement>(null);
  function firstPage() {
    setLimit(12);
    if (list.current) list.current.scrollTop = 0;
  }
  const built = mapPaths(panel.builtRoutes);
  const live = mapPaths(verifiedRoutes(panel.liveMap));
  const partial = (panel.builtCount ?? panel.builtRoutes?.length ?? 0) !== built.size ||
    (live.size > 0 && (panel.liveMap?.sitemap ?? live.size) !== live.size);
  const sources = {
    draft: { name: l("草稿", "Draft"), heading: l("站点地图预览", "Sitemap preview"), enabled: true },
    build: { name: l("上次构建", "View last build"), heading: l("上次构建的站点地图", "Last sitemap build"), enabled: !!built.size },
    live: { name: l("线上", "Live"), heading: l("线上站点地图", "Live sitemap"), enabled: !!live.size },
    diff: { name: l("差异", "Differences"), heading: l("站点地图差异", "Sitemap differences"), enabled: !!built.size && !!live.size && !partial },
  };
  const mode = sources[selected].enabled ? selected : "draft";
  const liveOnly = l("仅线上", "Live only");
  const buildOnly = l("仅本机构建", "Build only");
  const rows: Entry[] = [];
  function include(paths: Map<string, string>, other?: Map<string, string>, side?: string) {
    for (const [key, href] of paths) {
      if (other?.has(key)) continue;
      const target = lookup.get(key);
      rows.push({ key, href, side, title: target?.title ?? key, kind: target?.kind ?? "" });
    }
  }
  if (mode === "draft") {
    for (const [key, item] of draft) rows.push({ key, href: item.href, kind: item.kind, title: overrides.get(key)?.title || item.title });
  } else if (mode === "diff") {
    include(live, built, liveOnly);
    include(built, live, buildOnly);
  } else include(mode === "build" ? built : live);
  const query = filter.trim().toLowerCase();
  const narrowed = mode === "diff" && side !== "";
  const matches = rows.filter(item => (!narrowed || side === item.side) &&
    [item.title, item.kind, item.key, item.href, item.side].join(" ").toLowerCase().includes(query));
  const intro = {
    draft: l("按草稿规则预览已知地址。分类、标签等目录沿用线上或上次构建的路径，实际收录以发布结果为准。",
      "Preview of known URLs after draft rules. Directory paths come from the live or last built sitemap. Check after publishing."),
    build: l("来自上次本机构建的 sitemap-0.xml，未包含后续修改。", "URLs in the last local sitemap-0.xml, before subsequent edits."),
    live: l("来自最近一次线上核对，修改草稿不会改变线上清单。", "URLs at the last live check. Edits affect the draft only."),
    diff: l("按路径比较线上与上次本机构建。保留大小写，忽略尾部斜杠。", "Compares live and last built paths, respecting case and ignoring trailing slashes."),
  };
  return <section className="cs-stack cs-divider">
    <div className="cs-bar">
      <h3>{sources[mode].heading}</h3>
      <small aria-live="polite">{query || narrowed ? matches.length + " / " : ""}{rows.length}
        {mode === "draft" && !query && " / " + lookup.size}</small>
      <div className="cs-last"><MapRefresh panel={panel} /></div>
    </div>
    <div className="cs-bar">
      <div className="cs-segment cs-sources" role="group" aria-label={l("地图来源", "Sitemap source")}>
        {(Object.keys(sources) as Mode[]).map(key => <button type="button" key={key} aria-pressed={key === mode}
          disabled={!sources[key].enabled} onClick={() => { select(key); setSide(""); firstPage(); }}>{sources[key].name}</button>)}
      </div>
      <label className="cs-search"><Icon name="search" size={16} />
        <input type="search" value={filter} aria-label={l("筛选站点地图", "Filter sitemap")} placeholder={l("搜索标题、类型或路径", "Search title, type or path")}
          onChange={event => { setFilter(event.target.value); firstPage(); }} />
      </label>
    </div>
    <div className="cs-bar">
      {mode === "diff" && rows.length > 0 && <div className="cs-segment cs-sources" role="group" aria-label={l("差异范围", "Difference scope")}>
        {["", liveOnly, buildOnly].map(option => <button key={option} type="button" aria-pressed={side === option}
          onClick={() => { setSide(option); firstPage(); }}>
          {option ? option + " " + rows.filter(item => item.side === option).length : l("全部", "All")}
        </button>)}
      </div>}
      <small>{intro[mode]}</small>
    </div>
    {partial && <small role="status">{l("清单不完整，已暂停差异比较。每份清单最多显示 5,000 条有效路径。",
      "Incomplete sitemap. Comparison paused. Each list shows up to 5,000 valid paths.")}</small>}
    <div ref={list} className="cs-map cs-scroll" role="group" aria-label={l("可索引地址", "Indexable URLs")}>
      {matches.slice(0, limit).map(({ key, href, title, kind, side }) => {
        const action = overrides.has(key) ? l("编辑规则", "Edit rule") : l("设置 SEO", "Set SEO");
        return <div key={key}>
          <div className="cs-map-line">
            <span>{title}</span>{side && <b>{side}</b>}{kind && kind !== title && <small>{kind}</small>}
            <code>{panel.origin.replace(/\/+$/, "") + href}</code>
          </div>
          {lookup.has(key) ? <button type="button" className="text-btn" aria-label={action + " · " + href}
            onClick={() => edit(href)}>{action}</button>
            : <small className="cs-unmatched">{l("只读 · 本地未匹配", "Read-only · No local match")}</small>}
        </div>;
      })}
      {!matches.length && <small>{mode === "diff" && !rows.length ? l("两份地图的路径一致。", "Both sitemaps have the same paths.")
        : l("没有匹配的可索引地址", "No indexable matches")}</small>}
      {matches.length > limit && <button type="button" className="text-btn" onClick={() => setLimit(limit + 30)}>
        {l("显示更多", "Show more")} · {matches.length - limit}
      </button>}
    </div>
  </section>;
}
