import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Studio } from "./Studio";
import { Blog, type Invoke, type Request, type Site } from "../../src";
import { articleMetadata, type Framework } from "../../src/article";
import { editor } from "../../src/articleEdit";
import { readBlogDraft, writeBlogDraft } from "../../src/blogDraftRecovery";

beforeEach(() => {
  document.documentElement.lang = "en";
  setLocale("en");
  for (const method of ["showModal", "close"]) {
    Object.defineProperty(HTMLDialogElement.prototype, method, {
      configurable: true, value(this: HTMLDialogElement) { this.open = method === "showModal"; },
    });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

const root = "test-notebook";
const original = "---\ntitle: Notes\nslug: notes\ndate: 2026-01-01\npubDate: 2026-01-01\ntags: [Maps]\naliases: [/notes/]\ncustom: keep\n---\nFirst body\n";
function fixture(framework: Framework, path: string) {
  const collection = framework === "astro" ? "src/content/blog" : "content/posts";
  const site: Site = { root, framework, collection, collectionGuard: true, paths: [],
    homepagePicks: false, changedPaths: [], pendingPush: false };
  const files = new Map([[path, original]]);
  const requests: Request[] = [];
  const host = {
    beforeSave() {},
    async invoke(request: Request) {
      requests.push(request);
      if (request.action === "list") return { ...site, paths: [...files.keys()] };
      if (request.action === "read") return files.get(request.path!);
      if (request.action === "save") {
        host.beforeSave();
        if ((files.get(request.path!) ?? null) !== request.expected) throw Error("blog_file_changed");
        files.set(request.path!, request.text!);
        return request.text;
      }
      throw Error("Unexpected action " + request.action);
    },
  };
  const backup = () => readBlogDraft(root, framework, path, localStorage, collection);
  return { site, files, requests, host, backup, collection };
}

it.each([
  ["embedded", "astro", "notes.mdx", "recovered.mdx"],
  ["standalone", "hugo", "travel/notes.zh-cn.md", "travel/recovered.zh-cn.md"],
] as const)("recovers a missing article in the %s workspace without touching the current editor", async (mode, framework, path, copy) => {
  const { files, host, requests, backup, collection } = fixture(framework, path);
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    Response.json({ data: await host.invoke(JSON.parse(String(init.body))) }));
  const open = () => render(mode === "standalone" ? <Studio /> : <Blog invoke={host.invoke as Invoke} />);
  const first = open();
  fireEvent.click(await first.findByTitle(path));
  fireEvent.change(await first.findByLabelText("Markdown text"), { target: { value: "Unsaved text" } });
  expect(backup()?.edit.article.body).toBe("Unsaved text");
  first.unmount();
  files.delete(path);
  if (mode === "embedded") files.set("renamed.md", original);
  const view = open();
  if (mode === "embedded") {
    fireEvent.click(await view.findByTitle("renamed.md"));
    fireEvent.change(await view.findByLabelText("Title"), { target: { value: "Editing the new file" } });
  } else await view.findByText("No articles yet");
  const review = await view.findByRole("button", { name: /Recover local drafts/ });
  fireEvent.click(review);
  const dialog = within(view.getByRole("dialog"));
  expect(dialog.getByText(path)).toBeTruthy();
  expect(dialog.getByDisplayValue("Unsaved text")).toBeTruthy();
  fireEvent.click(dialog.getByText("Show Markdown for manual backup"));
  expect((dialog.getByRole("textbox", { name: "Markdown with article properties" }) as HTMLTextAreaElement).value).toContain("Unsaved text");
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(backup()).toBeTruthy();
  expect(requests.every(r => r.action === "list" || r.action === "read")).toBe(true);
  fireEvent.click(review);
  fireEvent.change(view.getByLabelText("New draft slug"), { target: { value: "recovered" } });
  expect(view.getByText(copy)).toBeTruthy();
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText("Draft copy saved locally");
  expect(backup()).toBeNull();
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.queryByText(/Recover local drafts/)).toBeNull();
  expect(files.has(path)).toBe(false);
  expect(files.get(copy)).toContain("Unsaved text");
  const meta = articleMetadata(files.get(copy)!);
  expect(meta).toMatchObject({ title: "Notes", slug: "recovered", draft: true, custom: "keep", tags: ["Maps"] });
  expect(meta).not.toHaveProperty("aliases");
  expect(requests.filter(r => !["list", "read"].includes(r.action))).toEqual([
    { action: "save", path: copy, expected: null, site: root, collection, text: files.get(copy) },
  ]);
  if (mode === "embedded") {
    expect(files.get("renamed.md")).toBe(original);
    expect(view.getByDisplayValue("Editing the new file")).toBeTruthy();
    expect(readBlogDraft(root, framework, "renamed.md", localStorage, collection)).toBeTruthy();
  }
});

function missing() {
  const path = "notes.md";
  const fixtureData = fixture("astro", path);
  fixtureData.files.clear();
  const edit = editor(path, original, "astro");
  function write(body: string, session = "window1") {
    edit.article.body = body;
    return writeBlogDraft(root, "astro", edit, session, localStorage, fixtureData.collection);
  }
  return { ...fixtureData, write, path };
}

it("keeps the selected copy through collection changes, name collisions and write failure", async () => {
  const { host, files, backup, site, collection, requests, write, path } = missing();
  write("Keep this");
  const view = render(<Blog invoke={host.invoke as Invoke} />);
  fireEvent.click(await view.findByText(/Recover local drafts/));
  const slug = view.getByLabelText("New draft slug");
  const save = view.getByText("Save a draft copy");
  fireEvent.change(slug, { target: { value: "retry" } });
  site.collection = "src/content/other";
  fireEvent.click(save);
  await view.findByText(/selected site changed/);
  site.collection = collection;
  files.set(path, original);
  fireEvent.click(save);
  await view.findByText(/recovery copy changed/);
  expect(requests.every(r => r.action === "list")).toBe(true);
  files.delete(path);
  files.set("retry.md", "Other file");
  fireEvent.click(save);
  await view.findByText(/Choose another draft slug/);
  expect(files.get("retry.md")).toBe("Other file");
  host.beforeSave = () => { throw Error("blog_write_failed"); };
  fireEvent.change(slug, { target: { value: "free" } });
  expect(view.queryByRole("alert")).toBeNull();
  fireEvent.click(save);
  await view.findByText(/file could not be saved/);
  expect(backup()?.edit.article.body).toBe("Keep this");
  expect(files.has("free.md")).toBe(false);
  host.beforeSave = () => { site.collection = "other"; };
  fireEvent.click(save);
  await view.findByText(/Draft copy saved locally.*selected site changed/);
  expect(backup()).toBeNull();
  expect(files.get("free.md")).toContain("Keep this");
});

it("pins the reviewed text and never retires newer edits or a different window's copy", async () => {
  const { host, requests, write, files } = missing();
  const view = render(<Blog invoke={host.invoke as Invoke} />);
  await view.findByText("No articles yet");
  const key = write("Before");
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key })); });
  fireEvent.click(await view.findByText(/Recover local drafts/));
  fireEvent.change(view.getByLabelText("New draft slug"), { target: { value: "first" } });
  write("After");
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key })); });
  fireEvent.click(view.getByText("Show Markdown for manual backup"));
  expect(view.getByDisplayValue(/Before/)).toBeTruthy();
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText(/recovery copy changed/);
  expect(requests.every(r => r.action === "list")).toBe(true);
  const second = write("Other copy", "window2");
  const older = JSON.parse(localStorage.getItem(second)!);
  localStorage.setItem(second, JSON.stringify({ ...older, changedAt: 1 }));
  fireEvent(view.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  fireEvent.click(await view.findByText(/Recover local drafts.*2/));
  const select = view.getByLabelText("Local copies") as HTMLSelectElement;
  fireEvent.change(view.getByLabelText("New draft slug"), { target: { value: "first" } });
  fireEvent.change(select, { target: { value: "1" } });
  expect((view.getByLabelText("New draft slug") as HTMLInputElement).value).toBe("");
  expect(view.getByDisplayValue("Other copy")).toBeTruthy();
  fireEvent.change(select, { target: { value: "0" } });
  expect(view.getByDisplayValue("After")).toBeTruthy();
  host.beforeSave = () => { write("Even newer"); };
  fireEvent.change(view.getByLabelText("New draft slug"), { target: { value: "second" } });
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText("Draft copy saved locally");
  expect(files.get("second.md")).toContain("After");
  expect(localStorage.getItem(key)).toContain("Even newer");
  expect(localStorage.getItem(second)).toContain("Other copy");
  await waitFor(() => expect(view.getByText(/Recover local drafts.*2/)).toBeTruthy());
});
