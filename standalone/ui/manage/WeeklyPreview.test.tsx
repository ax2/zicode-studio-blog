import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Editorial } from "./Editorial";
import type { WeeklyInput } from "./WeeklyPreview";
import type { Placement, Post, SiteConfig } from "./types";

const posts: Post[] = ["alpha", "beta", "gamma", "delta", "echo", "foxtrot"].map((slug, i) => ({
  slug, title: "Article " + slug, date: "2026-12-1" + i, path: "unused", description: "",
  categories: [], column: "", tags: [], views: i === 0 ? 0 : i === 1 ? undefined : i * 100,
}));
const weekly: NonNullable<WeeklyInput["weekly"]> = {
  state: "ready", generated: "2026-12-26T02:00:00Z", hours: 166,
  items: [
    { slug: "unknown", views: 130 }, { slug: "gamma", views: 100 },
    { slug: "beta", views: 13 }, { slug: "delta", views: 8 },
    { slug: "beta", views: 7 }, { slug: "echo", views: 0 },
  ],
};

function fixture(overrides: Partial<Placement> = {}, input: WeeklyInput = {}) {
  const initial: SiteConfig = {
    version: 1, topics: [], tags: [], categories: [], pages: [], menu: { header: [], footer: [] },
    seo: { siteTitle: "", description: "", author: "", summary: "", llms: false, rules: [] },
    placements: {
      hero: "", featured: [], pinned: [], hidden: [], related: [], popular: [],
      popularHidden: [], popularLimit: 5, latestLimit: 10, ...overrides,
    },
  };
  const changed = vi.fn();
  function Host(props: WeeklyInput) {
    const [value, setValue] = useState(initial);
    return <Editorial {...props} value={value} update={patch => {
      setValue({ ...value, ...patch });
      changed(patch.placements);
    }} posts={posts} section="placements" origin="https://example.org" builtins={[]} disabled={false} />;
  }
  const view = render(<Host {...input} />);
  return { changed, refresh: (next: WeeklyInput) => view.rerender(<Host {...next} />) };
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const preview = () => within(screen.getByRole("region", { name: "Popular list preview" }));
function rows() {
  return within(preview().getByRole("table")).getAllByRole("row").slice(1).map(row => [
    within(row).getByRole("rowheader").textContent, ...within(row).getAllByRole("cell").map(cell => cell.textContent),
  ]);
}
let originalLang: string;
beforeEach(() => { originalLang = document.documentElement.lang; document.documentElement.lang = "en"; });
afterEach(() => { cleanup(); document.documentElement.lang = originalLang; });

it("reads and refreshes only on request, keeping the editor available during loading", () => {
  const loadWeekly = vi.fn();
  const ui = fixture({}, { loadWeekly });
  expect(screen.queryByRole("region", { name: "Popular list preview" })).toBeNull();
  click(/^Popular articles /);
  expect(loadWeekly).not.toHaveBeenCalled();
  expect(preview().getByText(/Weekly list not loaded/)).toBeDefined();
  click("Load weekly list");
  expect(loadWeekly).toHaveBeenCalledTimes(1);
  ui.refresh({ loadWeekly, loadingWeekly: true });
  expect(preview().getByRole("button", { name: "Loading…" }).matches(":disabled")).toBe(true);
  click("Select · Article alpha");
  expect(ui.changed).toHaveBeenCalledWith(expect.objectContaining({ popular: ["alpha"] }));
  ui.refresh({ loadWeekly, weekly });
  click(/^Popular exclusions /);
  expect(loadWeekly).toHaveBeenCalledTimes(1);
  expect(preview().getByText(/166 h/)).toBeDefined();
  click("Refresh weekly list");
  expect(loadWeekly).toHaveBeenCalledTimes(2);
  expect(ui.changed).toHaveBeenCalledTimes(1);
});

it("merges hand picks and published order, excluding unknown, duplicate and hidden candidates with real zeroes", () => {
  const ui = fixture({
    popular: ["alpha", "delta"], hidden: ["beta"], popularHidden: ["gamma"], popularLimit: 6,
  }, { loadWeekly: vi.fn(), weekly });
  click(/^Popular articles /);
  expect(rows()).toEqual([
    ["1Article alpha", "Manual", "0", "—"],
    ["2Article delta", "Manual", "300", "8"],
    ["3Article beta", "Weekly", "—", "13"],
    ["4Article echo", "Weekly", "400", "0"],
  ]);
  expect(preview().getByText(/Open spots 2/)).toBeDefined();
  expect(preview().getByText(/No more eligible weekly articles/)).toBeDefined();
  expect(preview().getByText(/excluded 1 · unmatched 1 · duplicates 2/)).toBeDefined();
  expect(preview().getByText(/currently published candidates/)).toBeDefined();
  expect(preview().queryByText(/unknown|gamma|foxtrot/)).toBeNull();
  expect(ui.changed).not.toHaveBeenCalled();
});

it("recomputes the draft limit, exclusions and manual order without loading a new snapshot", () => {
  const loadWeekly = vi.fn();
  fixture({ popular: ["foxtrot", "alpha"], popularLimit: 2 }, { weekly, loadWeekly });
  click(/^Popular articles /);
  expect(rows().map(r => r[0])).toEqual(["1Article foxtrot", "2Article alpha"]);
  click("Move up · Article alpha");
  fireEvent.change(screen.getByLabelText("Popular count"), { target: { value: "3" } });
  expect(rows().map(r => r[0])).toEqual(["1Article alpha", "2Article foxtrot", "3Article gamma"]);
  click(/^Popular exclusions /);
  click("Select · Article gamma");
  expect(rows().map(r => r[0])).toEqual(["1Article alpha", "2Article foxtrot", "3Article beta"]);
  click("Select · Article foxtrot");
  expect(rows().map(r => r[0])).toEqual(["1Article alpha", "2Article beta", "3Article delta"]);
  expect(loadWeekly).not.toHaveBeenCalled();
});

it("keeps manual editing available for denied, waiting and unavailable states without reusing stale rows", () => {
  const ui = fixture({}, { weekly });
  click(/^Popular articles /);
  expect(preview().queryByRole("button")).toBeNull();
  expect(preview().getByText(/Online access is unavailable/)).toBeDefined();
  expect(preview().queryByRole("table")).toBeNull();
  click("Select · Article alpha");
  for (const state of ["waiting", "unavailable"] as const) {
    ui.refresh({ weekly: { ...weekly, state }, loadWeekly: vi.fn() });
    expect(preview().getByText(state === "waiting" ? /weekly baseline/ : /Weekly list unavailable/)).toBeDefined();
    expect(rows()).toEqual([["1Article alpha", "Manual", "0", "—"]]);
    click("Select · Article beta");
    expect(rows()[1]).toEqual(["2Article beta", "Manual", "—", "—"]);
    click("Remove · Article beta");
  }
});

it("shows a localized empty weekly snapshot and never fills gaps by ranking lifetime totals", () => {
  document.documentElement.lang = "zh-CN";
  fixture({ popularLimit: 1 }, { weekly: { state: "ready", items: [] }, loadWeekly: vi.fn() });
  click(/^热门排除 /);
  const panel = within(screen.getByRole("region", { name: "热门榜预览" }));
  expect(panel.getByText(/空位 1/)).toBeDefined();
  expect(panel.getByText(/周榜没有更多/)).toBeDefined();
  expect(panel.queryByRole("table")).toBeNull();
  expect(panel.getByRole("button", { name: "刷新周榜" })).toBeDefined();
});
