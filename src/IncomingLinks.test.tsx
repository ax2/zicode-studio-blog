import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { applyIncoming, reviewIncoming, validRoute } from "./incoming-references";

afterEach(cleanup);

function sample(framework: "astro" | "hugo" = "astro") {
  const first = "guide/post.md";
  const article = (body: string, fields = "") => `\uFEFF---\r\ntitle: Entry\r\n${fields}---\r\n${body}`;
  const original = article("Old", "slug: old\r\n");
  const files: Record<string, string> = {
    [first]: original,
    "second/post.md": article("Other", "slug: old\r\n"),
    "guide/index.md": article('🚀\r\n[one](./post.md?q=2#标题 "A")\r\n[two](./post.md#part)\r\n[other](../second/post.md)\r\n[ambiguous](/old)'),
    "home.md": article("[main](/guide/post#intro)\r\n[ref][target]\r\n\r\n[target]: /guide/post\r\n\r\n~~~\r\n[code](/guide/post)\r\n~~~\r\n[external](https://example.invalid/guide/post)"),
  };
  const site: Site = {
    root: "C:/fixture/local", framework, paths: Object.keys(files), changedPaths: [], pendingPush: false, homepagePicks: false,
    catalog: Object.fromEntries([first, "second/post.md"].map(path => [path, { title: path, urlSlug: "old", categories: [], tags: [] }])),
  };
  const calls = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return files[request.path];
    if (request.action === "save" && request.expected === files[request.path]) {
      files[request.path] = request.text;
      return request.text;
    }
    throw Error("blog_file_changed");
  });
  return { site, first, files, original, calls, invoke: calls as Invoke };
}

it.each(["astro", "hugo"] as const)("previews %s incoming references, then updates only explicitly confirmed occurrences", async framework => {
  setLocale("en");
  const { first, original, files, invoke, calls } = sample(framework);
  const initial = { ...files };
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: first }));
  fireEvent.click(await view.findByRole("button", { name: "Properties" }));
  fireEvent.click(await view.findByText("Review incoming links before changing the address"));
  fireEvent.change(view.getByLabelText("New site path"), { target: { value: "/news/新址" } });
  fireEvent.click(view.getByText("Preview link changes"));
  const diff = await view.findByText("/news/新址?q=2#标题");
  const rows = view.container.querySelectorAll(".blog-incoming li");
  expect(rows.length).toBe(5);
  expect(view.getAllByText("Ambiguous or indirect link. Check manually.").length).toBe(2);
  const checkbox = within(diff.closest("li") as HTMLElement).getByRole("checkbox") as HTMLInputElement;
  expect(checkbox.checked).toBe(false);
  fireEvent.click(checkbox);
  fireEvent.click(view.getByText(/Review selected links/));
  fireEvent.click(view.getByText("Cancel"));
  expect(calls.mock.calls.some(([request]) => request.action === "save")).toBe(false);
  fireEvent.click(view.getByText(/Review selected links/));
  fireEvent.click(view.getByText("Confirm local link updates"));
  await view.findByText(/Local articles updated/);
  expect(files).toEqual({ ...initial,
    "guide/index.md": initial["guide/index.md"].replace("./post.md?q=2", "/news/新址?q=2"),
  });
  expect(files[first]).toBe(original);
  expect(calls.mock.calls.every(([r]) => ["list", "read", "save"].includes(r.action))).toBe(true);
});

it("refuses reviewed links if the same site starts resolving files in a different collection", async () => {
  const { site, first, original, files, invoke, calls } = sample("hugo");
  site.collection = "content/blog";
  const review = await reviewIncoming(site, first, original, "/next", invoke);
  const snapshot = { ...files };
  const switched = (async request => request.action === "list"
    ? { ...site, collection: "content/posts" }
    : invoke(request)) as Invoke;
  const result = await applyIncoming(site, original, review, new Set([0]), switched);
  expect(result).toEqual({ updated: [], stale: true });
  expect(files).toEqual(snapshot);
  expect(calls.mock.calls.some(([r]) => r.action === "save")).toBe(false);
});

it("checks all selected files before the first conditional write", async () => {
  const { site, first, original, files, invoke, calls } = sample();
  const review = await reviewIncoming(site, first, original, "/next", invoke);
  files["home.md"] += "concurrent edit";
  const result = await applyIncoming(site, original, review, new Set([0, 3]), invoke);
  expect(result).toEqual({ updated: [], stale: true });
  expect(calls.mock.calls.some(([r]) => r.action === "save")).toBe(false);
});

it("keeps earlier successes visible if the host rejects a changed file during the final write", async () => {
  const { site, first, original, files, invoke } = sample();
  const review = await reviewIncoming(site, first, original, "/next", invoke);
  const race: Invoke = request => {
    if (request.action === "save" && request.path === "home.md") files["home.md"] = "external";
    return invoke(request);
  };
  const result = await applyIncoming(site, original, review, new Set([0, 1, 3]), race);
  expect(result).toEqual({ updated: ["guide/index.md"], stale: true });
  expect(files["home.md"]).toBe("external");
  expect(files["guide/index.md"]).toContain('[one](/next?q=2#标题 "A")\r\n[two](/next#part)');
});

it("refuses ambiguous, colliding and obsolete reviews", async () => {
  const { site, first, original, files, invoke, calls } = sample();
  const review = await reviewIncoming(site, first, original, "/next", invoke);
  expect((await applyIncoming(site, original, review, new Set([2]), invoke)).stale).toBe(true);
  expect((await reviewIncoming(site, first, original, "/home", invoke)).collision).toBe(true);
  files[first] += "changed";
  expect((await applyIncoming(site, original, review, new Set([0]), invoke)).stale).toBe(true);
  expect(calls.mock.calls.some(([r]) => r.action === "save")).toBe(false);
  for (const path of ["https://example.invalid", "//remote", "/../other", "/a?x", "/a#x", "/a)b"]) expect(validRoute(path)).toBe(false);
});
