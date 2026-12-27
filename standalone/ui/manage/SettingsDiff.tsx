import { l } from "../api";
import { sectionTitle } from "./ManagementHealth";
import type { SiteConfig, SiteSection } from "./types";

function labels() {
  return {
    hero: l("首屏大图", "Lead story"), featured: l("重点推荐", "Featured"), pinned: l("首页置顶", "Pinned"),
    latestLimit: l("最新文章数量", "Recent articles"), popularLimit: l("热门文章数量", "Popular articles"),
    popularTagLimit: l("热门标签数量", "Popular tags"), popularCategoryLimit: l("热门分类数量", "Popular categories"),
    archive: l("归档置顶", "Archive pins"), related: l("相关文章", "Related posts"), popular: l("手选热门", "Manual ranking"),
    promotion: l("推荐卡", "Promotion"), excludePopular: l("排除热门", "Exclude from popularity"),
    popularHidden: l("热门排除", "Ranking exclusions"), hidden: l("隐藏", "Hide"), posts: l("文章", "Posts"),
    home: l("首页展示", "Homepage"), menu: l("导航展示", "Navigation"), sources: l("合并来源", "Sources"),
    title: l("标题", "Title"), label: l("文案", "Label"), slug: l("路径", "Slug"), name: l("名称", "Name"),
    description: l("简介", "Description"), href: l("链接", "Link"), body: l("正文", "Body"), path: l("网址", "Path"),
    header: l("页头", "Header"), footer: l("页脚", "Footer"), noindex: l("禁止索引", "No index"),
    siteTitle: l("站点标题", "Site title"), summary: l("站点摘要", "Summary"), author: l("作者", "Author"),
    llms: l("生成 llms.txt", "Build llms.txt"), rules: l("规则", "Rules"), canonical: l("规范链接", "Canonical"),
  } as Record<string, string>;
}

function changes(before: unknown, after: unknown) {
  const keys = labels();
  const rows: string[] = [];
  function show(value: unknown) {
    if (value === undefined) return "—";
    if (typeof value === "boolean") return value ? l("是", "Yes") : l("否", "No");
    return JSON.stringify(value, null, 2);
  }
  function visit(a: unknown, b: unknown, path: string[]) {
    if (Object.is(a, b) || rows.length >= 160) return;
    if (a && b && typeof a === "object" && typeof b === "object") {
      for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const label = /^\d+$/.test(name) ? "#" + (Number(name) + 1) : keys[name] || name;
        visit((a as Record<string, unknown>)[name], (b as Record<string, unknown>)[name], [...path, label]);
      }
    } else rows.push(path.join(" › ") + "\n− " + show(a) + "\n+ " + show(b));
  }
  visit(before, after, []);
  return rows;
}

type DiffProps = { before: SiteConfig; after: SiteConfig; sections: SiteSection[] };

export function SettingsDiff({ before, after, sections }: DiffProps) {
  return <>{sections.map(section => {
    const key = section as keyof SiteConfig;
    const rows = changes(before[key], after[key]);
    return <details className="sm-change" key={section} open={sections.length === 1}>
      <summary>{sectionTitle(section)} · {rows.length}{rows.length >= 160 ? "+" : ""} {l("处修改", "changes")}</summary>
      <pre>{rows.join("\n\n")}</pre>
      {rows.length >= 160 && <details>
        <summary>{l("查看完整分区前后对比", "Full section before and after")}</summary>
        <pre>{JSON.stringify(before[key], null, 2)}</pre>
        <pre>{JSON.stringify(after[key], null, 2)}</pre>
      </details>}
    </details>;
  })}</>;
}
