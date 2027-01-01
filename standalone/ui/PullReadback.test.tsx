import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Site, type Request, type Invoke } from "../../src";
import { editor } from "../../src/articleEdit";
import { writeBlogDraft } from "../../src/blogDraftRecovery";
import { Studio } from "./Studio";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function setup(mode: "standalone" | "embedded", withBackup = false) {
  document.documentElement.lang = "en";
  setLocale("en");
  const standalone = mode === "standalone";
  const path = "walk.md";
  const site: Site = {
    root: "river", framework: standalone ? "hugo" : "astro",
    collection: standalone ? "content/posts" : "src/content/blog", collectionGuard: true,
    standalone, localReplica: standalone, paths: [path], homepagePicks: false,
    changedPaths: [], gitAvailable: true, pendingPush: false,
  };
  const requests: Request[] = [];
  const file = (body: string) => "---\ntitle: Walk\npubDate: 2026-01-01\ndate: 2026-01-01\n---\n" + body;
  const disk = { text: file("Before"), error: "", pullError: "", site };
  if (withBackup) {
    const draft = editor(path, disk.text, site.framework!);
    draft.article.body = "Unfinished on this machine";
    writeBlogDraft(site.root!, site.framework!, draft, "other-session", localStorage, site.collection);
  }
  const invoke = async (r: Request) => {
    requests.push(r);
    if (r.action === "listSchedules") return [];
    if (r.action === "list") return { ...disk.site };
    if (r.action === "pull") {
      if (disk.pullError) throw Error(disk.pullError);
      return { ...disk.site };
    }
    if (r.action === "read") {
      if (disk.error) throw Error(disk.error);
      return disk.text;
    }
    if (r.action === "save") return r.text;
    if (r.action === "releaseReview") return {
      repository: "example/river", branch: "main", commit: "a".repeat(40), workflows: ["previous.yml"],
    };
    throw Error("Unexpected action " + r.action);
  };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    try { return Response.json({ data: await invoke(JSON.parse(String(init.body))) }); }
    catch (reason) { return Response.json({ error: (reason as Error).message }); }
  });
  const view = render(standalone ? <Studio /> : <Blog invoke={invoke as Invoke} />);
  const click = async (name: string) => {
    const button = await view.findByRole("button", { name });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
  };
  fireEvent.click(await view.findByTitle(path));
  await view.findByLabelText("Markdown text");
  disk.text = file("From the other checkout");
  const pull = () => click(standalone ? "Pull from replica" : "Pull changes");
  return { view, disk, requests, site, path, click, pull };
}

for (const mode of ["standalone", "embedded"] as const) {
  it(mode + " protects a new article before the first keystroke and after typing", async () => {
    const { view, requests, click } = await setup(mode);
    await click("New article");
    await view.findByText("New draft");
    for (const text of ["", "Not saved yet"]) {
      if (text) fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: text } });
      await click("Version sync");
      const pull = view.getByRole("button", { name: mode === "standalone" ? "Pull from replica" : "Pull changes" });
      expect(pull.hasAttribute("disabled")).toBe(true);
      expect(view.getByText("Save the current article before syncing.")).toBeTruthy();
      await click("Back to editor");
      expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe(text);
    }
    expect(requests.some(r => r.action === "pull")).toBe(false);
  });

  it(mode + " continues in the same preview and saves against the pulled revision", async () => {
    const { view, disk, requests, click, pull } = await setup(mode);
    await click("Markdown preview");
    await click("Version sync");
    await pull();
    await view.findByText(mode === "standalone" ? "Pulled from the local replica." : "Pulled latest articles");
    await click("Back to editor");
    await view.findByText("From the other checkout", { selector: "p" });
    await click("Markdown preview");
    fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: "Continuing" } });
    await click("Save article");
    await view.findByText("Article saved locally");
    expect(requests.filter(r => r.action === "save")).toMatchObject([{ expected: disk.text, path: "walk.md" }]);
  });

  it(mode + " retires stale text and retries the local read without pulling again", async () => {
    const { view, disk, requests, site, click, pull } = await setup(mode);
    await click("Version sync");
    if (mode === "embedded") {
      fireEvent.click(view.getByText("Publish with GitHub Actions"));
      await click("Verify pushed commit");
      await view.findByText("previous.yml");
    }
    disk.error = "blog_read_failed";
    await pull();
    const retry = "Retry local refresh";
    await view.findByRole("button", { name: retry });
    expect(view.queryByLabelText("Markdown text")).toBeNull();
    expect(view.queryByText("Verify pushed commit")).toBeNull();
    const offset = requests.length;
    disk.site = { ...site, collection: "other" };
    disk.error = "";
    await click(retry);
    await view.findByText("The selected site changed. Open the folder again.");
    expect(requests.slice(offset).map(r => r.action)).toEqual(["list"]);
    disk.site = site;
    await click(retry);
    await view.findByText("Local articles refreshed");
    expect(view.queryByText("previous.yml")).toBeNull();
    await click("Back to editor");
    expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("From the other checkout");
    expect(requests.slice(offset).map(r => r.action)).toEqual(["list", "list", "read"]);
    expect(requests.at(-1)).toMatchObject({ site: "river", path: "walk.md", collection: site.collection });
    expect(requests.filter(r => r.action === "pull")).toHaveLength(1);
  });
}

it("recovers a completed pull whose listing failed, including a removed article", async () => {
  const { view, disk, requests, site, click, pull } = await setup("standalone", true);
  expect(view.getByText("Restore local copy")).toBeTruthy();
  await click("Version sync");
  disk.pullError = "blog_git_pulled_refresh";
  await pull();
  await view.findByRole("button", { name: "Retry local refresh" });
  disk.site = { ...site, paths: ["different.md"] };
  await click("Retry local refresh");
  await view.findByText("Local articles refreshed");
  await click("Back to editor");
  expect(view.queryByLabelText("Markdown text")).toBeNull();
  expect(view.getByTitle("different.md")).toBeTruthy();
  expect(view.getByRole("button", { name: /Recover local drafts \(1\)/ })).toBeTruthy();
  expect(requests.filter(r => r.action === "read")).toHaveLength(1);
});

it("blocks a second background sync after invalid pulled frontmatter and lets the author open another file", async () => {
  const { view, disk, site, requests } = await setup("embedded");
  disk.text = "invalid";
  const before = () => window.dispatchEvent(new CustomEvent("studio:blog-before-sync", { detail: site.root, cancelable: true }));
  act(() => { window.dispatchEvent(new CustomEvent("studio:blog-synced", { detail: {
    root: site.root, site: { ...site, paths: ["walk.md", "different.md"] },
  } })); });
  await view.findByRole("button", { name: "Retry local refresh" });
  expect(before()).toBe(false);
  disk.text = "---\ntitle: Other\npubDate: 2026-01-01\n---\nAnother story";
  fireEvent.click(view.getByTitle("different.md"));
  await view.findByLabelText("Markdown text");
  expect(view.queryByText("Retry local refresh")).toBeNull();
  expect(before()).toBe(true);
  expect(requests.at(-1)?.path).toBe("different.md");
});
