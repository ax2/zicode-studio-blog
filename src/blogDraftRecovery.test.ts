import { afterEach, expect, it } from "vitest";
import { editor } from "./articleEdit";
import { missingBlogDrafts, readBlogDraft, writeBlogDraft } from "./blogDraftRecovery";

const root = 'C:/example/site';
const collection = "content/posts";
const original = "---\ntitle: Field notes\ndate: 2026-01-01\n---\nWalk\n";
const copy = editor("walk.zh-cn.md", original, "hugo");
afterEach(() => localStorage.clear());

it("only discovers missing files for this site, framework and collection, regardless of search results", () => {
  writeBlogDraft(root + "-2", "hugo", copy, "other-site", localStorage, collection);
  writeBlogDraft(root, "astro", copy, "other-framework", localStorage, collection);
  writeBlogDraft(root, "hugo", copy, "other-folder", localStorage, "content/blog");
  writeBlogDraft(root, "hugo", editor("", null, "hugo"), "new", localStorage, collection);
  const legacy = writeBlogDraft(root, "hugo", copy, "legacy");
  expect(readBlogDraft(root, "hugo", copy.path, localStorage, collection)?.key).toBe(legacy);
  expect(missingBlogDrafts(root, "hugo", [], collection)).toEqual([]);
  const keys = ["one", "two"].map(id => writeBlogDraft(root, "hugo", copy, id, localStorage, collection));
  expect(missingBlogDrafts(root, "hugo", [copy.path], collection)).toEqual([]);
  expect(missingBlogDrafts(root, "hugo", [], collection).map(b => b.key).sort()).toEqual(keys);
});

it("skips corrupt entries, unsafe paths and mismatched keys without masking good copies", () => {
  for (const path of ["../post.md", "C:/site/post.md", "a\\b.md", ".git/post.md", "a/.private.md", "/post.md",
    "a/_index.md", "a/post.mdx", "a//post.md", "a/post.txt", "a/\u202epost.md"]) {
    writeBlogDraft(root, "hugo", { ...copy, path }, "malformed", localStorage, collection);
  }
  const key = writeBlogDraft(root, "hugo", copy, "valid", localStorage, collection);
  const saved = JSON.parse(localStorage.getItem(key)!);
  localStorage.setItem(key + "-damaged", "{");
  localStorage.setItem(key + "-invalid", JSON.stringify({ ...saved, changedAt: "bad" }));
  localStorage.setItem(key + "-other", JSON.stringify({ ...saved, edit: { ...copy, path: "other.md" } }));
  localStorage.setItem(key + "-bad-title", JSON.stringify({ ...saved, edit: { ...copy, article: {} } }));
  expect(missingBlogDrafts(root, "hugo", [], collection).map(b => b.key)).toEqual([key]);
});
