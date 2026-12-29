import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BlogWorkspace, Request } from "../../../src";
import type { View } from "../Library";
import { SiteManager } from "./SiteManager";
import type { SiteConfig, SiteData } from "./types";

const initial: SiteConfig = {
  version: 1, topics: [], pages: [], tags: [], categories: [], menu: { header: [], footer: [] },
  placements: { hero: "", pinned: [], featured: [], hidden: [], related: [], popular: [], popularHidden: [], latestLimit: 8, popularLimit: 5 },
  seo: { siteTitle: "A journal", author: "", description: "Editorial notes", summary: "", llms: true, rules: [] },
};
const data: SiteData = {
  value: initial, hash: "source", origin: "https://journal.example", stats: { views: {}, updated: null },
  builtins: [], posts: [{ slug: "first", title: "First", column: "Daily", date: "", path: "first.md",
    description: "A story", categories: [], tags: [] }], excluded: 1, canReadLive: true,
  history: [{ id: "history", at: "2022-12-01T01:00:00.000Z", hash: "old" }],
  remote: { id: 12, repository: "demo/site", path: "astro-site/src/data/studio-site.json" },
  health: { errors: [], warnings: [], output: { sitemap: 2, indexed: 1, search: 1, outdated: false,
    llms: true, rss: true, built: null, routes: ["/", "/blog/first/"] } },
};

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const ready = () => screen.findByRole("heading", { name: "A journal" });
beforeEach(() => {
  document.documentElement.lang = "en";
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  document.documentElement.lang = "";
});

function mount({ conflict = false, stale = false, mixed = true, mismatch = false } = {}, placementView?: View["placementView"]) {
  const lock = vi.fn();
  const remote = { ...initial, seo: { ...initial.seo, siteTitle: "Remote copy" } };
  let proposed: SiteConfig;
  const actions: Request[] = [];
  const invoke = async (request: Request) => {
    actions.push(request);
    switch (request.action) {
      case "siteSettings": return data;
      case "siteWeekly": return { state: "ready", hours: 168, items: [{ slug: "first", views: 0 }],
        totals: { views: { first: 127 }, updated: null } };
      case "reviewSiteSettings":
        proposed = JSON.parse(request.text!);
        return { sections: ["placements"], confirmationId: "local", health: data.health };
      case "saveSiteSettings":
        if (stale) throw Error("Review expired");
        return { ...data, value: proposed, hash: "saved" };
      case "siteRevision": return remote;
      case "siteStatistics": return { views: {}, updated: null, extra: 1, otherSlugs: ["second"] };
      case "siteLiveChecks": return {
        checked: "2023-01-01T12:00:00.000Z", sitemap: 6, articles: 2, mixed,
        routes: mixed ? undefined : ["/", "/blog/", "/blog/first/", "/blog/second/", "/software/", "/blog/column/Daily/"],
        states: { search: "ok", sitemap: "ok", robots: "ok", index: "ok", views: "ok", rss: "unavailable", guide: "absent" },
        coverage: { sitemap: { measured: 1, missing: ["third"] }, views: { measured: 2, missing: [] } },
        stats: { views: { first: 0 }, updated: null }, onlineOnly: { count: 1, slugs: ["second"] },
      };
      case "reviewSettingsSync": return { ...data.remote, value: remote, head: "2".repeat(40), sections: ["seo"], conflict,
        articleCheck: { matched: mismatch ? 0 : 1, total: 1 },
        health: mismatch ? { ...data.health, errors: [{ code: "sourceMissing", target: "/blog/first/", section: "placements" }] } : data.health,
        confirmationId: conflict || mismatch ? undefined : "remote" };
      case "confirmSettingsSync": return { head: "3".repeat(40) };
      default: throw Error("Unexpected call");
    }
  };
  const model = { root: "blog", site: { name: "Journal", folder: "site/astro-site" }, edit: { urlSlug: "first" },
    invoke, refreshAfterWrite: vi.fn() } as unknown as BlogWorkspace;
  render(<SiteManager model={model} view={{ show: vi.fn(), openArticle: vi.fn(), placementView } as unknown as View} lock={lock} />);
  return { actions, model, lock };
}

