import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, setupBlogApp, type Invoke, type Request, type Site } from "./index";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function fixture(framework: "astro" | "hugo" = "astro") {
  setLocale("en");
  const site: Site = {
    root: "sample-workbench", framework, collectionGuard: true, collection: framework === "astro" ? "src/content/blog" : "content/posts",
    paths: ["a.md", "b.md"], homepagePicks: false, pendingPush: false, changedPaths: ["a.md"], gitAvailable: true,
    catalog: {
      "a.md": { title: "Atlas", tags: ["ink"], categories: ["Art"], draft: true, pubDate: "2026-01-01" },
      "b.md": { title: "Bridge", tags: ["travel"], categories: ["Places"], recommended: true, pubDate: "2026-03-01" },
    },
  };
  const date = framework === "astro" ? "pubDate" : "date";
  const disk: Record<string, string> = {
    "a.md": "---\ntitle: Atlas\n" + date + ": 2026-01-01\ndraft: true\n---\nInk",
    "b.md": "---\ntitle: Bridge\n" + date + ": 2026-03-01\n---\nRiver",
  };
  const requests: Request[] = [];
  const invoke = vi.fn(async (request: Request) => {
    requests.push(request);
    if (request.action === "list") return site;
    if (request.action === "read") return disk[request.path!];
    if (request.action === "save") {
      expect(request.expected).toBe(disk[request.path!]);
      disk[request.path!] = request.text!;
      return request.text;
    }
    throw Error("Unexpected call " + request.action);
  }) as Invoke;
  return { site, requests, invoke, disk };
}

it.each(["astro", "hugo"] as const)("interprets the reserved tag independently of English display text in %s", async framework => {
  const { site, invoke } = fixture(framework);
  site.catalog!["b.md"].tags = [" 私密 "];
  const view = render(<Blog invoke={invoke} />);
  await view.findByLabelText("Markdown text");
  expect(view.container.querySelector(".brand span")?.textContent).toBe("Blog");
  expect(view.container.querySelector(".editor-foot")?.textContent).toContain("Markdown text");
  expect(view.getByRole("button", { name: "Bridge" }).textContent)
    .toContain(framework === "astro" ? "Private" : "Places");
});

it.each(["astro", "hugo"] as const)("shares the %s library, draft, focus and preview across tools without publishing", async framework => {
  const { invoke, requests } = fixture(framework);
  const view = render(<Blog invoke={invoke} />);
  const button = (name: string) => view.getByRole("button", { name });
  const articles = () => within(view.getByRole("complementary", { name: "Article list" }))
    .getAllByRole("button").filter(el => el.hasAttribute("title")).map(el => el.title);
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  expect(body.value).toBe("River");
  expect(articles()).toEqual(["b.md", "a.md"]);
  fireEvent.change(view.getByLabelText("Sort articles"), { target: { value: "old" } });
  expect(articles()).toEqual(["a.md", "b.md"]);
  fireEvent.click(button("Drafts 1"));
  expect(articles()).toEqual(["a.md"]);
  fireEvent.click(button("Featured 1"));
  expect(articles()).toEqual(["b.md"]);
  fireEvent.click(button("Pending changes 1"));
  expect(articles()).toEqual(["a.md"]);
  fireEvent.click(button("All articles 2"));
  fireEvent.change(view.getByRole("searchbox"), { target: { value: "travel" } });
  expect(articles()).toEqual(["b.md"]);
  fireEvent.click(button("Bridge"));
  fireEvent.change(body, { target: { value: "# Still writing" } });
  fireEvent.click(button("Focus mode"));
  expect(view.queryByRole("searchbox")).toBeNull();
  fireEvent.click(button("Markdown preview"));
  expect(view.getByRole("article").textContent).toContain("Still writing");
  fireEvent.click(button("Publish"));
  expect(view.getByRole("heading", { name: "Publishing" })).toBeTruthy();
  fireEvent.click(button("Back to editor"));
  fireEvent.click(button("Markdown preview"));
  fireEvent.click(button("Article list"));
  expect((view.getByRole("searchbox") as HTMLInputElement).value).toBe("travel");
  expect(body.value).toBe("# Still writing");
  fireEvent.click(button("Images"));
  expect(view.getByText(/This host can check image references/)).toBeTruthy();
  fireEvent.click(button("Back to editor"));
  expect(view.getByText("Unsaved changes")).toBeTruthy();
  expect(requests.map(r => r.action)).toEqual(["list", "read"]);
});

