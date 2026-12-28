import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { readBlogDraft } from "./blogDraftRecovery";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const original = "---\ntitle: Story\npubDate: 2026-01-01\n---\nOriginal";
function fixture(name: string): Site {
  setLocale("en");
  return {
    root: "C:/fixture/" + name, framework: "astro", paths: ["story.md", "other.md"],
    homepagePicks: false, changedPaths: [], pendingPush: false,
  };
}

it("keeps the editor bound to the saved site if another site becomes current during refresh", async () => {
  const first = fixture("saved");
  const other = fixture("elsewhere");
  let selected = first;
  const saves: string[] = [];
  const invoke = vi.fn(async request => {
    if (request.action === "list") return selected;
    if (request.action === "read") return original;
    if (request.action === "save") {
      saves.push(request.site);
      selected = other;
      return request.text;
    }
    throw Error("Unexpected action");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("story.md"));
  const body = await view.findByLabelText("Markdown text");
  for (const text of ["First edit", "Second edit"]) {
    fireEvent.change(body, { target: { value: text } });
    fireEvent.click(view.getByText("Save article"));
    await view.findByText(/Article saved locally/);
  }
  expect(saves).toEqual([first.root, first.root]);
  expect(view.getByText(/Article saved locally/).textContent).toContain("The selected site changed");
  expect(view.getByTitle(first.root!)).toBeTruthy();
});

it("does not adopt a different site's articles from a mismatched background sync result", async () => {
  const site = { ...fixture("listening"), gitAvailable: true };
  const other = { ...fixture("different"), paths: ["unexpected.md"] };
  const view = render(<Blog invoke={vi.fn(async () => site) as Invoke} />);
  await view.findByText("story.md");
  const sync = (next: Site) => act(() => {
    window.dispatchEvent(new CustomEvent("studio:blog-synced", { detail: { root: site.root, site: next } }));
  });
  sync(other);
  expect(view.queryByText("unexpected.md")).toBeNull();
  sync({ ...site, paths: ["current.md"] });
  expect(await view.findByText("current.md")).toBeTruthy();
  fireEvent.click(view.getByText("New article"));
  await view.findByLabelText("Title");
  sync({ ...site, paths: ["later.md"] });
  expect(view.queryByText("later.md")).toBeNull();
});

it.each([
  { root: "C:/fixture/unrelated" },
  { framework: "astro" as const, collection: "src/content/blog" },
  { collection: "content/blog" },
])("keeps the open article when a pull responds with a different site or collection %o", async mismatch => {
  const site: Site = { ...fixture("pull"), gitAvailable: true, framework: "hugo", collection: "content/posts" };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return original;
    if (request.action === "pull") return { ...site, ...mismatch, paths: ["unexpected.md"] };
    throw Error("Unexpected action");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("story.md"));
  await view.findByLabelText("Markdown text");
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(view.getByText("Pull changes"));
  await view.findByText("The selected site changed. Open the folder again.");
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  expect(view.queryByText("unexpected.md")).toBeNull();
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("Original");
});

it("keeps the original recovery session when another article cannot be parsed", async () => {
  const site = fixture("invalid-next");
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return request.path === "story.md" ? original : "no front matter";
    if (request.action === "save") return request.text;
    throw Error("Unexpected action");
  }) as Invoke;
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("story.md"));
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "Keep my story" } });
  fireEvent.click(view.getByText("other.md"));
  await view.findByText("Invalid article frontmatter");
  expect(body.value).toBe("Keep my story");
  expect(readBlogDraft(site.root!, "astro", "story.md")?.edit.article.body).toBe(body.value);
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  expect(readBlogDraft(site.root!, "astro", "story.md")).toBeNull();
});

it("retires only the discarded edit after successful navigation", async () => {
  const site = fixture("discard");
  const invoke = vi.fn(async request => request.action === "list" ? site : original) as Invoke;
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("story.md"));
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "Discard this edit" } });
  const other = view.getByRole("button", { name: "other.md" }) as HTMLButtonElement;
  fireEvent.click(other);
  await waitFor(() => expect(other.disabled).toBe(false));
  expect(readBlogDraft(site.root!, "astro", "story.md")?.edit.article.body).toBe(body.value);
  fireEvent.click(other);
  await waitFor(() => expect(other.getAttribute("aria-current")).toBe("page"));
  fireEvent.click(view.getByText("story.md"));
  await view.findByRole("button", { name: "story.md", current: "page" });
  expect(body.value).toBe("Original");
  expect(view.queryByText("Restore local copy")).toBeNull();
  expect(readBlogDraft(site.root!, "astro", "story.md")).toBeNull();
});

it("does not discard a draft if the picker returns no folder", async () => {
  const site = fixture("no-selection");
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "choose") return { ...site, root: null, paths: [] };
    if (request.action === "read") return original;
    throw Error("Unexpected action");
  }) as Invoke;
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("story.md"));
  fireEvent.change(await view.findByLabelText("Markdown text"), { target: { value: "Still here" } });
  const choose = view.getByRole("button", { name: "Choose blog folder" }) as HTMLButtonElement;
  fireEvent.click(choose);
  await waitFor(() => expect(choose.disabled).toBe(false));
  expect(readBlogDraft(site.root!, "astro", "story.md")?.edit.article.body).toBe("Still here");
  expect(view.getByText("Unsaved changes")).toBeTruthy();
});

it("clears the previous site filter and editor when explicitly changing folders", async () => {
  const first = fixture("filter");
  const other = { ...fixture("new-folder"), paths: ["unrelated.md"] };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return first;
    if (request.action === "choose") return other;
    if (request.action === "read") return original;
    throw Error("Unexpected action");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("story.md"));
  await view.findByLabelText("Markdown text");
  fireEvent.change(view.getByRole("searchbox"), { target: { value: "story" } });
  fireEvent.click(view.getByRole("button", { name: "Choose blog folder" }));
  await view.findByTitle(other.root!);
  expect((view.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  expect(view.getByText("unrelated.md")).toBeTruthy();
  expect(view.queryByLabelText("Markdown text")).toBeNull();
});
