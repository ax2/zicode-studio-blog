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
  fireEvent.click(button("Publish article"));
  expect(button("Save and review")).toBeTruthy();
  fireEvent.click(button("Site publishing"));
  expect(view.getByRole("heading", { name: "Publishing" })).toBeTruthy();
  expect(view.getByRole("heading", { name: "Single article" })).toBeTruthy();
  fireEvent.click(button("Publish article"));
  expect(button("Save and review")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Site publishing" })).toBeNull();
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

it("returns from the filtered list to the current unsaved article without discarding or reloading it", async () => {
  const { invoke, requests } = fixture();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const view = render(<Blog invoke={invoke} />);
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "In progress" } });
  fireEvent.change(view.getByLabelText("Filter by tag"), { target: { value: "travel" } });
  fireEvent.click(view.getByRole("button", { name: "Article list" }));
  expect((view.getByLabelText("Filter by tag") as HTMLSelectElement).value).toBe("travel");
  fireEvent.click(view.getByRole("button", { name: "Bridge" }));
  expect(body.value).toBe("In progress");
  expect(confirm).not.toHaveBeenCalled();
  expect(requests.map(r => r.action)).toEqual(["list", "read"]);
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
    await waitFor(() => expect(beforeUnload()).toBe(true));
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

it.each(["astro", "hugo"] as const)("uses only selected %s images for this site, and releases them on exit", async framework => {
  const { site, disk, invoke, requests } = fixture(framework);
  const folder = framework === "astro" ? "public" : "static";
  disk["b.md"] = disk["b.md"].replace("---\nRiver", "heroImage: /heroes/blue.jpg\n---\nRiver\n![Boat](/images/boat%20one.png)");
  const create = vi.fn((file: File) => "blob:" + file.name);
  const revoke = vi.fn();
  class TestURL extends URL {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  }
  vi.stubGlobal("URL", TestURL);
  try {
    const view = render(<Blog invoke={invoke} />);
    const input = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
    const picker = view.container.querySelector("input[webkitdirectory]")!;
    function file(path: string) {
      return Object.assign(new File(["test"], path.split("/").pop()!), { webkitRelativePath: path });
    }
    expect(view.getByText("Select " + folder + " for image previews")).toBeTruthy();
    fireEvent.change(picker, { target: { files: [file("wrong/heroes/blue.jpg")] } });
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(picker, { target: { files: [
      file(folder + "/heroes/blue.jpg"), file(folder + "/images/boat one.png"),
      file(folder + "/private/unknown.png"), file(folder + "/images/unreferenced.jpg"),
    ] } });
    expect((await view.findByAltText("Article cover")).getAttribute("src")).toBe("blob:blue.jpg");
    expect(view.getByRole("button", { name: "Update cover" }).tagName).toBe("BUTTON");
    expect(view.getByAltText("Boat").getAttribute("src")).toBe("blob:boat one.png");
    fireEvent.click(view.getByRole("button", { name: "Hide title and properties" }));
    expect(view.queryByRole("textbox", { name: "Title" })).toBeNull();
    expect(view.getByLabelText("Markdown text")).toBe(input);
    fireEvent.click(view.getByRole("button", { name: "Markdown preview" }));
    expect(within(view.getByRole("article")).getByAltText("Article cover")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Update cover" })).toBeNull();
    expect(within(view.getByRole("article")).getByAltText("Boat")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Markdown preview" }));
    fireEvent.click(view.getByRole("button", { name: "Show title and properties" }));
    expect(view.getByLabelText("Title")).toBeTruthy();
    expect(requests.map(r => r.action)).toEqual(["list", "read"]);
    expect(site.root).toBe("sample-workbench");
    view.unmount();
    expect(create.mock.calls.every(([file]) => ["blue.jpg", "boat one.png"].includes(file.name))).toBe(true);
    expect(revoke.mock.calls.length).toBe(create.mock.calls.length);
  } finally { vi.unstubAllGlobals(); }
});

it("combines exact term filters, separates pinned and featured, and saves quoted terms and flags together", async () => {
  const { site, invoke, disk, requests } = fixture();
  site.catalog!["a.md"].tags = ["Travel, USA"];
  site.catalog!["a.md"].pinned = true;
  site.catalog!["b.md"].tags = ["Travel"];
  const view = render(<Blog invoke={invoke} />);
  await view.findByLabelText("Markdown text");
  const click = (name: string) => fireEvent.click(view.getByRole("button", { name }));
  const change = (name: string, value: string) => fireEvent.change(view.getByLabelText(name), { target: { value } });
  click("Pinned posts 1");
  expect(view.queryByText("Bridge")).toBeNull();
  click("Featured 1");
  expect(view.queryByText("Atlas")).toBeNull();
  click("All articles 2");
  change("Filter by tag", "Travel");
  expect(view.queryByText("Atlas")).toBeNull();
  change("Filter by category", "Art");
  expect(view.getByText("No matching articles")).toBeTruthy();
  click("Clear filters");
  expect(view.getByText("Atlas")).toBeTruthy();
  click("Properties");
  change("Add existing tag", "Travel, USA");
  change("Add existing category", "Art");
  fireEvent.click(view.getByLabelText("Pin article"));
  fireEvent.click(view.getByLabelText("Recommend article"));
  expect(requests.find(r => r.action === "save")).toBeUndefined();
  click("Save article");
  await waitFor(() => expect(disk["b.md"]).toContain("pinned: true"));
  expect(disk["b.md"]).toContain("recommended: true");
  expect(disk["b.md"]).toContain("Travel, USA");
  expect(disk["b.md"]).toContain("Art");
  expect(requests.filter(r => r.action === "save")).toHaveLength(1);
});

function articleHost() {
  const f = fixture();
  Object.assign(f.site, { github: true, repository: "sample/blog", branch: "main" });
  const plan = { reviewId: "only-b", paths: ["b.md", "@asset/public/images/river.png"], deletions: [] as string[] };
  const invoke = (async (r: Request) => {
    if (r.action !== "preview" && r.action !== "push") return f.invoke(r);
    f.requests.push(r);
    if (r.action === "preview") return plan;
    if (f.site.pendingPush) throw Error("blog_git_push_failed");
    return f.site;
  }) as Invoke;
  return { ...f, plan, invoke };
}

it("saves an edited draft on request and pushes only the approved article and images", async () => {
  const { invoke, requests, disk, site, plan } = articleHost();
  disk["b.md"] = disk["b.md"].replace("title:", "draft: true\ntitle:");
  const view = render(<Blog invoke={invoke} />);
  fireEvent.change(await view.findByLabelText("Markdown text"), { target: { value: "Updated" } });
  fireEvent.click(view.getByText("Publish article"));
  expect(requests.map(r => r.action)).toEqual(["list", "read"]);
  fireEvent.click(view.getByText("Clear draft, save and review"));
  const confirm = await view.findByText("Confirm push to GitHub");
  expect(disk["b.md"]).toContain("Updated");
  expect(disk["b.md"]).not.toContain("draft: true");
  expect(view.getByText("sample/blog · main")).toBeTruthy();
  expect(view.getByText("public/images/river.png")).toBeTruthy();
  expect(requests.filter(r => r.action === "preview")).toEqual([{ action: "preview", site: site.root, paths: ["b.md"] }]);
  expect(requests.some(r => r.action === "push")).toBe(false);
  fireEvent.click(confirm);
  await view.findByText("Pushed to GitHub. Deployment has not been verified.");
  expect(requests.filter(r => r.action === "push")).toEqual([{
    action: "push", site: site.root, owners: ["b.md"], paths: plan.paths, deletions: [], confirmationId: plan.reviewId,
  }]);
});

it("checks the article again before confirmation and retires a review after another edit", async () => {
  const { invoke, requests, disk } = articleHost();
  const view = render(<Blog invoke={invoke} />);
  const body = await view.findByLabelText("Markdown text");
  fireEvent.click(view.getByText("Publish article"));
  const confirm = await view.findByText("Confirm push to GitHub");
  disk["b.md"] += " external";
  fireEvent.click(confirm);
  await view.findAllByText("The article changed on disk. Reopen it before saving.");
  await waitFor(() => expect(view.queryByText("Confirm push to GitHub")).toBeNull());
  fireEvent.change(body, { target: { value: "My draft" } });
  expect(view.getByText("Save and review")).toBeTruthy();
  expect(requests.some(r => r.action === "save" || r.action === "push")).toBe(false);
});

it("routes a failed push with a pending commit to Version sync without another submission", async () => {
  const { invoke, site, requests } = articleHost();
  const view = render(<Blog invoke={invoke} />);
  await view.findByLabelText("Markdown text");
  fireEvent.click(view.getByText("Publish article"));
  const confirm = await view.findByText("Confirm push to GitHub");
  site.pendingPush = true;
  fireEvent.click(confirm);
  await view.findByText(/A commit is waiting/);
  expect(view.queryByText("Confirm push to GitHub")).toBeNull();
  fireEvent.click(view.getByText("Open Version sync"));
  expect(view.getByText("Retry push")).toBeTruthy();
  expect(requests.filter(r => r.action === "push")).toHaveLength(1);
});

it.each(["private", "offline", "isolated", "folder", "future", "staged"])("does not start a review for a %s article or workspace", async mode => {
  const { site, disk, invoke, requests } = articleHost();
  if (mode === "private") disk["b.md"] = disk["b.md"].replace("title:", "tags: [私密]\ntitle:");
  if (mode === "offline") site.catalog!["b.md"].offline = true;
  if (mode === "future") disk["b.md"] = disk["b.md"].replace("2026", "2099");
  if (mode === "folder") Object.assign(site, { gitAvailable: false, standalone: true, github: false });
  if (mode === "staged") site.staged = true;
  const view = render(<Blog invoke={invoke} isolated={mode === "isolated"} />);
  await view.findByLabelText("Markdown text");
  fireEvent.click(view.getByText("Publish article"));
  if (mode === "folder") expect(view.getByText(/Start-StudioBlog-GitHub.cmd/)).toBeTruthy();
  expect(requests.map(r => r.action)).toEqual(["list", "read"]);
});

it.each(["deletion", "another article"])("never auto-approves a plan with %s", async mode => {
  const { invoke, plan } = articleHost();
  if (mode === "deletion") plan.deletions.push(plan.paths[1]);
  else plan.paths.push("a.md");
  const view = render(<Blog invoke={invoke} />);
  await view.findByLabelText("Markdown text");
  fireEvent.click(view.getByText("Publish article"));
  await view.findByText("Review deletions or other files in Version sync.");
  expect(view.queryByText("Confirm push to GitHub")).toBeNull();
});

it.each(["blog_folder_write_denied", "blog_disk_full", "blog_write_failed", "blog_file_busy", "blog_replace_denied", "blog_file_readonly"])("preserves edits and offers a draft copy after %s", async code => {
  const { invoke, disk } = fixture();
  const host = (async (r: Request) => {
    if (r.action === "save" && r.path === "b.md") throw Error(code);
    if (r.action === "save" && r.expected === null) {
      disk[r.path!] = r.text!;
      return r.text;
    }
    return invoke(r);
  }) as Invoke;
  const view = render(<Blog invoke={host} />);
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "Protected work" } });
  fireEvent.click(view.getByText("Save article"));
  fireEvent.change(await view.findByLabelText("New draft slug"), { target: { value: "backup" } });
  expect(body.value).toBe("Protected work");
  fireEvent.click(view.getByText("Show Markdown for manual backup"));
  const backup = view.getByLabelText("Markdown with article properties") as HTMLTextAreaElement;
  expect(backup.value).toContain("title: Bridge");
  expect(backup.value).toContain("Protected work");
  fireEvent.click(view.getByText("Save a draft copy"));
  await view.findByText("Draft copy saved locally");
  expect(disk["backup.md"]).toContain("Protected work");
  expect(disk["b.md"]).not.toContain("Protected work");
});