it("refreshes the active saved article after a host sync and blocks sync over an edit or a new draft", async () => {
  const { invoke, site, disk, requests } = fixture();
  const view = render(<Blog invoke={invoke} />);
  const before = () => window.dispatchEvent(new CustomEvent("studio:blog-before-sync", { detail: site.root, cancelable: true }));
  const synced = () => act(() => {
    window.dispatchEvent(new CustomEvent("studio:blog-synced", { detail: { root: site.root, site } }));
  });
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  expect(before()).toBe(true);
  disk["b.md"] += " view";
  synced();
  await waitFor(() => expect(body.value).toBe("River view"));
  fireEvent.change(body, { target: { value: "Unfinished" } });
  expect(before()).toBe(false);
  synced();
  expect(body.value).toBe("Unfinished");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  fireEvent.click(view.getByRole("button", { name: "New article" }));
  await view.findByText("New draft");
  expect((view.getByRole("checkbox", { name: "Draft" }) as HTMLInputElement).checked).toBe(true);
  expect(before()).toBe(false);
  fireEvent.change(body, { target: { value: "My draft" } });
  fireEvent.click(view.getByRole("button", { name: "Version sync" }));
  expect(before()).toBe(false);
  synced();
  fireEvent.click(view.getByRole("button", { name: "Back to editor" }));
  expect(body.value).toBe("My draft");
  expect(requests.map(r => r.action)).toEqual(["list", "read", "read"]);
  view.unmount();
  expect(before()).toBe(true);
});

it("moves the SDK mount, releases shortcuts, restores unsaved text and saves once inside the remounted editor", async () => {
  const { invoke, requests, disk } = fixture();
  const outside = document.createElement("input");
  const first = document.createElement("div");
  const second = document.createElement("div");
  document.body.append(outside, first, second);
  const app = setupBlogApp(invoke);
  const save = (target: Element) => fireEvent.keyDown(target, { key: "s", ctrlKey: true });
  const beforeUnload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  try {
    await act(async () => app.renderContent(first));
    const body = await within(first).findByLabelText("Markdown text");
    fireEvent.change(body, { target: { value: "Durable copy" } });
    await act(async () => app.renderContent(second));
    expect(first.childElementCount).toBe(0);
    expect(within(second).getByLabelText("Markdown text")).toBe(body);
    expect(save(outside)).toBe(true);
    expect(beforeUnload()).toBe(false);
    expect(requests.map(r => r.action)).toEqual(["list", "read"]);
    act(() => app.destroy());
    expect(beforeUnload()).toBe(true);
    expect(second.childElementCount).toBe(0);
    await act(async () => app.renderContent(second));
    const remount = within(second);
    fireEvent.click(await remount.findByText("Restore local copy"));
    const restored = remount.getByLabelText("Markdown text") as HTMLTextAreaElement;
    expect(restored.value).toBe("Durable copy");
    expect(save(restored)).toBe(false);
    await remount.findByText("Article saved locally");
    expect(disk["b.md"]).toContain("Durable copy");
    expect(requests.filter(r => r.action === "save")).toHaveLength(1);
    expect(beforeUnload()).toBe(true);
  } finally {
    act(() => app.destroy());
    first.remove();
    second.remove();
    outside.remove();
  }
});

it("explains a host without a local image directory without attempting an unsupported scan", async () => {
  const { site, invoke, requests } = fixture();
  site.imageUsage = false;
  const view = render(<Blog invoke={invoke} isolated />);
  await view.findByLabelText("Markdown text");
  fireEvent.click(view.getByRole("button", { name: "Images" }));
  expect(view.getByText(/This sample has no local image directory/)).toBeTruthy();
  expect(view.queryByText("Check image references")).toBeNull();
  expect(requests.map(r => r.action)).toEqual(["list", "read"]);
});
