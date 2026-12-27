import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContentSettings } from "./ContentSettings";
import { mapPaths } from "./map-targets";
import { emptyTerm } from "./term-index";
import type { LiveCheck, PanelProps, SiteConfig } from "./types";

const category = "/blog/category/%E4%B9%A6/";
const builtRoutes = ["/", "/blog/category/书", "/blog/tag/AI/", "/blog/old/", "/blog/column/Notes/", "/software/earlier/"];
const routes = ["/", category, "/blog/tag/ai/", "/blog/new/", "/blog/column/Notes", "/blog/tag/Secret/", "/blog/tag/Merged/",
  "/blog/", "/blog/page/2/", "/software/", "/software/next-app/", "/topics/", "/about/"];
const report: LiveCheck = {
  checked: "2026-01-01T00:00:00.000Z", mixed: false, routes, sitemap: routes.length, coverage: {},
  states: { index: "ok", sitemap: "ok", search: "ok", rss: "ok", guide: "ok", robots: "ok", views: "ok" },
};
const value: SiteConfig = {
  version: 1, placements: { hero: "", pinned: [], featured: [], hidden: [], related: [], popular: [], popularHidden: [], latestLimit: 8, popularLimit: 5 },
  pages: [{ slug: "about", title: "About", description: "", body: "Intro", hidden: true, noindex: false }],
  categories: [], tags: [{ ...emptyTerm("Secret"), hidden: true }, emptyTerm("Better", ["Merged"])],
  columns: [{ name: "Notes", description: "Column", menu: false, home: true, posts: [] }],
  topics: [{ slug: "intro", title: "Home shortcut", description: "", featured: true, hidden: false, href: "/", posts: [] }],
  menu: { header: [{ label: "Custom", href: "/", hidden: false }], footer: [] },
  seo: { siteTitle: "Notes", author: "", description: "", summary: "", llms: true, rules: [] },
};
const panel: PanelProps = {
  origin: "https://journal.example/", value, liveMap: report, builtRoutes, builtins: [], section: "seo", disabled: false,
  posts: [{ slug: "post", path: "local/post.md", title: "Intro", date: "", description: "", column: "Notes",
    categories: ["书"], tags: ["AI", "Merged", "Secret"] }],
  update: vi.fn(), checkMap: vi.fn(), tagAliases: [{ name: "AI", slug: "ai" }],
};
function Fixture(props: Partial<PanelProps>) {
  const [draft, change] = useState(value);
  return <ContentSettings {...panel} {...props} value={draft} update={patch => change({ ...draft, ...patch })} />;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const change = (name: string, text: string) => fireEvent.change(field(name), { target: { value: text } });
const list = () => within(screen.getByRole("group", { name: "Indexable URLs" }));
beforeEach(() => { document.documentElement.lang = "en"; });
afterEach(() => { cleanup(); document.documentElement.lang = ""; });

it("rejects unsafe paths, preserves encoded segments, normalizes Unicode and caps snapshots", () => {
  const paths = mapPaths([category, "/blog/category/书", "/AI", "/ai/", "/é/", "/e%CC%81", "https://external.example/",
    "//foreign", "/../cross", "/%2e%2e/dir", "/tag%2f", "/a%5c", "/a%252f", "/a%00", "/private/a", "/en/page",
    "/novels/book/", "/__internal", "/a#b", "/a?b", "/a%zz", "/a%0a", "/blog//post/", "/a b"]);
  expect([...paths.values()]).toEqual([category, "/AI", "/ai/", "/é/"]);
  expect(mapPaths(Array.from({ length: 5003 }, (_, i) => "/p" + i)).size).toBe(5000);
});

it("uses live collections instead of stale ones, honors menu visibility and preserves custom labels", () => {
  render(<Fixture section="menu" />);
  click("Choose a destination");
  expect(button(/next-app/)).toBeTruthy();
  expect(button(/Archive · Page 2/)).toBeTruthy();
  for (const text of [/Secret/, /Merged/, /earlier/, /Column ·/, /\/blog\/new/, /\/about/, /\/blog\/tag\/AI/])
    expect(screen.queryByRole("button", { name: text })).toBeNull();
  change("Destination type", "Category");
  change("Search destinations", "书");
  expect(screen.queryByRole("button", { name: /next-app/ })).toBeNull();
  click(/书 Category · Live/);
  expect(field("Destination URL").value).toBe(category);
  expect(field("Label").value).toBe("Custom");
  click("Choose a destination");
  expect(field("Destination type").value).toBe("");
  click(/AI Tag · Live/);
  expect(field("Destination URL").value).toBe("/blog/tag/ai/");
});

it("requires a known and public parent for category pagination even if the page is first in the file", () => {
  const pages = [category + "page/2/", category + "page/1/", "/blog/category/Other/page/2/", category];
  render(<Fixture section="menu" liveMap={{ ...report, routes: pages, sitemap: pages.length }} />);
  click("Choose a destination");
  change("Destination type", "Category page");
  expect(screen.queryByRole("button", { name: /Other|Page 1/ })).toBeNull();
  click(/书 · Page 2/);
  expect(field("Destination URL").value).toBe(category + "page/2/");
});

it("compares paths with case preserved, treats unknown URLs as read-only and restores existing rules", async () => {
  render(<Fixture />);
  expect(list().queryByText("Home shortcut")).toBeNull();
  expect(list().getByText("Home")).toBeTruthy();
  click("Differences");
  click(/Show more/);
  expect(list().getAllByText("Build only")).toHaveLength(3);
  expect(list().getAllByText("Live only")).toHaveLength(10);
  expect(list().queryByText("书")).toBeNull();
  expect(list().getByText("https://journal.example/blog/new/")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Set SEO · \/blog\/new/ })).toBeNull();
  expect(list().getAllByText(/Read-only · No local match/).length).toBeGreaterThan(0);
  click("Build only 3");
  expect(list().queryByText("Live only")).toBeNull();
  expect(list().getAllByText("Build only")).toHaveLength(3);
  click("Live only 10");
  expect(list().getAllByText("Live only")).toHaveLength(10);
  click("All");
  change("Filter sitemap", "tag/ai");
  expect(list().getByText("https://journal.example/blog/tag/AI/")).toBeTruthy();
  expect(list().getByText("https://journal.example/blog/tag/ai/")).toBeTruthy();
  click("Live");
  change("Filter sitemap", "书");
  click("Set SEO · " + category);
  await waitFor(() => expect(document.activeElement).toBe(field("Page path")));
  expect(field("Page path").value).toBe(category);
  change("Title override", "Books");
  click("Add rule");
  click("View last build");
  click("Edit rule · /blog/category/书");
  expect(field("Title override").value).toBe("Books");
  expect(screen.getByText("Page overrides · 2")).toBeTruthy();
  expect(panel.checkMap).not.toHaveBeenCalled();
});

it("prevents misleading diffs with a partial or mixed snapshot, and shows an invalid index separately", () => {
  const tree = render(<Fixture builtCount={6000} />);
  expect(button("Differences").matches(":disabled")).toBe(true);
  expect(screen.getByText(/Incomplete sitemap/)).toBeTruthy();
  tree.rerender(<Fixture liveMap={{ ...report, sitemap: 6000 }} />);
  expect(button("Differences").matches(":disabled")).toBe(true);
  click("Live");
  tree.rerender(<Fixture liveMap={{ ...report, mixed: true }} />);
  expect(button("Live").matches(":disabled")).toBe(true);
  expect(button("Draft").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(/Multiple versions/)).toBeTruthy();
  expect(list().getByText("earlier")).toBeTruthy();
  tree.rerender(<Fixture liveMap={{ ...report, states: { ...report.states, index: "invalid" } }} />);
  expect(screen.getByText(/Live sitemap unavailable/)).toBeTruthy();
  expect(button("Differences").matches(":disabled")).toBe(true);
});
