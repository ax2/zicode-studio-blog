import { useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Editorial } from "./Editorial";
import type { Placement, Post, SiteConfig, SiteSection, TagAlias, Term, Topic } from "./types";

const articles: Post[] = Array.from({ length: 14 }, (_, i) => ({
  slug: "post-" + i, title: "Article " + i, date: "2026-12-" + String(i + 1).padStart(2, "0"), path: "unused",
  description: "", column: "Writing", categories: [i % 2 === 0 ? "Studio" : "CSS"],
  tags: ["Tag " + i, "Shared", "私密"], views: 100 - i,
}));
const placement: Placement = {
  hero: "", featured: [], pinned: [], hidden: [], related: [], popular: [], popularHidden: [], popularLimit: 5, latestLimit: 10,
};
const topic: Topic = { title: "Test topic", slug: "test", description: "", href: "", featured: false, hidden: false, posts: [] };
const term: Term = { name: "Web", sources: ["CSS"], description: "", featured: true, hidden: false, posts: ["post-0"] };

function fixture(section: SiteSection, initial: Partial<SiteConfig> = {}, posts = articles, tagAliases?: TagAlias[]) {
  let latest: SiteConfig;
  function Host({ current, disabled }: { current: SiteSection; disabled: boolean }) {
    const [value, setValue] = useState<SiteConfig>({
      version: 1, placements: placement, topics: [], categories: [], tags: [], pages: [],
      menu: { header: [], footer: [] },
      seo: { siteTitle: "", description: "", author: "", summary: "", llms: false, rules: [] }, ...initial,
    });
    latest = value;
    return <Editorial value={value} update={patch => setValue({ ...value, ...patch })} posts={posts}
      builtins={[]} section={current} origin="https://example.com" disabled={disabled} tagAliases={tagAliases} />;
  }
  const ui = render(<Host current={section} disabled={false} />);
  return {
    value: () => latest,
    show: (next: SiteSection, disabled = false) => ui.rerender(<Host current={next} disabled={disabled} />),
  };
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const edit = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const search = (value: string) => edit(/Search articles,/, value);
beforeEach(() => { document.documentElement.lang = "en"; });
afterEach(() => { cleanup(); document.documentElement.lang = ""; });

it("keeps article slugs in order across filtered, paginated selections and section changes", () => {
  const ui = fixture("placements");
  click(/^Featured /);
  click("Select · Article 13");
  click("Next · Articles");
  click("Select · Article 7");
  search("studio tag 4");
  click("Select · Article 4");
  click("Move up · Article 4");
  expect(ui.value().placements.featured).toEqual(["post-13", "post-4", "post-7"]);
  ui.show("topics");
  ui.show("placements");
  click(/^Featured /);
  click("Remove · Article 4");
  expect(ui.value().placements.featured).toEqual(["post-13", "post-7"]);
  search("unknown-post");
  expect(screen.getByText(/No matches/)).toBeDefined();
});

it("limits the hero to one post and keeps conflicting exclusions out of homepage areas", () => {
  const ui = fixture("placements", { placements: {
    ...placement, hidden: ["post-13"], pinned: ["post-12"], featured: ["post-12", "post-10"],
    related: ["post-12"], popular: ["post-12"],
  } });
  click("Select · Article 13");
  expect(ui.value().placements.hidden).toEqual([]);
  click("Select · Article 12");
  expect(ui.value().placements.hero).toBe("post-12");
  click(/^Homepage exclusions /);
  click("Select · Article 12");
  expect(ui.value().placements).toMatchObject({
    hero: "", featured: ["post-10"], pinned: [], hidden: ["post-12"], related: ["post-12"], popular: ["post-12"],
  });
  click(/^Pinned /);
  click("Select · Article 12");
  expect(ui.value().placements.hidden).toEqual([]);
});

it("supports sorting by real views, independent related picks, popular exclusions and display limits", () => {
  const ui = fixture("placements");
  click(/^Popular articles /);
  edit("Sort articles", "views");
  click("Select · Article 0");
  click(/^Related articles /);
  search("post-0");
  click("Select · Article 0");
  click(/^Popular exclusions /);
  search("post-0");
  click("Select · Article 0");
  edit("Popular count", "20");
  edit("Latest count", "50");
  expect(ui.value().placements).toMatchObject({
    popularLimit: 20, latestLimit: 50, popular: [], popularHidden: ["post-0"], related: ["post-0"],
  });
  click(/^Popular articles /);
  search("post-0");
  click("Select · Article 0");
  expect(ui.value().placements.popularHidden).toEqual([]);
});

it("preserves unresolved references until removed and shows an empty library", () => {
  const ui = fixture("placements", { placements: { ...placement, hero: "missing-post" } }, []);
  expect(screen.getByText(/Article not found/)).toBeDefined();
  expect(screen.getByText("No articles available")).toBeDefined();
  click("Remove · missing-post");
  expect(ui.value().placements.hero).toBe("");
});

it("creates, edits, reorders and removes a topic only after confirmation", () => {
  const ui = fixture("topics", { topics: [topic] });
  click("New Topic");
  edit("Topic title", "Web UI");
  edit("Slug", "web-ui");
  edit("Topic description", "Design notes");
  fireEvent.click(screen.getByLabelText("Featured topic"));
  click("Select · Article 11");
  expect(screen.getByText("/topics/web-ui/")).toBeDefined();
  click("Move down · Web UI");
  expect(ui.value().topics[1]).toMatchObject({
    title: "Web UI", slug: "web-ui", featured: true, description: "Design notes", posts: ["post-11"],
  });
  fireEvent.click(screen.getByLabelText("Hidden"));
  click("Delete topic");
  click("Cancel");
  expect(ui.value().topics[1].hidden).toBe(true);
  click("Delete topic");
  click("Confirm · Delete topic");
  expect(ui.value().topics).toEqual([topic]);
});

it("flags duplicate or malformed slugs and never renders untrusted destinations as active links", () => {
  fixture("topics", { topics: [topic, { ...topic, slug: "taken" }] });
  const slug = screen.getByLabelText("Slug");
  for (const value of ["taken", "Invalid", "a/b", "a--b", "-start", "end-", ""]) {
    fireEvent.change(slug, { target: { value } });
    expect(slug.getAttribute("aria-invalid")).toBe("true");
  }
  fireEvent.change(slug, { target: { value: "valid-2" } });
  const link = screen.getByLabelText("Existing page URL (optional)");
  for (const value of ["javascript:alert(1)", "//evil.test", "http://insecure.test", "/%5cother", "/%2e%2e/top", "https://u:p@host"]) {
    fireEvent.change(link, { target: { value } });
    expect(link.getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("link")).toBeNull();
  }
  for (const value of ["/topics/original/", "https://example.com/topic?x=1"]) {
    fireEvent.change(link, { target: { value } });
    expect(link.getAttribute("aria-invalid")).toBe("false");
    expect(screen.getByText(value)).toBeDefined();
  }
});

it("promotes a derived category without rewriting article metadata, merges once and restores original names", () => {
  const ui = fixture("categories", { categories: [term] });
  click(/^Studio /);
  edit("Display name", "Desktop");
  expect(ui.value().categories[1]).toMatchObject({ name: "Desktop", sources: ["Studio"] });
  edit("Merge source", "Web");
  click("Merge");
  expect(ui.value().categories).toHaveLength(2);
  click("Confirm · Merge");
  expect(ui.value().categories).toEqual([{ ...term, name: "Desktop", featured: false, sources: ["Studio", "CSS"] }]);
  click("Separate · CSS");
  expect(ui.value().categories[0].sources).toEqual(["Studio"]);
  click("Restore originals");
  click("Confirm · Restore originals");
  expect(ui.value().categories).toEqual([]);
  expect(articles[0].categories).toEqual(["Studio"]);
  expect(articles[1].categories).toEqual(["CSS"]);
});

it("searches and pages through tags without exposing private names or duplicating inherited articles", () => {
  const ui = fixture("tags");
  click("Next · Tag");
  edit("Search Tag", "私密");
  expect(screen.getByText("No matches")).toBeDefined();
  edit("Search Tag", "Tag 12");
  click(/^Tag 12 /);
  expect(screen.getByRole("button", { name: "Inherited · Article 12" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByLabelText("Popular Tag"));
  click("Select · Article 11");
  expect(ui.value().tags).toEqual([{
    name: "Tag 12", sources: ["Tag 12"], featured: true, hidden: false, description: "", posts: ["post-11"],
  }]);
  fireEvent.click(screen.getByLabelText("Hidden"));
  expect(ui.value().tags[0].hidden).toBe(true);
  click("New Tag");
  edit("Display name", "Guides");
  click("Move down · Guides");
  expect(ui.value().tags[1].name).toBe("Guides");
  click("Delete Tag");
  click("Confirm · Delete Tag");
  expect(ui.value().tags).toHaveLength(1);
});

it("groups only declared tag variants, preserving the stable URL and source spellings through merge and split", () => {
  const aliases = [{ name: "Web", slug: "Web" }];
  const posts = [
    { ...articles[0], tags: ["Web", "web", "Kit"] },
    { ...articles[1], tags: ["WEB", "kit"] },
    { ...articles[2], tags: ["Layout"] },
  ];
  const ui = fixture("tags", {}, posts, aliases);
  expect(screen.getByText("/blog/tag/Web/")).toBeTruthy();
  expect(screen.getByText("Source spellings · Web / web / WEB")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Tag 4" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Tag settings 2 articles" })).toBeTruthy();
  edit("Search Tag", "wEB");
  click(/^Web /);
  edit("Display name", "Frontend");
  expect(ui.value().tags[0].sources).toEqual(["Web"]);
  expect(screen.getByRole("button", { name: "Inherited · Article 0" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Inherited · Article 1" })).toBeTruthy();
  edit("Merge source", "Layout");
  click("Merge");
  click("Confirm · Merge");
  expect(ui.value().tags[0].sources).toEqual(["Web", "Layout"]);
  expect(screen.getByRole("heading", { name: "Tag settings 3 articles" })).toBeTruthy();
  click("Separate · Web");
  expect(ui.value().tags[0].sources).toEqual(["Layout"]);
  expect(screen.getByRole("heading", { name: "Tag settings 1 articles" })).toBeTruthy();
  click(/^Web /);
  expect(screen.getByText("/blog/tag/Web/")).toBeTruthy();
  expect(posts[0].tags).toEqual(["Web", "web", "Kit"]);
});

it("includes direct matches of a renamed category once, even when also selected manually", () => {
  const posts = [{ ...articles[0], categories: ["Web"] }, { ...articles[1], categories: ["CSS", "Web"] }];
  const ui = fixture("categories", { categories: [term] }, posts, [{ name: "Web", slug: "web" }]);
  expect(screen.getByRole("heading", { name: "Category 1" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Category settings 2 articles" })).toBeTruthy();
  expect(screen.queryByText(/Stable tag path/)).toBeNull();
  click("Separate · CSS");
  expect(ui.value().categories[0].sources).toEqual([]);
  expect(screen.getByRole("heading", { name: "Category 2" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Category settings 2 articles" })).toBeTruthy();
});

it("preserves the article search on a first edit and resets it for a new item", () => {
  const ui = fixture("tags");
  edit("Search Tag", "Tag 12");
  click(/^Tag 12 /);
  search("post-0");
  click("Select · Article 0");
  expect(ui.value().tags[0].posts).toEqual(["post-0"]);
  expect(screen.getByDisplayValue("post-0")).toBeDefined();
  click("New Tag");
  expect(screen.queryByDisplayValue("post-0")).toBeNull();
  expect(document.activeElement).toBe(screen.getByLabelText("Display name"));
});

it("keeps Chinese editing controls inside the parent's disabled boundary", () => {
  document.documentElement.lang = "zh-CN";
  const ui = fixture("topics");
  click("新建专题");
  edit("专题标题", "专题草稿");
  ui.show("topics", true);
  expect(screen.getByLabelText("专题标题").matches(":disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "新建专题" }).matches(":disabled")).toBe(true);
  expect(ui.value().topics[0].title).toBe("专题草稿");
});

it("pins up to 18 archive articles independently of homepage pins, exclusions and popularity", () => {
  const posts = Array.from({ length: 20 }, (_, n) => ({
    ...articles[0], slug: "archive-" + n, title: "Archive " + n, date: "2026-12-" + String(n + 1).padStart(2, "0"),
  }));
  const original = {
    ...placement, archive: posts.slice(0, 17).map(p => p.slug),
    hidden: ["archive-19"], pinned: ["archive-18"], popularHidden: ["archive-19"],
  };
  const ui = fixture("placements", { placements: original }, posts);
  click(/^Archive pins /);
  click("Select · Archive 19");
  expect(ui.value().placements).toEqual({ ...original, archive: [...original.archive, "archive-19"] });
  expect(screen.getByRole("status").textContent).toContain("Archive limit reached");
  expect(screen.queryByRole("button", { name: "Select · Archive 18" })).toBeNull();
  click("Remove · Archive 0");
  click("Select · Archive 18");
  click("Move up · Archive 18");
  expect(ui.value().placements.archive).toEqual([...original.archive.slice(1), "archive-18", "archive-19"]);
  click(/^Homepage exclusions /);
  click("Select · Archive 18");
  expect(ui.value().placements.archive?.slice(-2)).toEqual(["archive-18", "archive-19"]);
});

it("uses template defaults for popular terms, supports hiding one area and keeps the other independent", () => {
  const ui = fixture("placements", { categories: [term] });
  expect((screen.getByLabelText("Popular category count") as HTMLSelectElement).value).toBe("8");
  expect((screen.getByLabelText("Popular tag count") as HTMLSelectElement).value).toBe("14");
  expect(ui.value().placements).toEqual(placement);
  edit("Popular category count", "0");
  edit("Popular tag count", "30");
  ui.show("categories");
  expect(screen.getByText(/popular section is hidden/)).toBeDefined();
  expect(ui.value().categories).toEqual([term]);
  edit("Popular category count", "30");
  ui.show("tags");
  edit("Popular tag count", "0");
  expect(ui.value().placements).toEqual({ ...placement, popularCategoryLimit: 30, popularTagLimit: 0 });
  expect(ui.value().categories).toEqual([term]);
});

it("treats a popular exclusion as independent of visibility and mutually exclusive with promotion", () => {
  const ui = fixture("categories", { categories: [term] });
  fireEvent.click(screen.getByLabelText("Exclude from popular only"));
  expect(ui.value().categories[0]).toMatchObject({ featured: false, excludePopular: true, hidden: false });
  fireEvent.click(screen.getByLabelText("Popular Category"));
  expect(ui.value().categories[0]).toMatchObject({ featured: true, excludePopular: false, hidden: false });
  ui.show("tags");
  fireEvent.click(screen.getByLabelText("Exclude from popular only"));
  expect(ui.value().tags[0]).toMatchObject({ excludePopular: true, hidden: false, sources: ["Shared"] });
  fireEvent.click(screen.getByLabelText("Hidden"));
  expect(ui.value().tags[0]).toMatchObject({ excludePopular: true, hidden: true });
});

it("prompts for a safe display path while preserving a CI/CD source and its inherited articles", () => {
  const ui = fixture("tags", {}, [{ ...articles[0], tags: ["CI/CD"] }]);
  const name = screen.getByLabelText("Display name");
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText(/use CI-CD for CI\/CD/)).toBeDefined();
  expect(ui.value().tags).toEqual([]);
  edit("Display name", "CI-CD");
  expect(name.getAttribute("aria-invalid")).toBe("false");
  expect(ui.value().tags[0]).toMatchObject({ name: "CI-CD", sources: ["CI/CD"] });
  expect(screen.getByRole("button", { name: "Inherited · Article 0" }).hasAttribute("disabled")).toBe(true);
});

it("edits a custom promotion only after opting in, safely previews destinations and restores the template", () => {
  const ui = fixture("placements", { placements: { ...placement, archive: ["post-9"] } });
  click(/^Promotion /);
  expect(ui.value().placements.promotion).toBeUndefined();
  expect(screen.queryByLabelText("Card name")).toBeNull();
  click("Customize card");
  edit("Card name", "Studio");
  edit("Card label", "Projects");
  edit("Promotion title", "Desktop");
  edit("Promotion description", "A local workspace");
  const url = screen.getByLabelText("Promotion URL");
  for (const href of ["//untrusted.test", "http://example.org", "/a/%2E%2E/b", "https://token@other.test"]) {
    edit("Promotion URL", href);
    expect(url.getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByText(href)).toBeNull();
  }
  for (const href of ["/projects/", "https://example.org/studio/"]) {
    edit("Promotion URL", href);
    expect(url.getAttribute("aria-invalid")).toBe("false");
    expect(screen.getByText(href)).toBeDefined();
  }
  fireEvent.click(screen.getByLabelText("Hide card"));
  expect(ui.value().placements.promotion).toEqual({
    name: "Studio", label: "Projects", title: "Desktop", description: "A local workspace",
    href: "https://example.org/studio/", hidden: true,
  });
  click("Restore site default");
  click("Cancel");
  expect(ui.value().placements.promotion?.name).toBe("Studio");
  click("Restore site default");
  click("Confirm · Restore site default");
  expect(ui.value().placements).toEqual({ ...placement, archive: ["post-9"] });
  expect(Object.hasOwn(ui.value().placements, "promotion")).toBe(false);
});