it.each(["pinned", "featured"] as const)("opens %s at the current slug without changing the homepage", async area => {
  const { actions } = mount({}, area);
  const search = await screen.findByLabelText("Search articles, slugs, categories or tags") as HTMLInputElement;
  expect(search.value).toBe("first");
  expect(screen.getByRole("button", { name: area === "pinned" ? /^Pinned on homepage/ : /^Featured / })
    .getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Select · First" })).toBeTruthy();
  expect(actions).toEqual([{ action: "siteSettings", site: "blog" }]);
});

it("opens article references and fetches weekly figures only on an explicit request", async () => {
  const { actions } = mount();
  await ready();
  const usage = screen.getByRole("region", { name: "Article references" });
  fireEvent.change(within(usage).getByRole("searchbox"), { target: { value: "/blog/first/" } });
  fireEvent.click(within(usage).getByRole("button", { name: /First/ }));
  expect(within(usage).getByText("Daily")).toBeTruthy();
  click("Placement");
  fireEvent.click(screen.getByRole("button", { name: /^Popular articles/ }));
  expect(actions).toEqual([{ action: "siteSettings", site: "blog" }]);
  click("Load weekly list");
  const table = await screen.findByRole("table", { name: "Projected order" });
  expect(actions.at(-1)).toEqual({ action: "siteWeekly", site: "blog" });
  expect(within(table).getByText("0")).toBeTruthy();
  expect(within(table).getByText("127")).toBeTruthy();
  expect(within(table).getByText("First")).toBeTruthy();
  click("Overview");
  expect(actions.length).toBe(2);
});

it("guards navigation, reviews just the changed field and saves only after approval", async () => {
  const { actions, model, lock } = mount();
  await ready();
  click("Placement");
  fireEvent.change(screen.getByLabelText("Latest count"), { target: { value: "9" } });
  expect(lock).toHaveBeenLastCalledWith(true);
  expect(screen.getByRole("button", { name: "Back to editor" }).matches(":disabled")).toBe(true);
  fireEvent.keyDown(document, { ctrlKey: true, key: "s" });
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Recent articles");
  expect(dialog.textContent).toContain("− 8");
  expect(dialog.textContent).toContain("+ 9");
  expect(actions.map(x => x.action)).toEqual(["siteSettings", "reviewSiteSettings"]);
  click("Save locally");
  await screen.findByText(/Saved locally/);
  expect(actions.at(-1)).toEqual({ action: "saveSiteSettings", site: "blog", expected: "source", confirmationId: "local", approved: true });
  expect(model.refreshAfterWrite).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(lock).toHaveBeenLastCalledWith(false));
});

it("preserves a stale draft, confirms discard and opens history without writing", async () => {
  const { actions } = mount({ stale: true });
  await ready();
  click("Placement");
  fireEvent.change(screen.getByLabelText("Latest count"), { target: { value: "10" } });
  click("Review changes");
  await screen.findByRole("dialog");
  click("Save locally");
  await screen.findByText("Review expired");
  expect((screen.getByLabelText("Latest count") as HTMLSelectElement).value).toBe("10");
  click("Discard");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Discard changes" }));
  expect((screen.getByLabelText("Latest count") as HTMLSelectElement).value).toBe("8");
  click("Settings history");
  click("Load draft");
  await screen.findByText(/Earlier settings/);
  expect(actions.at(-1)).toMatchObject({ action: "siteRevision", path: "history" });
  expect(actions.filter(a => a.action === "saveSiteSettings")).toHaveLength(1);
});

