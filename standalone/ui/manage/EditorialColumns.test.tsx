import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EditorialColumns } from "./EditorialColumns";
import type { Post, SiteConfig } from "./types";

const post = (slug: string, title: string, column: string): Post => ({
  slug, title, column, date: "2026-01-01", path: "ignored/" + slug + ".md", description: "", categories: [], tags: [],
});
const articles = [
  post("z", "First", "Design"), post("a", "Second", "Design"), post("m", "Third", "Design"),
  post("f", "Other", "Engineering"), post("n", "Unassigned", "  "),
];
const rule = (name: string, posts: string[] = []) => ({ name, posts, description: "", home: true, menu: true });

function fixture(columns?: SiteConfig["columns"], posts = articles, disabled = false) {
  const original = JSON.stringify(posts);
  let latest: SiteConfig;
  function Host() {
    const [value, setValue] = useState<SiteConfig>({
      version: 1, columns, placements: { hero: "", featured: [], pinned: [], hidden: [], related: [], popular: [], popularHidden: [], popularLimit: 5, latestLimit: 10 },
      topics: [], categories: [], tags: [], pages: [], menu: { header: [], footer: [] },
      seo: { siteTitle: "", description: "", author: "", summary: "", llms: false, rules: [] },
    });
    latest = value;
    return <EditorialColumns section="columns" value={value} posts={posts} disabled={disabled}
      update={patch => setValue({ ...value, ...patch })} origin="https://example.com" builtins={[]} />;
  }
  render(<Host />);
  return {
    columns: () => latest.columns,
    unchanged: () => JSON.stringify(posts) === original,
  };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
beforeEach(() => { document.documentElement.lang = "en"; });
afterEach(() => { cleanup(); document.documentElement.lang = ""; });

it("derives named columns, keeps names read-only and offers only this column’s articles", () => {
  const host = fixture();
  expect(field("Original column name").readOnly).toBe(true);
  expect(field("Original column name").value).toBe("Design");
  expect(button(/^Design 3/)).toBeTruthy();
  expect(screen.queryByText("Other")).toBeNull();
  expect(screen.queryByText("Unassigned")).toBeNull();
  change("Search columns", "engine");
  click(/^Engineering/);
  expect(screen.queryByText("First")).toBeNull();
  expect(button("Select · Other")).toBeTruthy();
  expect(host.columns()).toBeUndefined();
});

it("edits only the current rule and independently controls homepage and navigation visibility", () => {
  const host = fixture();
  click(/^Engineering/);
  change("Column description", "Our technical notes");
  fireEvent.click(field("Show on homepage"));
  expect(host.columns()).toEqual([{ ...rule("Engineering"), description: "Our technical notes", home: false }]);
  fireEvent.click(field("Show in navigation"));
  expect(host.columns()?.[0].menu).toBe(false);
  click(/^Design/);
  expect(field("Column description").value).toBe("");
  click(/^Engineering/);
  expect(field("Column description").value).toBe("Our technical notes");
  expect(host.unchanged()).toBe(true);
});

it("changes column priority while keeping the selection and restores just one rule after confirmation", () => {
  const host = fixture();
  click("Prioritize column");
  click(/^Engineering/);
  click("Prioritize column");
  click("Move up · Engineering");
  expect(host.columns()?.map(column => column.name)).toEqual(["Engineering", "Design"]);
  expect(field("Original column name").value).toBe("Engineering");
  click("Restore defaults");
  click("Cancel");
  expect(host.columns()).toHaveLength(2);
  click("Restore defaults");
  click("Confirm · Restore defaults");
  expect(host.columns()).toEqual([rule("Design")]);
  expect(field("Original column name").value).toBe("Engineering");
  expect(host.unchanged()).toBe(true);
});

it("keeps prioritized articles first, followed by unselected articles in the original site order", () => {
  const host = fixture();
  click("Select · Third");
  click("Select · Second");
  click("Move up · Second");
  expect(host.columns()?.[0].posts).toEqual(["a", "m"]);
  click("Remove · Second");
  click("Preview article order");
  const order = within(screen.getByRole("list", { name: "Column article order" })).getAllByRole("listitem");
  expect(order.map(item => item.querySelector(".ed-cut")?.textContent)).toEqual(["Third", "First", "Second"]);
  expect(host.columns()?.[0].posts).toEqual(["m"]);
  expect(host.unchanged()).toBe(true);
});

it("does not promote invalid or cross-column references and retains unrelated rules", () => {
  const host = fixture([rule("Design", ["f", "a", "a", "gone"]), rule("Engineering", ["f"])]);
  expect(screen.queryByText("Other")).toBeNull();
  expect(screen.getByText(/Duplicate or non-member/)).toBeTruthy();
  click("Remove invalid references");
  expect(host.columns()).toEqual([rule("Design", ["a"]), rule("Engineering", ["f"])]);
  expect(host.unchanged()).toBe(true);
});

it("preserves stale rules without creating columns or altering assignments", () => {
  const host = fixture([rule("Archive", ["gone"])], []);
  expect(screen.getByText(/No public articles belong/)).toBeTruthy();
  expect(host.columns()).toHaveLength(1);
  click("Restore defaults");
  click("Confirm · Restore defaults");
  expect(host.columns()).toEqual([]);
  expect(screen.getByText("No columns yet")).toBeTruthy();
});

it("paginates and filters columns without losing unsaved changes", () => {
  const host = fixture([], Array.from({ length: 11 }, (_, i) => post("post-" + i, "Post " + i, "Column " + i)));
  click("Next · Columns");
  click(/^Column 10 /);
  change("Column description", "Last column");
  expect(host.columns()?.[0]).toEqual({ ...rule("Column 10"), description: "Last column" });
  expect(field("Original column name").value).toBe("Column 10");
  change("Search columns", "last");
  expect(button(/^Column 10 /).getAttribute("aria-pressed")).toBe("true");
});

it("respects a locked Chinese editor", () => {
  document.documentElement.lang = "zh-CN";
  fixture([], articles, true);
  expect(field("专栏简介").matches(":disabled")).toBe(true);
  expect(button("加入优先排序").matches(":disabled")).toBe(true);
});