it("waits for a generated file before offering folder access, and restores it on read failure", async () => {
  const { site, disk, invoke } = fixture();
  site.generatedImages = true;
  const image = "/uploads/" + "c".repeat(64) + ".png";
  disk["b.md"] += "\n\n![River](" + image + ")";
  let rejectRead!: () => void;
  const pending = new Promise<string>((_, reject) => { rejectRead = () => reject(Error("missing")); });
  const read = vi.fn(() => pending);
  const bridge = ((r: Request) => r.action === "readGeneratedImage" ? read() : invoke(r)) as Invoke;
  const view = render(<Blog invoke={bridge} />);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(view.queryByText("Select public for image previews")).toBeNull();
  rejectRead();
  await view.findByText("Select public for image previews");
  fireEvent.click(view.getByRole("button", { name: "Atlas" }));
  await waitFor(() => expect(view.queryByText("Select public for image previews")).toBeNull());
});

it("unpublishes only the selected article, preserves the body and checks again before pushing", async () => {
  const { invoke, requests, disk, plan } = articleHost();
  plan.paths = ["b.md"];
  const other = disk["a.md"];
  const view = render(<Blog invoke={invoke} />);
  fireEvent.change(await view.findByLabelText("Markdown text"), { target: { value: "Keep these edits" } });
  fireEvent.click(view.getByText("Publish article"));
  fireEvent.click(view.getByText("Unpublish article"));
  expect(requests.some(r => r.action === "save")).toBe(false);
  fireEvent.click(view.getByText("Save as draft and review"));
  const confirm = await view.findByText("Confirm draft push to GitHub");
  expect(disk["b.md"]).toContain("draft: true");
  expect(disk["b.md"]).toContain("Keep these edits");
  expect(disk["a.md"]).toBe(other);
  expect(requests.some(r => r.action === "push")).toBe(false);
  fireEvent.click(confirm);
  await view.findByText("Draft pushed. Rebuild and approve this removal before checking the live page.");
  expect(requests.filter(r => r.action === "push")).toMatchObject([
    { owners: ["b.md"], paths: ["b.md"], deletions: [], confirmationId: "only-b" },
  ]);
});

it("never bundles a changed image into an unpublish request", async () => {
  const { invoke, requests } = articleHost();
  const view = render(<Blog invoke={invoke} />);
  await view.findByLabelText("Markdown text");
  fireEvent.click(view.getByText("Publish article"));
  fireEvent.click(view.getByText("Unpublish article"));
  fireEvent.click(view.getByText("Save as draft and review"));
  await view.findByText(/Unpublishing requires an article-only change/);
  expect(view.queryByText("Confirm draft push to GitHub")).toBeNull();
  expect(requests.some(r => r.action === "push")).toBe(false);
});