it("keeps a conflicting GitHub version in draft until reviewed, allowing no remote commit", async () => {
  const { actions } = mount({ conflict: true });
  await ready();
  click("Check GitHub");
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Remote settings diverged");
  expect(screen.queryByRole("button", { name: "Commit settings" })).toBeNull();
  click("Load GitHub draft");
  expect(screen.getByRole("heading", { name: "Remote copy" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Check GitHub" }).matches(":disabled")).toBe(true);
  expect(actions.map(a => a.action)).toEqual(["siteSettings", "reviewSettingsSync"]);
});

it("locates a missing GitHub selection without allowing changes or losing the ability to import", async () => {
  const { actions } = mount({ mismatch: true });
  await ready();
  click("Check GitHub");
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Matching article versions · 0 / 1");
  expect(dialog.textContent).toContain("/blog/first/");
  expect(screen.queryByRole("button", { name: "Commit settings" })).toBeNull();
  expect(screen.getByRole("button", { name: "Load GitHub draft" })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: /Article missing on GitHub/ }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("Latest count")).toBeTruthy();
  expect(actions.map(a => a.action)).toEqual(["siteSettings", "reviewSettingsSync"]);
});

it("compares remote and local settings and submits just a one-use approval", async () => {
  const { actions } = mount();
  await ready();
  click("Check GitHub");
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Remote copy");
  expect(dialog.textContent).toContain("demo/site");
  expect(dialog.textContent).toContain("Matching article versions · 1 / 1");
  click("Commit settings");
  await waitFor(() => expect(screen.getByRole("status").textContent).toContain("3333333333"));
  expect(actions.at(-1)).toEqual({ action: "confirmSettingsSync", site: "blog", expected: "source", confirmationId: "remote", approved: true });
});

it("shows unmatched statistics, existing columns and real sitemap entries", async () => {
  mount();
  await ready();
  click("Fetch live counts");
  await screen.findByText(/1 online only/);
  expect(screen.getByText("/blog/second/")).toBeTruthy();
  click("Columns");
  expect(screen.getByText("Daily")).toBeTruthy();
  click("SEO / GEO");
  click("View last build");
  expect(screen.getByText("Last sitemap build")).toBeTruthy();
  expect(screen.getByText("https://journal.example/blog/first/")).toBeTruthy();
});

it("shares one explicit live check between sitemap comparison and menu selection without writing", async () => {
  const { actions } = mount({ mixed: false });
  await ready();
  click("SEO / GEO");
  expect(actions.map(a => a.action)).toEqual(["siteSettings"]);
  click("Check live sitemap");
  await screen.findByText(/Live 6 ·/);
  click("Differences");
  expect(screen.getAllByText("Live only")).toHaveLength(4);
  click("Menus");
  click("Add item");
  click("Choose a destination");
  expect(screen.getByRole("button", { name: /Daily Column · Live/ })).toBeTruthy();
  expect(actions.map(a => a.action)).toEqual(["siteSettings", "siteLiveChecks"]);
});

it("checks online coverage on demand, independently of the last build or live counts for local posts", async () => {
  const { actions } = mount();
  await ready();
  click("Checks");
  expect(screen.getByText("Last local build")).toBeTruthy();
  expect(actions.map(a => a.action)).toEqual(["siteSettings"]);
  click("Check live site");
  await screen.findByText("Sitemap coverage · 6 URLs");
  expect(screen.getByText(/Multiple versions detected/)).toBeTruthy();
  expect(screen.getByText("Unavailable")).toBeTruthy();
  expect(screen.getByText("Not found")).toBeTruthy();
  expect(screen.getByText("2 / 2")).toBeTruthy();
  expect(screen.getByText("/blog/third/")).toBeTruthy();
  expect(screen.getByText("/blog/second/")).toBeTruthy();
  expect(screen.getByText("Local posts with online counts")).toBeTruthy();
  expect(actions.at(-1)).toEqual({ action: "siteLiveChecks", site: "blog" });
  click("Overview");
  click("Checks");
  expect(screen.getByText("Sitemap coverage · 6 URLs")).toBeTruthy();
  expect(actions).toHaveLength(2);
});
