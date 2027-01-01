import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { articleMetadata, type Framework } from "./article";
import { readBlogDraft } from "./blogDraftRecovery";

afterEach(cleanup);

function fixture(framework: Framework, path: string) {
  setLocale("en");
  const root = "C:/fixture/conflict-" + path;
  const site: Site = { root, framework, paths: [path], homepagePicks: false, changedPaths: [], pendingPush: false };
  const original = [
    "\uFEFF---", "title: Old", (framework === "hugo" ? "date" : "pubDate") + ": 2026-01-01",
    "slug: first", "urlSlug: pinned", "permalink: /first/", "url: /first/", "aliases: [/previous/]",
    "custom: keep # note", "tags: [Maps]", "---", "First body", "",
  ].join("\r\n");
  const files = new Map([[path, original]]);
  const saves: {path?: string; expected?: string | null}[] = [];
  const invoke = vi.fn(async request => {
    if (request.action === "list") return { ...site, paths: [...files.keys()] };
    if (request.action === "read") return files.get(request.path);
    if (request.action === "save") {
      saves.push(request);
      if ((files.get(request.path) ?? null) !== request.expected) throw Error("blog_file_changed");
      files.set(request.path, request.text);
      return request.text;
    }
    throw Error("Unexpected action");
  }) as Invoke;
  return { root, files, saves, invoke };
}

it.each([
  ["astro", "notes/first.mdx", "notes/notes-2.mdx"],
  ["hugo", "notes/first.zh-cn.md", "notes/notes-2.zh-cn.md"],
] as const)("keeps both versions and edits the new %s draft after a conflict", async (framework, path, copyPath) => {
  const { root, files, saves, invoke } = fixture(framework, path);
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByTitle(path));
  fireEvent.change(await view.findByLabelText("Title"), { target: { value: "My edit" } });
  fireEvent.click(await view.findByRole("button", { name: "Properties" }));
  fireEvent.change(view.getByLabelText("Tags (comma separated)"), { target: { value: '"City, State", Maps' } });
  expect(view.queryByLabelText("New draft slug")).toBeNull();
  files.set(path, "Another editor's version");
  fireEvent.click(view.getByText("Save article"));
  const slug = await view.findByLabelText("New draft slug");
  const copy = view.getByRole("button", { name: "Save a draft copy" }) as HTMLButtonElement;
  expect(view.getByRole("group", { name: "Save a draft copy" }).contains(copy)).toBe(true);
  for (const name of ["", "..", "../other", "a/b", "foo\\bar", "NUL", "FIRST", "pinned"]) {
    fireEvent.change(slug, { target: { value: name } });
    expect(copy.disabled).toBe(true);
  }
  expect(saves).toHaveLength(1);
  fireEvent.change(slug, { target: { value: "notes-2" } });
  expect(view.getByText(copyPath)).toBeTruthy();
  expect(fireEvent.keyDown(slug, { key: "Enter" })).toBe(false);
  expect(saves).toHaveLength(1);
  fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: "Latest\n![x](a.png)" } });
  fireEvent.click(copy);
  await view.findByText("Draft copy saved locally");
  expect(view.queryByLabelText("New draft slug")).toBeNull();
  expect(view.queryByText("Unsaved changes")).toBeNull();
  expect(files.get(path)).toBe("Another editor's version");
  expect(saves[1]).toMatchObject({ site: root, path: copyPath, expected: null });
  expect(readBlogDraft(root, framework, path)).toBeNull();
  const saved = files.get(copyPath)!;
  expect(saved.startsWith("\uFEFF---\r\n")).toBe(true);
  expect(saved).toContain("custom: keep # note\r\n");
  expect(saved.endsWith("Latest\r\n![x](a.png)")).toBe(true);
  const meta = articleMetadata(saved);
  expect(meta).toMatchObject({ title: "My edit", slug: "notes-2", draft: true, tags: ["City, State", "Maps"] });
  for (const name of ["urlSlug", "url", "permalink", "aliases"]) expect(meta).not.toHaveProperty(name);
  fireEvent.change(view.getByLabelText("Title"), { target: { value: "Next edit" } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  expect(saves[2]).toMatchObject({ path: copyPath, expected: saved });
  expect(files.get(path)).toBe("Another editor's version");
});

it("keeps a recovered draft on a name collision and retries without overwriting either file", async () => {
  const path = "recovered.md";
  const { root, files, saves, invoke } = fixture("astro", path);
  const first = render(<Blog invoke={invoke} />);
  fireEvent.click(await first.findByTitle(path));
  fireEvent.change(await first.findByLabelText("Markdown text"), { target: { value: "Recovered text" } });
  first.unmount();
  files.set(path, files.get(path)!.replace("First body", "New on disk"));
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByTitle(path));
  fireEvent.click(await view.findByText("Restore local copy"));
  const slug = view.getByLabelText("New draft slug");
  files.set("taken.md", "Existing draft");
  fireEvent.change(slug, { target: { value: "taken" } });
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText(/Choose another draft slug/);
  expect(files.get("taken.md")).toBe("Existing draft");
  expect(readBlogDraft(root, "astro", path)?.edit.article.body).toBe("Recovered text");
  fireEvent.change(slug, { target: { value: "新稿" } });
  expect(view.queryByText(/Choose another draft slug/)).toBeNull();
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText("Draft copy saved locally");
  expect(saves.map(s => [s.path, s.expected])).toEqual([["taken.md", null], ["新稿.md", null]]);
  expect(files.get("新稿.md")).toContain("Recovered text");
  expect(files.get(path)).toContain("New on disk");
  expect(readBlogDraft(root, "astro", path)).toBeNull();
});

it("keeps recovery until the copy is written and distinguishes a later refresh failure", async () => {
  const path = "read-only.md";
  const { root, files, invoke } = fixture("astro", path);
  let blocked = true;
  const host = (async request => {
    if (blocked && request.action === "save" && request.path === "retry.md") throw Error("blog_write_failed");
    if (files.has("retry.md") && request.action === "list") throw Error("blog_read_failed");
    return invoke(request);
  }) as Invoke;
  const view = render(<Blog invoke={host} />);
  fireEvent.click(await view.findByTitle(path));
  fireEvent.change(await view.findByLabelText("Markdown text"), { target: { value: "Keep me" } });
  files.set(path, "Different on disk");
  fireEvent.click(view.getByText("Save article"));
  const slug = await view.findByLabelText("New draft slug") as HTMLInputElement;
  fireEvent.change(slug, { target: { value: "retry" } });
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText(/could not be saved/);
  expect(slug.value).toBe("retry");
  expect(readBlogDraft(root, "astro", path)?.edit.article.body).toBe("Keep me");
  blocked = false;
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText(/Draft copy saved locally.*could not be read/);
  expect(files.get("retry.md")).toContain("Keep me");
  expect(files.get(path)).toBe("Different on disk");
  expect(readBlogDraft(root, "astro", path)).toBeNull();
  expect(view.queryByLabelText("New draft slug")).toBeNull();
});
