import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArticleUsage } from "./ArticleUsage";
import { articleSlug, articleUsage } from "./article-usage";
import type { Post, SiteConfig, Term } from "./types";

const origin = "https://journal.example";
const article: Post = {
  title: "Café guide", slug: "café", path: "internal/example.md", description: "", date: "2026-12-26",
  column: "Engineering", categories: ["Original", "Notes"], tags: ["TypeScript", "Private test"],
};
const term: Term = { name: "New", description: "", sources: ["Original"], posts: ["other", "café"], featured: false, hidden: false };
const base: SiteConfig = {
  version: 1,
  placements: { hero: "", featured: [], pinned: [], hidden: [], related: [], popular: [], popularHidden: [], latestLimit: 10, popularLimit: 3 },
  topics: [], tags: [], categories: [], pages: [], menu: { header: [], footer: [] },
  seo: { siteTitle: "", description: "", author: "", summary: "", llms: false, rules: [] },
};
const bare = { ...article, column: "", categories: [], tags: [] };
const link = "/blog/caf%C3%A9/";
const english = (_: string, en: string) => en;
function shown(value: SiteConfig, posts: Post[] = [article], go = vi.fn()) {
  return <ArticleUsage value={value} posts={posts} origin={origin} go={go} />;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const search = (value: string) => fireEvent.change(screen.getByRole("searchbox"), { target: { value } });

beforeEach(() => { document.documentElement.lang = "en"; });
afterEach(() => { cleanup(); document.documentElement.lang = ""; });

it("shows no results until requested, paginates and selects by public slug without leaking file paths", () => {
  const posts = Array.from({ length: 277 }, (_, i) => ({ ...bare, slug: "note-" + i, title: "Article " + i }));
  render(shown(base, posts));
  expect(screen.queryByText("Article 0")).toBeNull();
  click("Browse articles");
  expect(screen.getAllByRole("button", { name: /^Article / })).toHaveLength(5);
  click("Next");
  expect(button(/^Article 5 /)).toBeTruthy();
  search("https://journal.example/blog/note-27/?q=ref#read");
  expect(screen.getAllByRole("button", { name: /^Article / })).toHaveLength(1);
  click(/^Article 27 /);
  expect(screen.getByText(/No references found/)).toBeTruthy();
  expect(document.body.textContent).not.toContain("internal/example.md");
  click("Change article");
  search("Article 276");
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
  expect(screen.getByText("Article 276")).toBeTruthy();
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(button("Browse articles").getAttribute("aria-expanded")).toBe("false");
});

it("updates the open article immediately from the draft and routes section buttons without a browser link", () => {
  const go = vi.fn();
  const view = render(shown(base, [article], go));
  search("engineering café");
  click(/^Café guide/);
  expect(screen.queryByText("Hero")).toBeNull();
  view.rerender(shown({ ...base, placements: { ...base.placements, hero: "café" } }, [article], go));
  expect(screen.getByText("Hero")).toBeTruthy();
  click("Placement");
  expect(go).toHaveBeenCalledWith("placements");
  click("Columns");
  expect(go).toHaveBeenLastCalledWith("columns");
  expect(screen.queryByRole("link")).toBeNull();
  view.rerender(shown(base, [bare], go));
  expect(screen.queryByText("Hero")).toBeNull();
  expect(screen.getByText(/No references found/)).toBeTruthy();
});

it("reports explicit placement order, exceptions and links without claiming automatic placement", () => {
  const placements = {
    ...base.placements, hero: article.slug, featured: [article.slug], pinned: ["a", article.slug],
    archive: [article.slug], related: [article.slug], popular: ["a", "b", "c", article.slug],
    promotion: { name: "Special", label: "Read", title: "Promotion", description: "", href: link, hidden: true },
  };
  const rows = articleUsage({ ...base, placements }, article, origin, english).get("placements")!;
  expect(rows.map(row => row.title)).toEqual(["Hero", "Featured", "Pinned on homepage", "Archive pins", "Related articles", "Popular articles", "Promotion"]);
  expect(rows[1].note).toContain("Skipped");
  expect(rows[2].note).toContain("#2");
  expect(rows[5].note).toContain("Beyond");
  expect(rows[6].caution).toBe(true);
  const excluded = { ...base.placements, hidden: [article.slug], popularHidden: [article.slug] };
  const result = articleUsage({ ...base, placements: excluded }, article, origin, english);
  expect(result.get("placements")!.map(row => row.title)).toEqual(["Homepage exclusions", "Popular exclusions"]);
  expect(articleUsage(base, bare, origin, english).size).toBe(0);
});

it("keeps merged source names, manual picks, hidden terms, exclusions and original names separate", () => {
  const config = {
    ...base, categories: [{ ...term, hidden: true, excludePopular: true }],
    tags: [{ ...term, name: "Typed", sources: ["TypeScript"], posts: [], featured: true }],
  };
  const before = JSON.stringify(config);
  const result = articleUsage(config, article, origin, english);
  const categories = result.get("categories")!;
  expect(categories.map(row => row.title)).toEqual(["New", "Notes"]);
  expect(categories[0].note).toContain("From article · Original · Manually linked #2");
  expect(categories[0].note).toContain("Excluded from popular · Hidden");
  expect(categories[1].note).toBe("From article");
  expect(result.get("tags")![0].note).toContain("Popular priority");
  expect(JSON.stringify(config)).toBe(before);
});

it("shows topic, column, priority, visibility and cross-column draft mismatches", () => {
  const topic = { title: "Guides", slug: "tips", href: "", description: "", posts: ["a", article.slug], featured: true, hidden: true };
  const column = { name: article.column, description: "", home: false, menu: true, posts: [article.slug] };
  const result = articleUsage({
    ...base, topics: [topic, { ...topic, title: "Shortcut", posts: [], href: link }],
    columns: [column, { ...column, name: "Different" }],
  }, article, origin, english);
  expect(result.get("topics")![0].note).toContain("Manual #2 · Featured topic · Hidden");
  expect(result.get("topics")![1].note).toContain("Direct topic link");
  expect(result.get("columns")![0].note).toContain("Prioritized #1 · Column off homepage · In navigation");
  expect(result.get("columns")![1].note).toContain("Outside this column");
});

it("matches declared tag variants to one managed or inherited entry and preserves unlisted spellings", () => {
  const tags = ["Web", "web", "Kit", "kit"];
  const rules = [{ name: "Web", slug: "web" }];
  const post = { ...bare, tags };
  const inherited = articleUsage(base, post, origin, english, rules).get("tags")!;
  expect(inherited.map(entry => entry.title)).toEqual(["Web", "Kit", "kit"]);
  expect(inherited[0].note).toContain("Web / web");
  const managed = articleUsage({ ...base, tags: [{ ...term, sources: ["WEB"], hidden: true }] },
    post, origin, english, rules).get("tags")!;
  expect(managed.map(entry => entry.title)).toEqual(["New", "Kit", "kit"]);
  expect(managed[0].note).toContain("Web / web · Manually linked #2");
  expect(managed[0].caution).toBe(true);
  expect(articleUsage(base, post, origin, english).get("tags")!.map(entry => entry.title)).toEqual(tags);
});

it("only counts precise, unambiguous local public routes", () => {
  expect(articleSlug(link)).toBe("café");
  expect(articleSlug("/blog/cafe%CC%81")).toBe("café");
  expect(articleSlug(origin + link + "?tracking=1#read", origin)).toBe("café");
  expect(articleSlug(origin + link)).toBeUndefined();
  for (const value of [
    "//journal.example" + link, "http://journal.example" + link, "https://other.example" + link,
    "https://journal.example:8000" + link, "https://user@journal.example" + link, "/blog/café/other/",
    "/bad/../blog/café/", "/blog/café%2f", "/blog/café%252F/", "/blog/café%5c", "/blog/%", "javascript:alert(1)",
    "/redirect?url=" + link, "/blog/café//", "/blog/café-more", "/blog/Café/",
  ]) expect(articleSlug(value, origin)).not.toBe("café");
});

it("distinguishes page SEO and canonical backlinks, menu positions and genuine Markdown links", () => {
  const rule = { path: link, title: "Title", description: "", canonical: "", noindex: true };
  const data = {
    ...base, menu: {
      header: [{ label: "Elsewhere", href: "https://elsewhere.example" + link, hidden: false },
        { label: "Header destination", href: origin + link + "#read", hidden: true }],
      footer: [{ label: "Footer destination", href: link + "?nav", hidden: false }],
    },
    seo: { ...base.seo, rules: [rule, { ...rule, path: "/other/", canonical: link }] },
    pages: [{ title: "About", slug: "about", description: "", hidden: false, noindex: false,
      body: "[A](" + link + ") [B](" + origin + link + ") ![Image](" + link + ")\n\n    [Ignored](" + link + ")" }],
  };
  const result = articleUsage(data, article, origin, english);
  expect(result.get("pages")![0].note).toContain("× 2");
  expect(result.get("menu")!.map(row => row.note)).toEqual(["Header #2 · Hidden", "Footer #1"]);
  expect(result.get("seo")![0].note).toContain("noindex");
  expect(result.get("seo")![1].note).toBe("Canonical points here");
  expect(articleUsage(data, article, undefined, english).get("menu")!.map(row => row.title)).toEqual(["Footer destination"]);
});

it("handles empty catalogs, stale selections and unmatched searches in Chinese", () => {
  document.documentElement.lang = "zh-CN";
  const view = render(shown(base));
  search("missing text");
  expect(screen.getByText(/没有匹配的公开文章/)).toBeTruthy();
  search("Café");
  click(/^Café guide/);
  view.rerender(shown(base, []));
  expect(screen.queryByText("Café guide")).toBeNull();
  expect(screen.getByText("暂无公开文章")).toBeTruthy();
});
