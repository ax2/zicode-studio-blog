import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { applyTags, replaceTag, reviewTags } from "./tag-alias";

afterEach(cleanup);

function sample(framework: "astro" | "hugo" = "astro") {
  const files: Record<string, string> = {
    "one.md": "\uFEFF---\r\ntitle: 'First' # note\r\ntags: [JS, web] # keep\r\nextra: 01\r\n---\r\nJS",
    "guide/two.md": "---\ntitle: Second\ntags:\n  - JS\n  - JavaScript\n  - Web\ncustom: OK\n---\n",
    "other.md": "---\ntitle: Other\ntags: js\n---\n",
  };
  const site: Site = {
    framework, root: "/fixture", paths: Object.keys(files), changedPaths: [], pendingPush: false, homepagePicks: false,
    catalog: {
      "one.md": { title: "First", tags: ["JS", "web"], categories: [] },
      "guide/two.md": { title: "Second", tags: ["JS", "JavaScript", "Web"], categories: [] },
      "other.md": { title: "Other", tags: ["js"], categories: [] },
    },
  };
  const calls = vi.fn(async request => {
    if (request.action === "list") return { ...site };
    if (request.site !== site.root) throw Error("different site");
    if (request.action === "read") return files[request.path];
    if (request.action === "save" && request.expected === files[request.path]) {
      files[request.path] = request.text;
      if (request.path === "one.md" && site.catalog) site.catalog["one.md"].tags = ["JavaScript", "web"];
      return request.text;
    }
    throw Error("blog_file_changed");
  });
  return { site, files, calls, invoke: calls as Invoke };
}

it.each(["astro", "hugo"] as const)("reviews %s tags, cancels and explicitly saves only selected files", async framework => {
  setLocale("en");
  const { files, calls, invoke } = sample(framework);
  const initial = { ...files };
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "First" }));
  fireEvent.click(await view.findByRole("button", { name: "Properties" }));
  await view.findByDisplayValue("JS, web");
  fireEvent.click(await view.findByRole("button", { name: "Tags" }));
  fireEvent.click(view.getByText("Merge tag aliases"));
  fireEvent.change(await view.findByLabelText("Current tag"), { target: { value: "JS" } });
  fireEvent.change(view.getByLabelText("Replace with tag"), { target: { value: "JavaScript" } });
  fireEvent.click(view.getByText("Preview tag changes"));
  const first = await view.findByText("one.md", { selector: ".blog-tag-alias strong" });
  expect(view.container.querySelectorAll(".blog-tag-alias li").length).toBe(2);
  expect(view.getByText("JavaScript, Web", { selector: "ins" })).toBeTruthy();
  const box = first.closest("label")?.querySelector("input");
  if (!box) throw Error("Missing selection");
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  fireEvent.click(view.getByText(/Review selected articles/));
  fireEvent.click(view.getByText("Cancel"));
  expect(calls.mock.calls.some(([r]) => r.action === "save")).toBe(false);
  fireEvent.click(view.getByText(/Review selected articles/));
  fireEvent.click(view.getByText(/Confirm local tag changes/));
  await view.findByText(/Local articles updated/);
  expect(files).toEqual({ ...initial, "one.md": initial["one.md"].replace("[JS,", '["JavaScript",') });
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  await view.findByDisplayValue("JavaScript, web");
  fireEvent.change(view.getByRole("searchbox"), { target: { value: "JavaScript" } });
  await waitFor(() => expect(view.container.querySelectorAll(".blog-files .entry").length).toBe(2));
  expect(view.getByRole("button", { name: "First" })).toBeTruthy();
  expect(calls.mock.calls.every(([r]) => ["read", "list", "save"].includes(r.action))).toBe(true);
});

it("does not merge tags in another Hugo collection with identical files", async () => {
  const { site, files, invoke, calls } = sample("hugo");
  site.collection = "content/blog";
  const review = await reviewTags(site, "JS", "JavaScript", invoke);
  const snapshot = { ...files };
  const switched = (async request => request.action === "list"
    ? { ...site, collection: "content/posts" }
    : invoke(request)) as Invoke;
  const result = await applyTags(site, review.changes, switched);
  expect(result).toEqual({ updated: [], failed: true });
  expect(files).toEqual(snapshot);
  expect(calls.mock.calls.some(([r]) => r.action === "save")).toBe(false);
});

it("rejects a stale selection before any write and reports a late conflict without losing prior successes", async () => {
  const { site, files, invoke, calls } = sample();
  const { changes } = await reviewTags(site, "JS", "JavaScript", invoke);
  expect(changes[1].text).toBe('---\ntitle: Second\ntags:\n  ["JavaScript","Web"]\ncustom: OK\n---\n');
  const path = "guide/two.md";
  const original = files[path];
  files[path] += "external";
  expect(await applyTags(site, changes, invoke)).toEqual({ updated: [], failed: true });
  expect(calls.mock.calls.some(([r]) => r.action === "save")).toBe(false);
  files[path] = original;
  const race: Invoke = request => {
    if (request.action === "save" && request.path === path) files[path] = "external";
    return invoke(request);
  };
  expect(await applyTags(site, changes, race)).toEqual({ updated: [changes[0]], failed: true });
  expect(files[path]).toBe("external");
});

it("preserves exact case, quotes YAML punctuation, skips ambiguous or oversized metadata", () => {
  const article = (tags: string) => `---\ntitle: Hello\ntags: ${tags}\n---\nBody`;
  expect(replaceTag(article("'JS' # comment"), "JS", "C#: v2")?.text).toBe(article('"C#: v2" # comment'));
  for (const tags of ["js", "[JS, false]", "&anchor [JS]", "[JS, *unknown]", "JS\ntags: JS"]) {
    expect(replaceTag(article(tags), "JS", "js")).toBeUndefined();
  }
  expect(replaceTag(article("JS"), "JS", "x".repeat(16384))).toBeUndefined();
  expect(replaceTag(article("JS"), "JS", "JS, js")).toBeUndefined();
  expect(replaceTag(article("JS"), "JS", "JS，js")).toBeUndefined();
  expect(replaceTag(article("[JS, js, js, other, other]"), "JS", "js")?.after).toEqual(["js", "other", "other"]);
});

it("skips unsupported or disappeared files, leaving a normal case-only edit available", async () => {
  const { site, files, invoke } = sample();
  files["one.md"] = "---\ntitle: First\ntags: [JS, false]\n---\n";
  const review = await reviewTags(site, "JS", "js", invoke);
  expect(review.skipped).toEqual(["one.md"]);
  expect(review.changes.map(change => change.path)).toEqual(["guide/two.md"]);
  expect(review.changes[0].after).toEqual(["js", "JavaScript", "Web"]);
  const missing: Invoke = request => request.path === "guide/two.md" ? Promise.reject(Error("missing")) : invoke(request);
  expect((await reviewTags(site, "JS", "js", missing)).skipped).toEqual(["one.md", "guide/two.md"]);
});
