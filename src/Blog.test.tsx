import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { articleMetadata } from "./article";

afterEach(cleanup);

it("keeps a new article editable after an invalid publication date and saves the correction once", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/dates", framework: "astro", paths: [], changedPaths: [],
    pendingPush: false, homepagePicks: false };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "save") return request.text;
    throw Error("Unexpected action");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("New article"));
  fireEvent.change(await view.findByLabelText("Title"), { target: { value: "Leap" } });
  fireEvent.change(view.getByLabelText("Article slug"), { target: { value: "leap" } });
  fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: "Keep this text." } });
  const date = view.getByLabelText("Publication date");
  fireEvent.change(date, { target: { value: "2026-02-29" } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Invalid publication date");
  expect(vi.mocked(invoke).mock.calls.map(([r]) => r.action)).toEqual(["list"]);
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("Keep this text.");
  fireEvent.change(date, { target: { value: "2028-02-29" } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  const calls = vi.mocked(invoke).mock.calls.map(([request]) => request);
  expect(calls.map(r => r.action)).toEqual(["list", "save", "list"]);
  expect(calls[1].text).toContain("pubDate: 2028-02-29");
  expect(calls[1].text).toContain("Keep this text.");
});

it.each(["astro", "hugo"] as const)("keeps %s article metadata, Git changes and deployments distinct", async framework => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/blog", framework, paths: ["article.md", "other.md"],
    catalog: {
      "article.md": { title: "Article", categories: [], tags: [], draft: true, pinned: true, offline: true, recommended: true },
      "other.md": { title: "Other article", categories: [], tags: [] },
    },
    changedPaths: ["article.md"], localCommitPaths: ["article.md"], upstreamChangedPaths: ["article.md"],
    pendingPush: false, homepagePicks: false,
  };
  const view = render(<Blog invoke={vi.fn(async () => site) as Invoke} />);
  const row = await view.findByRole("button", { name: "Article" });
  expect(within(row).getAllByRole("img").map(icon => icon.getAttribute("aria-label")).sort()).toEqual([
    "Draft article", "Local article changes", "Local article commits awaiting push", "Article changed in last fetched upstream",
    "Pinned article", "Recommended article", "Article marked offline in source", "Article deployment unknown",
  ].sort());
  const other = view.getByRole("button", { name: "Other article" });
  expect(within(other).getAllByRole("img").map(icon => icon.getAttribute("aria-label"))).toEqual(["Article deployment unknown"]);
});

it.each(["astro", "hugo"] as const)("builds a reviewed preview of the unsaved %s article and keeps separate publishing output", async framework => {
  setLocale("en");
  const root = "C:/fixture/site";
  const engine = framework === "astro" ? "Astro" : "Hugo";
  const source = "---\ntitle: First\nslug: first\npubDate: 2025-01-01\ndate: 2025-01-01\ntags: ['Paris, France']\ndraft: true\n---\nOriginal";
  let building = false;
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list":
        return { root, framework, paths: ["first.md"], localPublishing: true, homepagePicks: false,
          changedPaths: [], pendingPush: false, defaultHomepage: { path: "index.html", status: "missing" },
        };
      case "read": return source;
      case `${framework}BuildStatus`:
        return building
          ? { state: "completed", buildId: "publishable-id", previewBuildId: "preview-id", previewOnly: true }
          : { state: "idle", buildId: "publishable-id" };
      case `prepare${engine}Build`:
        return { id: "review-id", engine, executable: "fixture", source: root, configName: "fixture",
          files: ["first.md"], previewArticle: "first.md" };
      case `start${engine}Build`:
        building = true;
        return { id: "run", state: "running", buildId: "publishable-id", previewOnly: true };
      case "openBlogSitePreview": return "http://127.0.0.1:49342/";
      case "closeBlogSitePreview": return null;
      case "prepareLocalPublish": return null;
      default: throw Error("unexpected action");
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "first.md" }));
  const draft = (await view.findByRole("textbox", { name: "Markdown text" })) as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: "Unsaved article body" } });
  fireEvent.click(await view.findByRole("button", { name: "Properties" }));
  const tags = view.getByLabelText("Tags (comma separated)") as HTMLInputElement;
  fireEvent.change(tags, { target: { value: tags.value + ", Maps" } });
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByRole("button", { name: "Review current article for site preview" }));
  const confirm = await view.findByRole("button", { name: "Confirm preview build" });
  const prepare = invoke.mock.calls.find(([request]) => request.action === `prepare${engine}Build`)?.[0];
  expect(prepare).toMatchObject({ path: "first.md", expected: source, previewDraft: true });
  expect(prepare?.text).toContain("draft: false");
  expect(prepare?.text).toContain("Unsaved article body");
  expect(articleMetadata(prepare.text).tags).toEqual(["Paris, France", "Maps"]);
  expect(invoke.mock.calls.some(([request]) => request.action === `start${engine}Build`)).toBe(false);
  fireEvent.click(confirm);
  await view.findByText("Site preview build is ready");
  expect(invoke).toHaveBeenCalledWith({ action: `start${engine}Build`, site: root, confirmationId: "review-id" });
  fireEvent.click(view.getByRole("button", { name: "Site preview" }));
  await view.findByTitle("Site preview");
  expect(invoke).toHaveBeenCalledWith({ action: "openBlogSitePreview", site: root, buildId: "preview-id" });
  fireEvent.click(view.getByRole("button", { name: "Return to article editor" }));
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  expect(draft.value).toBe("Unsaved article body");
  expect(invoke.mock.calls.some(([request]) => ["save", "prepareLocalPublish", "confirmLocalPublish"].includes(request.action))).toBe(false);
});


it.each(["astro", "hugo"] as const)("previews the %s site separately and restores the article draft", async framework => {
  setLocale("en");
  const url = "http://127.0.0.1:49342/";
  const root = "C:/fixture/site";
  const site: Site = {
    root, framework, paths: ["first.md"], localPublishing: true,
    homepagePicks: false, changedPaths: [], pendingPush: false,
  };
  const invoke = vi.fn(async (request) => {
    switch (request.action) {
      case "list": return site;
      case "read": return "---\ntitle: First\n---\nOriginal";
      case "openBlogSitePreview": return url;
      case "closeBlogSitePreview": return null;
      default: throw Error("unexpected action");
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "first.md" }));
  const draft = (await view.findByRole("textbox", { name: "Markdown text" })) as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: "Unpublished edit" } });
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByRole("button", { name: "Site preview" }));
  const iframe = await view.findByTitle("Site preview");
  expect(iframe.getAttribute("src")).toBe(url);
  expect(iframe.getAttribute("sandbox")).toBe("allow-same-origin");
  expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(invoke).toHaveBeenCalledWith({ action: "openBlogSitePreview", site: root, buildId: undefined });
  fireEvent.click(view.getByRole("button", { name: "Return to article editor" }));
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  expect(view.queryByTitle("Site preview")).toBeNull();
  expect(draft.value).toBe("Unpublished edit");
  expect(invoke).toHaveBeenCalledWith({ action: "closeBlogSitePreview", text: url });
  expect(invoke.mock.calls.map(([request]) => request.action)).not.toContain("confirmLocalPublish");
});

it("leaves the article visible when site preview fails or returns an unrelated location", async () => {
  setLocale("en");
  const invoke = vi.fn(async request => {
    if (request.action === "list") return {
      root: "C:/fixture/site", paths: [], localPublishing: true,
      homepagePicks: false, changedPaths: [], pendingPush: false,
    };
    if (request.action === "openBlogSitePreview") return "https://unrelated.example/";
    throw Error("unexpected action");
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(await view.findByRole("button", { name: "Site preview" }));
  expect((await view.findByRole("alert")).textContent).toContain("The site preview is unavailable");
  expect(view.queryByTitle("Site preview")).toBeNull();
});


it.each(["astro", "hugo"] as const)("guides site selection and preserves the current site when the selected %s directory is invalid", async framework => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/current-site", paths: ["current.md"], framework,
    homepagePicks: false, changedPaths: [], pendingPush: false,
  };
  let choices = 0;
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action !== "choose") throw Error("unexpected action");
    if (++choices === 1) throw Error("blog_invalid_site");
    return { ...site, root: "C:/fixture/monorepo/actual-site", paths: ["selected.md"] };
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  const button = await view.findByRole("button", { name: "Choose blog folder" });
  fireEvent.click(await view.findByRole("button", { name: "Settings" }));
  const help = view.getByText("Which folder should I choose?");
  fireEvent.click(help);
  expect(help.closest("details")?.open).toBe(true);
  expect(within(help.closest("details")!).getByText(/if the site is inside a Git repository/i)).toBeTruthy();
  expect(view.getByText(/Astro uses astro/)).toBeTruthy();
  expect(view.getByText(/Hugo uses hugo/)).toBeTruthy();
  expect(invoke.mock.calls.filter(([call]) => call.action === "choose")).toHaveLength(0);

  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  fireEvent.click(button);
  await view.findByText(/Select the folder containing the Astro or Hugo configuration/);
  expect(view.getByRole("button", { name: "current.md" })).toBeTruthy();
  fireEvent.click(button);
  expect(await view.findByRole("button", { name: "selected.md" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "current.md" })).toBeNull();
});


it.each([true, false])("explains unavailable Git while keeping local writing available (homepage status: %s)", async hasHomepage => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/astro", paths: [], framework: "astro", homepagePicks: false,
    changedPaths: [], pendingPush: false, gitAvailable: false,
    ...(hasHomepage ? { defaultHomepage: { path: "dist/index.html", status: "missing" as const } } : {}),
  };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    throw Error("unexpected request");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(await view.findByText("Site details"));
  expect(view.getByText("Git sync is unavailable. Check Git and the repository, then reopen this folder. You can still edit articles locally.")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Pull changes" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "New article" }));
  expect(view.getByLabelText("Title")).toBeTruthy();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("keeps the unsaved Astro draft and explains recovery when the file changed externally", async () => {
  setLocale("en");
  const original = "---\ntitle: Original\nslug: original\npubDate: 2024-01-01\ncategory: [Old]\ntags: [old]\ncustom: keep\n---\nOriginal body\n";
  const site: Site = { root:"C:/fixture/astro", paths:["original.md"], framework:"astro", homepagePicks:false, changedPaths:[], pendingPush:false };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return original;
    if (request.action === "save") throw Error("blog_file_changed");
    throw Error("unexpected action");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name:"original.md" }));
  fireEvent.change(await view.findByLabelText("Title"), { target:{value:"My unsaved title"} });
  fireEvent.click(await view.findByRole("button", { name: "Properties" }));
  fireEvent.change(view.getByLabelText("Categories (comma separated)"), { target:{value:"Research, Notes"} });
  fireEvent.change(view.getByLabelText("Tags (comma separated)"), { target:{value:"one, two"} });
  fireEvent.change(view.getByLabelText("Markdown text"), { target:{value:"My unsaved body"} });
  fireEvent.click(view.getByRole("button", { name:"Save article" }));
  await waitFor(() => expect(view.getByRole("status").textContent).toContain("Your unsaved edits remain here"));
  expect((view.getByLabelText("Title") as HTMLInputElement).value).toBe("My unsaved title");
  expect((view.getByLabelText("Categories (comma separated)") as HTMLInputElement).value).toBe("Research, Notes");
  expect((view.getByLabelText("Tags (comma separated)") as HTMLInputElement).value).toBe("one, two");
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("My unsaved body");
  expect((view.getByRole("button", { name:"Save article" }) as HTMLButtonElement).disabled).toBe(false);
  const confirm=vi.spyOn(window,"confirm").mockReturnValue(false);
  fireEvent.click(view.getByRole("button", { name:"original.md" }));
  expect(confirm).toHaveBeenCalledOnce();
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("My unsaved body");
  expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ action:"save", expected:original }));
  confirm.mockRestore();
});

it.each(["next.md", "New article", "Choose blog folder"])("waits for the desktop discard decision before %s", async destination => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/site", paths: ["old.md", "next.md"], framework: "astro",
    homepagePicks: false, changedPaths: [], pendingPush: false };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "choose") return { ...site, root: "C:/fixture/second", paths: ["second-site.md"] };
    if (request.action === "read") return `---\ntitle: Article\nslug: article\npubDate: 2024-01-01\n---\nBody of ${request.path}`;
    throw Error("Unexpected action");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "old.md" }));
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  fireEvent.change(body, { target: { value: "Unsaved draft" } });
  const action = view.getByRole("button", { name: destination });
  const requests = vi.mocked(invoke).mock.calls.length;
  let decide!: (choice: boolean) => void;
  const confirm = vi.fn(() => new Promise<boolean>(resolve => { decide = resolve; }));
  vi.stubGlobal("confirm", confirm);
  try {
    fireEvent.click(action);
    fireEvent.click(view.getByRole("button", { name: "New article" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledTimes(requests);
    expect(body.value).toBe("Unsaved draft");
    await act(async () => decide(false));
    expect(body.value).toBe("Unsaved draft");
    expect(invoke).toHaveBeenCalledTimes(requests);
    expect((view.getByRole("button", { name: "Save article" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(action);
    await act(async () => decide(true));
    expect(confirm).toHaveBeenCalledTimes(2);
    if (destination === "Choose blog folder") {
      expect(view.getByRole("button", { name: "second-site.md" })).toBeTruthy();
      expect(view.queryByLabelText("Markdown text")).toBeNull();
    } else {
      expect(body.value).toBe(destination === "New article" ? "" : "Body of next.md");
      expect((view.getByRole("button", { name: "Save article" }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(invoke).toHaveBeenCalledTimes(requests + (destination === "New article" ? 0 : 1));
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["astro", "hugo"] as const)("keeps untouched %s categories and tags byte-for-byte on body edits", async framework => {
  setLocale("en");
  const category = framework === "astro" ? "category" : "categories";
  const original = [
    "---", "title: Guide", "pubDate: 2026-01-01", "date: 2026-01-01",
    category + ": '旅行，随笔' # keep", "tags: ['Paris, France', Maps, Maps]", "---", "Old body",
  ].join("\r\n");
  const site: Site = { root: "C:/fixture/terms-" + framework, paths: ["guide.md"], framework,
    homepagePicks: false, changedPaths: [], pendingPush: false };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return original;
    if (request.action === "save") return request.text;
    throw Error("Unexpected operation");
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByText("guide.md"));
  fireEvent.change(await view.findByLabelText("Markdown text"), { target: { value: "New body" } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  expect(invoke.mock.calls.find(([r]) => r.action === "save")?.[0].text).toBe(original.replace("Old body", "New body"));
  fireEvent.click(await view.findByRole("button", { name: "Properties" }));
  fireEvent.change(view.getByLabelText("Tags (comma separated)"), { target: { value: "Maps， Travel, Maps" } });
  fireEvent.click(view.getByText("Save article"));
  await waitFor(() => expect(invoke.mock.calls.filter(([r]) => r.action === "save")).toHaveLength(2));
  const saved = invoke.mock.calls.filter(([r]) => r.action === "save")[1][0].text;
  expect(articleMetadata(saved)).toMatchObject({ [category]: "旅行，随笔", tags: ["Maps", "Travel"] });
});

it("restores untouched comma names from an older draft without replacing edited tags", async () => {
  setLocale("en");
  const root = "C:/fixture/legacy-terms";
  const key = "studio.blog.recovery.v1:" + JSON.stringify([root, "astro", "guide.md"]) + ":legacy";
  const original = "---\ntitle: Guide\npubDate: 2026-01-01\ncategory: 'Travel, USA'\ntags: [Old]\n---\nBody";
  const site: Site = { root, framework: "astro", paths: ["guide.md"],
    homepagePicks: false, changedPaths: [], pendingPush: false };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return original;
    if (request.action === "save") return request.text;
    throw Error("Unexpected operation");
  });
  localStorage.setItem(key, JSON.stringify({ changedAt: 1, edit: {
    path: "guide.md", original, urlSlug: "guide", categories: "Travel, USA", tags: "New, Maps",
    article: { title: "Guide", pubDate: "2026-01-01", category: ["Travel, USA"], tags: ["Old"],
      body: "Recovered", draft: false, slug: "guide", description: "" },
  } }));
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByText("guide.md"));
  fireEvent.click(await view.findByText("Restore local copy"));
  fireEvent.click(await view.findByRole("button", { name: "Properties" }));
  const categories = view.getByLabelText("Categories (comma separated)") as HTMLInputElement;
  expect(categories.value).toBe('"Travel, USA"');
  fireEvent.change(categories, { target: { value: categories.value + ", Guides" } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  const saved = invoke.mock.calls.find(([r]) => r.action === "save")?.[0].text;
  expect(articleMetadata(saved)).toMatchObject({ category: ["Travel, USA", "Guides"], tags: ["New", "Maps"] });
  expect(localStorage.getItem(key)).toBeNull();
});

it("keeps an incomplete quoted category editable and saves it once closed", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/quoted", framework: "hugo", paths: [],
    homepagePicks: false, changedPaths: [], pendingPush: false };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "save") return request.text;
    throw Error("Unexpected operation");
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByText("New article"));
  fireEvent.change(await view.findByLabelText("Title"), { target: { value: "Travel" } });
  fireEvent.change(view.getByLabelText("Article slug"), { target: { value: "travel" } });
  const categories = view.getByLabelText("Categories (comma separated)") as HTMLInputElement;
  fireEvent.change(categories, { target: { value: '"旅行，随笔' } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText(/Check the double quotes/);
  expect(categories.value).toBe('"旅行，随笔');
  expect(invoke.mock.calls.some(([r]) => r.action === "save")).toBe(false);
  fireEvent.change(categories, { target: { value: '"旅行，随笔"， "A ""quoted"" name", Maps' } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  const saved = invoke.mock.calls.find(([r]) => r.action === "save")?.[0].text;
  expect(articleMetadata(saved).categories).toEqual(["旅行，随笔", 'A "quoted" name', "Maps"]);
  expect(categories.value).toBe('"旅行，随笔", "A ""quoted"" name", Maps');
});

it.each(["completed", "pending"])("discards a %s image report when a draft starts using the image", async scan => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/images-" + scan, paths: ["guide.md"],
    homepagePicks: false, changedPaths: [], pendingPush: false, gitAvailable: false };
  let finish!: () => void;
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return "---\ntitle: Guide\npubDate: 2026-01-01\n---\nGuide";
    if (request.action === "imageUsage") {
      if (scan === "pending") await new Promise<void>(resolve => { finish = resolve; });
      return { unused: ["public/map.png"], used: {}, review: [] };
    }
    if (request.action === "save") return request.text;
    throw Error("Unexpected operation");
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByText("guide.md"));
  const body = await view.findByLabelText("Markdown text");
  fireEvent.click(await view.findByRole("button", { name: "Images" }));
  fireEvent.click(view.getByText("Check image references"));
  if (scan === "completed") await view.findByText("public/map.png");
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  fireEvent.change(body, { target: { value: "![Map](/map.png)" } });
  if (scan === "pending") await act(async () => finish());
  fireEvent.click(await view.findByRole("button", { name: "Images" }));
  expect(view.queryByText("public/map.png")).toBeNull();
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  fireEvent.click(await view.findByRole("button", { name: "Images" }));
  expect(view.queryByText("public/map.png")).toBeNull();
  expect(invoke.mock.calls.filter(([r]) => r.action === "imageUsage")).toHaveLength(1);
});

it("reports a saved Astro article even when the subsequent site refresh fails", async () => {
  setLocale("en");
  // Same CRLF Astro metadata fixture used by article.test.ts.
  const original = "---\r\ntitle: '示例' # 保留注释\r\nslug: test\r\nurlSlug: override\r\npubDate: 2024-01-01\r\ncategory: 分类\r\ncustom:\r\n  keep: true\r\n---\r\n正文\r\n---\r\n";
  const site: Site = { root:"C:/fixture/astro", paths:["test.mdx"], framework:"astro", homepagePicks:false, changedPaths:[], pendingPush:false };
  let lists=0;
  let saved = "";
  const invoke = vi.fn(async (request) => {
    if (request.action === "list") {
      if (++lists > 1) throw Error("blog_read_failed");
      return { ...site, root:null, paths:[] };
    }
    if (request.action === "choose") return site;
    if (request.action === "read") return original;
    if (request.action === "save") { saved=String(request.text); return saved; }
    throw Error("unexpected action");
  }) as Invoke;
  const view=render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name:"Choose blog folder" }));
  fireEvent.click(await view.findByRole("button", { name:"test.mdx" }));
  fireEvent.change(await view.findByLabelText("Title"), { target:{value:"更新标题"} });
  fireEvent.click(await view.findByRole("button", { name: "Properties" }));
  fireEvent.change(view.getByLabelText("Tags (comma separated)"), { target:{value:"一, 二"} });
  fireEvent.click(view.getByRole("button", { name:"Markdown preview" }));
  expect(view.getByRole("article", { name:"Markdown preview" }).textContent).toContain("更新标题");
  fireEvent.click(view.getByRole("button", { name:"Markdown preview" }));
  fireEvent.click(view.getByRole("button", { name:"Save article" }));
  await waitFor(()=>expect(view.getByRole("status").textContent).toContain("Article saved locally"));
  expect(view.getByRole("status").textContent).toContain("The article could not be read.");
  expect(saved).toContain("# 保留注释");
  expect(saved).toContain("custom:\r\n  keep: true");
  expect(saved).toContain("正文\r\n---\r\n");
  expect((view.getByRole("button", { name:"Save article" }) as HTMLButtonElement).disabled).toBe(true);
  expect(invoke).toHaveBeenCalledWith(expect.objectContaining({ action:"save", site:site.root, path:"test.mdx", expected:original }));
});

it.each([
  ["astro", "dist"],
  ["hugo", "public"],
] as const)("requires a fresh confirmation before publishing the %s output", async (framework, buildDir) => {
  setLocale("en");
  const site: Site = {
    root: "C:/offline/studio-site",
    paths: [],
    framework,
    homepagePicks: false,
    changedPaths: [],
    pendingPush: false,
    localPublishing: true,
    defaultHomepage: { path: `${buildDir}/index.html`, status: "found" },
  };
  const destination = "C:/owned/publish/studio-site";
  const source = `${site.root}/${buildDir}`;
  const requests: Record<string, unknown>[] = [];
  let attempt = 0;
  const invoke = vi.fn(async (request) => {
    requests.push(request);
    switch (request.action) {
      case "list":
        return site;
      case "astroBuildStatus":
      case "hugoBuildStatus":
        return { state: "idle", buildId: null };
      case "prepareLocalPublish":
        attempt += 1;
        return {
          confirmationId: `review-${attempt}`,
          destination,
          source,
          files: ["index.html", "assets/main.css"],
          totalBytes: 252,
        };
      case "cancelLocalPublish":
        return null;
      case "listLocalPublications":
        return [];
      case "confirmLocalPublish":
        return { verified: true, destination, files: 2, historySaved: true };
      default:
        throw new Error("unexpected action");
    }
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByText("Export to a folder and recheck past exports"));
  // The controls can render before the initial status and history effects run.
  await waitFor(() =>
    expect(requests.map((request) => request.action)).toEqual([
      "list",
      `${framework}BuildStatus`,
      "listLocalPublications",
    ]),
  );
  fireEvent.click(view.getByText("Publish built site to a folder"));
  expect(await view.findByText(source)).toBeTruthy();
  expect(view.getByText(destination)).toBeTruthy();
  expect(view.getByText("assets/main.css")).toBeTruthy();
  expect(requests.slice(3)).toEqual([{ action: "prepareLocalPublish", site: site.root }]);
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      action: "cancelLocalPublish",
      site: site.root,
      confirmationId: "review-1",
    }),
  );
  expect(view.queryByText("Confirm local publication")).toBeNull();
  fireEvent.click(view.getByText("Publish built site to a folder"));
  const confirm = await view.findByText("Confirm local publication");
  const confirmations = () => requests.filter((request) => request.action === "confirmLocalPublish");
  expect(confirmations()).toHaveLength(0);
  fireEvent.click(confirm);
  expect(await view.findByText(/Published and verified locally/)).toBeTruthy();
  expect(view.getByText(destination)).toBeTruthy();
  expect(confirmations()).toEqual([
    { action: "confirmLocalPublish", site: site.root, confirmationId: "review-2" },
  ]);
  await waitFor(() =>
    expect(requests.filter((request) => request.action === "listLocalPublications")).toHaveLength(2),
  );
});

it("reads saved publication results after reopening the blog without publishing", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/offline/history-site",
    defaultHomepage: { path: "dist/index.html", status: "found" },
    paths: [],
    localPublishing: true,
    homepagePicks: false,
    changedPaths: [],
    pendingPush: false,
  };
  const entry = {
    id: 2,
    source: "C:/offline/history-site/dist",
    destination: "C:/owned/publish/published-site",
    digest: "b".repeat(64),
    files: 2,
    startedAt: "2026-12-07T20:00:00.000Z",
    completedAt: "2026-12-07T20:00:01.000Z",
    outcome: "verified",
    error: null,
  };
  const failed = {
    ...entry,
    id: 1,
    outcome: "failed",
    destination: "C:/owned/publish/unchanged-site",
    error: "blog_publish_changed",
  };
  const invoke = vi.fn(async (request) => {
    if (request.action === "list") return site;
    if (request.action === "listLocalPublications") return [entry, failed];
    throw new Error("unexpected action");
  }) as Invoke;

  for (let mount = 0; mount < 2; mount += 1) {
    const view = render(<Blog invoke={invoke} />);
    fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
    fireEvent.click(view.getByText("Export to a folder and recheck past exports"));
    fireEvent.click(view.getByText("Recent local publications"));
    fireEvent.click(await view.findByText("Published and verified locally", { exact: false }));
    expect(view.getByText(entry.destination)).toBeTruthy();
    fireEvent.click(view.getByText("Publication failed. No files were installed at the destination.", { exact: false }));
    expect(view.getByText(failed.destination)).toBeTruthy();
    expect(view.getByText("The publication review expired or the output changed. Review the files again.")).toBeTruthy();
    view.unmount();
  }
  expect(invoke).toHaveBeenCalledWith({ action: "listLocalPublications", site: site.root });
  expect(vi.mocked(invoke).mock.calls.map(([request]) => request.action)).toEqual([
    "list", "listLocalPublications", "list", "listLocalPublications",
  ]);
});

it.each([
  ["hugo", "Hugo", "hugo.toml", "layouts/home.html", "public"],
  ["astro", "Astro", "astro.config.mjs", "src/pages/index.astro", "dist"],
] as const)(
  "builds %s only after confirmation and routes the fresh artifact to ordinary publication review",
  async (framework, engine, configName, entry, output) => {
    setLocale("en");
    const site: Site = {
      root: `C:/owned-${framework}`,
      paths: [],
      framework,
      homepagePicks: false,
      changedPaths: [],
      pendingPush: false,
      localPublishing: true,
      defaultHomepage: { path: `${output}/index.html`, status: "missing" },
    };
    const dependencies = framework === "astro" ? {
      root: "C:/tools/node_modules",
      files: 10_562,
      lockSha256: "a".repeat(64),
      treeSha256: "b".repeat(64),
    } : undefined;
    const requests: Record<string, unknown>[] = [];
    let built = false;
    const invoke = vi.fn(async (request) => {
      requests.push(request);
      switch (request.action) {
        case "list":
          return site;
        case `${framework}BuildStatus`:
          return built
            ? { state: "completed", buildId: "result-1" }
            : { state: "idle", buildId: null };
        case `prepare${engine}Build`:
          return {
            id: "build-review",
            engine,
            executable: framework === "astro" ? "C:/tools/bun.exe" : "C:/tools/hugo.exe",
            source: site.root,
            configName,
            files: framework === "astro" ? [configName, entry] : [entry],
            dependencies,
          };
        case `start${engine}Build`:
          built = true;
          return { id: "run", state: "running", buildId: null };
        case "prepareLocalPublish":
          return {
            confirmationId: "export-review",
            source: `C:/temporary/${output}`,
            destination: "C:/owned/new-site",
            files: ["index.html"],
            totalBytes: 100,
          };
        default:
          throw new Error("unexpected action");
      }
    }) as Invoke;
    const view = render(<Blog invoke={invoke} />);
    fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
    fireEvent.click(view.getByText("Export to a folder and recheck past exports"));
    fireEvent.click(
      view.getByText(framework === "astro" ? "Choose Astro toolchain and review build" : "Choose Hugo and review build"),
    );
    const list = await view.findByText("Files to build · 2");
    fireEvent.click(list);
    const fileReview = list.closest("details");
    if (!fileReview) throw new Error("Expected the build file review");
    const fileList = within(fileReview);
    expect(fileList.getAllByText(configName)).toHaveLength(1);
    expect(fileList.getByText(entry)).toBeTruthy();
    expect(view.getByText(`${site.root} · ${configName}`)).toBeTruthy();
    if (dependencies) {
      fireEvent.click(view.getByText("Reviewed dependency files · 10562"));
      expect(view.getByText(dependencies.root)).toBeTruthy();
      expect(view.getByText(dependencies.lockSha256)).toBeTruthy();
      expect(view.getByText(dependencies.treeSha256)).toBeTruthy();
    } else {
      expect(view.queryByText(/Reviewed dependencies/)).toBeNull();
    }
    expect(requests.some((request) => request.action === `start${engine}Build`)).toBe(false);
    fireEvent.click(view.getByText("Confirm local build"));
    const publish = await view.findByText("Publish this build to a folder");
    expect(requests.some((request) => request.action === "prepareLocalPublish")).toBe(false);
    fireEvent.click(publish);
    expect(await view.findByText("Confirm local publication")).toBeTruthy();
    expect(requests.find((request) => request.action === `start${engine}Build`)).toMatchObject({
      site: site.root,
      confirmationId: "build-review",
    });
    expect(requests.find((request) => request.action === "prepareLocalPublish")).toMatchObject({
      buildId: "result-1",
    });
    expect(requests.some((request) => request.action === "confirmLocalPublish")).toBe(false);
  },
);

it.each([
  {
    framework: "astro" as const,
    label: "Astro",
    path: "dist/index.html",
    status: "found" as const,
    outputMessage: "Output found. It may come from an earlier build.",
  },
  {
    framework: "hugo" as const,
    label: "Hugo",
    path: "public/index.html",
    status: "missing" as const,
    outputMessage: "Default output missing. Custom builds may use another directory.",
  },
])("shows the selected $label site's actual defaults without running a build", async (fixture) => {
  setLocale("en");
  const site: Site = {
    root: "C:/owned-blog",
    paths: [],
    framework: fixture.framework,
    changedPaths: [],
    pendingPush: false,
    homepagePicks: fixture.framework === "astro",
    defaultHomepage: { path: fixture.path, status: fixture.status },
  };
  const invoke = vi.fn(async (request: { action: string }) => {
    if (request.action === "list") return site;
    if (request.action === "read") return "export const HOME_PICKS: string[] = [\n  'first',\n];";
    throw new Error("Unexpected action");
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  expect(await view.findByText(fixture.label)).toBeTruthy();
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  const details = (await view.findByText("Site details")).closest("details");
  const operations = view.getByRole("region", { name: "Site operations" });
  expect(operations.contains(details)).toBe(true);
  expect(operations.contains(view.getByRole("button", { name: "New article" }))).toBe(false);
  expect(details?.open).toBe(false);
  fireEvent.click(view.getByText("Site details"));
  expect(details?.open).toBe(true);
  expect(view.getByText(fixture.path).getAttribute("translate")).toBe("no");
  expect(view.getByText(fixture.outputMessage)).toBeTruthy();
  expect(await view.findByText(site.homepagePicks ? "Available" : "Unavailable")).toBeTruthy();
  expect(view.getByText("Use your site's build and publishing tools.")).toBeTruthy();
  expect(invoke.mock.calls.map(([request]) => request.action)).toEqual(
    site.homepagePicks ? ["list", "read"] : ["list"],
  );
});

it("reviews image-only changes for the open article and clears review when switching", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture",
    paths: ["one.md", "two.md"],
    changedPaths: [],
    pendingPush: false,
    homepagePicks: false,
    gitAvailable: true,
  };
  const image = "@asset/public/heroes/one-hero.png";
  const requests: Record<string, unknown>[] = [];
  const invoke = vi.fn(async (request) => {
    requests.push(request);
    if (request.action === "read")
      return "---\ntitle: Example\nslug: one\npubDate: 2024-01-01\n---\n";
    if (request.action === "preview")
      return { reviewId: "sync-review", paths: [image], deletions: [], sizes: { [image]: 1200 } };
    return site;
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("one.md"));
  await view.findByLabelText("Markdown text");
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(await view.findByText("Sync articles to GitHub"));
  fireEvent.click(view.getByRole("checkbox", { name: "one.md" }));
  fireEvent.click(view.getByText("Review files to sync"));
  expect(await view.findByText("public/heroes/one-hero.png")).toBeTruthy();
  expect(requests.at(-1)).toMatchObject({ action: "preview", paths: ["one.md"] });
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  fireEvent.click(view.getByText("two.md"));
  await view.findByRole("button", { name: "two.md", current: "page" });
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  await waitFor(() => expect(view.queryByText("public/heroes/one-hero.png")).toBeNull());
  expect(requests.some((r) => r.action === "push")).toBe(false);
});
it("keeps an unsaved edit when switching is declined and prevents pulling", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture",
    paths: ["alpha.md"],
    changedPaths: [],
    pendingPush: false,
    homepagePicks: false,
    gitAvailable: true,
    catalog: { "alpha.md": { title: "API notes", categories: ["开发"], tags: ["Rust"] } },
  };
  const text = "---\ntitle: API notes\nslug: alpha\npubDate: 2024-01-01\n---\noriginal";
  const invoke = vi.fn(async (request) => (request.action === "read" ? text : site)) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.change(await view.findByRole("searchbox"), { target: { value: "Rust" } });
  fireEvent.click(view.getByText("API notes"));
  fireEvent.change(await view.findByLabelText("Markdown text"), {
    target: { value: "draft-in-progress" },
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    fireEvent.click(view.getByText("New article"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe(
      "draft-in-progress",
    );
    fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
    expect((view.getByText("Pull changes") as HTMLButtonElement).disabled).toBe(true);
  } finally {
    confirm.mockRestore();
  }
});
it.each(["astro", "hugo"] as const)("searches across %s article metadata without disturbing the active draft", async (framework) => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/" + framework,
    paths: ["guides/alpha.md", "beta.md"],
    framework,
    changedPaths: [],
    pendingPush: false,
    homepagePicks: false,
    catalog: {
      "guides/alpha.md": { title: "API notes", categories: ["开发"], tags: ["Rust"] },
      "beta.md": { title: "API examples", categories: ["开发"], tags: ["Go"] },
    },
  };
  const text = "---\ntitle: API notes\nslug: alpha\npubDate: 2024-01-01\n---\noriginal";
  const invoke = vi.fn().mockResolvedValueOnce(site).mockResolvedValueOnce(text);
  const view = render(<Blog invoke={invoke} />);
  const search = await view.findByRole("searchbox");
  fireEvent.change(search, { target: { value: "ＧＵＩＤＥＳ aPi 开发 rUsT" } });
  fireEvent.click(view.getByRole("button", { name: "API notes" }));
  expect(view.queryByRole("button", { name: "API examples" })).toBeNull();
  fireEvent.change(await view.findByLabelText("Markdown text"), { target: { value: "Draft stays open" } });
  fireEvent.click(view.getByRole("button", { name: "Markdown preview" }));

  fireEvent.change(search, { target: { value: "API 开发 missing" } });
  expect(view.getByText("No matching articles")).toBeTruthy();
  expect(view.getByRole("article", { name: "Markdown preview" }).textContent).toContain("Draft stays open");

  const listToggle = view.getByRole("button", { name: "Focus mode" });
  const listPanel = document.getElementById(listToggle.getAttribute("aria-controls")!)!.querySelector<HTMLElement>(".entries")!;
  listPanel.scrollTop = 42;
  fireEvent.click(listToggle);
  expect(listToggle.getAttribute("aria-expanded")).toBe("false");
  expect(listPanel.parentElement?.hidden).toBe(true);
  expect(view.getByRole("article", { name: "Markdown preview" }).textContent).toContain("Draft stays open");
  listPanel.scrollTop = 0;
  fireEvent.click(listToggle);
  expect(listToggle.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByRole("searchbox")).toBe(search);
  expect((search as HTMLInputElement).value).toBe("API 开发 missing");
  expect(listPanel.scrollTop).toBe(42);

  fireEvent.change(search, { target: { value: "  " } });
  expect(view.getByRole("button", { name: "API notes" }).getAttribute("aria-current")).toBe("page");
  expect(view.queryByText("No matching articles")).toBeNull();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    fireEvent.click(view.getByRole("button", { name: "API examples" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    const alternative = view.getByRole("button", { name: "API examples" }) as HTMLButtonElement;
    await waitFor(() => expect(alternative.disabled).toBe(false));
    fireEvent.click(view.getByRole("button", { name: "Markdown preview" }));
    expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("Draft stays open");
    expect(invoke.mock.calls.map(([request]) => request.action)).toEqual(["list", "read"]);
  } finally {
    confirm.mockRestore();
  }
});
const pullSite: Site = {
  root: "C:/fixture/astro",
  paths: ["draft.md"],
  changedPaths: [],
  gitAvailable: true,
  homepagePicks: false,
  pendingPush: false,
};

it("shows shared edits on a divergent pull and keeps the open draft until a successful retry", async () => {
  setLocale("en");
  const paths = ["src/content/blog/\u4e2d\u6587.md", "public/images/diagram.webp"];
  const pull = vi.fn()
    .mockRejectedValueOnce(`blog_git_diverged:${JSON.stringify({ paths, truncated: false })}`)
    .mockResolvedValueOnce({ ...pullSite, paths: ["updated.md"] });
  const invoke = vi.fn(async request => {
    if (request.action === "list") return pullSite;
    if (request.action === "read")
      return "---\ntitle: Current draft\nslug: draft\npubDate: 2026-12-01\n---\nDraft body";
    if (request.action === "pull") return pull();
    throw Error("unexpected request");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "draft.md" }));
  await view.findByLabelText("Title");
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(view.getByRole("button", { name: "Pull changes" }));
  const label = await view.findByText("Files changed in both branches (2)");
  expect(view.getByRole("status").textContent).toContain("Review them in Git before syncing again.");
  expect((view.getByLabelText("Title") as HTMLInputElement).value).toBe("Current draft");
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("Draft body");
  expect(vi.mocked(invoke).mock.calls.map(([request]) => request.action)).toEqual(["list", "read", "pull"]);

  fireEvent.click(label);
  const list = view.getByRole("list", { name: "Files changed in both branches" });
  expect(within(list).getAllByRole("listitem").map(item => item.textContent)).toEqual(paths);

  fireEvent.click(view.getByRole("button", { name: "Pull changes" }));
  await view.findByText("Pulled latest articles");
  expect(view.getByRole("status").textContent).toBe("Pulled latest articles");
  expect(view.queryByText("Files changed in both branches (2)")).toBeNull();
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  await view.findByRole("button", { name: "updated.md" });
  expect(view.queryByLabelText("Title")).toBeNull();
});

it("distinguishes an empty overlap from unavailable detail in Chinese", async () => {
  setLocale("zh-CN");
  const pull = vi.fn()
    .mockRejectedValueOnce(new Error('blog_git_diverged:{"paths":[],"truncated":false}'))
    .mockRejectedValueOnce(new Error("blog_git_diverged"))
    .mockRejectedValueOnce(new Error("blog_git_dirty"));
  const invoke = vi.fn(async request => request.action === "list" ? pullSite : pull()) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "版本同步" }));
  const pullButton = await view.findByRole("button", { name: "\u62c9\u53d6\u66f4\u6539" });
  fireEvent.click(pullButton);
  await view.findByText(/\u7ad9\u70b9\u5185\u672a\u53d1\u73b0\u4e24\u8fb9\u90fd\u4fee\u6539\u8fc7\u7684\u6587\u4ef6/);
  expect(view.queryByRole("list", { name: /Files changed in both branches|两边都修改过的文件/ })).toBeNull();

  fireEvent.click(pullButton);
  await view.findByText(/Studio \u65e0\u6cd5\u6bd4\u8f83\u4e24\u8fb9\u4fee\u6539\u7684\u6587\u4ef6/);
  expect(view.getByRole("status").textContent).toContain("Studio \u65e0\u6cd5\u5feb\u8fdb\u5f53\u524d\u5206\u652f");
  expect(view.getByRole("status").textContent).not.toContain("\u5404\u81ea\u7684\u63d0\u4ea4");
  expect(view.queryByText(/\u7ad9\u70b9\u5185\u672a\u53d1\u73b0\u4e24\u8fb9\u90fd\u4fee\u6539\u8fc7\u7684\u6587\u4ef6/)).toBeNull();
  expect(view.queryByRole("list", { name: /Files changed in both branches|两边都修改过的文件/ })).toBeNull();

  fireEvent.click(pullButton);
  await view.findByText(/请先提交或处理本地更改/);
  expect(view.queryByText(/Studio 无法比较两边修改的文件/)).toBeNull();
});

it("bounds truncated pull details and never shows absolute or malformed paths", async () => {
  setLocale("en");
  const safePaths = Array.from({ length: 20 }, (_, index) => `public/image-${index}.png`);
  const paths = ["C:/private/host-secret.txt", "../private/relative-secret.txt", "site/   /invalid.txt", ...safePaths];
  const pull = vi.fn()
    .mockRejectedValueOnce(`blog_git_diverged:${JSON.stringify({ paths, truncated: true })}`)
    .mockRejectedValueOnce('blog_git_diverged:{"paths":"D:/private/parser-secret.txt"');
  const invoke = vi.fn(async request => request.action === "list" ? pullSite : pull()) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  const pullButton = await view.findByRole("button", { name: "Pull changes" });
  fireEvent.click(pullButton);
  const heading = await view.findByText("Files changed in both branches (17)");
  expect(view.getByRole("status").textContent).toContain("The file list is incomplete.");
  fireEvent.click(heading);
  expect(within(view.getByRole("list", { name: "Files changed in both branches" })).getAllByRole("listitem").map(item => item.textContent))
    .toEqual(safePaths.slice(0, 17));
  expect(view.container.textContent).not.toContain("private");

  fireEvent.click(pullButton);
  await view.findByText(/Studio could not compare the files changed on both branches/);
  expect(view.container.textContent).not.toContain("parser-secret");
  expect(view.getByRole("status").textContent).toContain("Studio could not fast-forward the current branch");
  expect(view.queryByRole("list", { name: /Files changed in both branches|两边都修改过的文件/ })).toBeNull();
});

it("writes locally, then pushes only the article the author selects", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/test/astro",
    paths: [],
    changedPaths: [],
    homepagePicks: false,
    pendingPush: false,
    gitAvailable: true,
  };
  const requests: Record<string, unknown>[] = [];
  const invoke: Invoke = vi.fn(async (request) => {
    requests.push(request);
    if (request.action === "preview")
      return {
        paths: [
          "sample.md",
          "@asset/public/images/sample/diagram.webp",
          "@asset/public/images/sample/old.png",
        ],
        reviewId: "sync-review",
        deletions: ["@asset/public/images/sample/old.png"],
        sizes: { "@asset/public/images/sample/diagram.webp": 2064 },
      };
    if (request.action === "save") {
      site.paths = ["sample.md"];
      site.changedPaths = ["sample.md", "other.md"];
      return request.text;
    }
    return { ...site };
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("New article"));
  fireEvent.change(await view.findByLabelText("Title"), { target: { value: "Example" } });
  fireEvent.change(view.getByLabelText("Article slug"), { target: { value: "sample" } });
  fireEvent.change(view.getByLabelText("Markdown text"), {
    target: { value: "This is the body." },
  });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  expect(requests.find((r) => r.action === "save")).toMatchObject({
    expected: null,
    path: "sample.md",
    site: site.root,
  });
  expect(requests.some((r) => r.action === "push")).toBe(false);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(view.getByText("Sync articles to GitHub"));
  fireEvent.click(view.getByRole("checkbox", { name: "sample.md" }));
  fireEvent.click(view.getByText("Review files to sync"));
  const push = await view.findByRole("button", { name: "Commit and push selected changes" });
  expect((push as HTMLButtonElement).disabled).toBe(true);
  expect(view.getByText("public/images/sample/diagram.webp")).toBeTruthy();
  expect(view.queryByText("src/content/blog/other.md")).toBeNull();
  fireEvent.click(view.getByRole("checkbox", { name: /Confirm deletion.*old\.png/ }));
  fireEvent.click(await view.findByRole("checkbox", {name:"I approve this push and any deployment it triggers."}));
  fireEvent.click(push);
  await waitFor(() =>
    expect(requests.at(-1)).toMatchObject({
      action: "push",
      confirmationId: "sync-review",
      owners: ["sample.md"],
      paths: [
        "sample.md",
        "@asset/public/images/sample/diagram.webp",
        "@asset/public/images/sample/old.png",
      ],
      deletions: ["@asset/public/images/sample/old.png"],
    }),
  );
});

it("uses Hugo fields for newly saved articles and previews the matching sync path", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/test/hugo",
    paths: [],
    changedPaths: [],
    homepagePicks: false,
    pendingPush: false,
    gitAvailable: true,
    framework: "hugo",
    collection: "content/posts",
  };
  const requests: Record<string, unknown>[] = [];
  const invoke = vi.fn(async (request) => {
    requests.push(request);
    if (request.action === "save") {
      site.paths = ["note.md"];
      site.changedPaths = ["note.md"];
      return request.text;
    }
    if (request.action === "preview") return { reviewId: "sync-review", paths: ["note.md"], deletions: [] };
    return { ...site };
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("New article"));
  fireEvent.change(await view.findByLabelText("Title"), { target: { value: "Note" } });
  fireEvent.change(view.getByLabelText("Article slug"), { target: { value: "note" } });
  fireEvent.change(view.getByLabelText("Categories (comma separated)"), {
    target: { value: "Docs" },
  });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  const savedText = String(requests.find((r) => r.action === "save")?.text);
  expect(savedText).toMatch(/^draft: true$/m);
  expect(savedText).toMatch(/^categories:/m);
  expect(savedText).toMatch(/^date:/m);
  expect(savedText).not.toMatch(/^category:|^pubDate:/m);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(view.getByText("Sync articles to GitHub"));
  fireEvent.click(view.getByRole("checkbox", { name: "note.md" }));
  fireEvent.click(view.getByText("Review files to sync"));
  expect(await view.findByText("content/posts/note.md")).toBeTruthy();
  expect(requests.find((r) => r.action === "push")).toBeUndefined();
});

it.each([
  "astro",
  "hugo",
] as const)("previews an unsaved %s draft locally and preserves the editor", async (framework) => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture",
    framework,
    paths: ["next.md"],
    changedPaths: [],
    pendingPush: false,
    homepagePicks: false,
  };
  const invoke = vi.fn(async (request) =>
    request.action === "read" ? "---\ntitle: Next\n---\nNext body" : site,
  );
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByText("New article"));
  const body = (await view.findByRole("textbox", { name: "Markdown text" })) as HTMLTextAreaElement;
  const draft =
    "## Draft heading\n\n**Strong** [source](https://example.com) ![Diagram](https://example.com/image.png)";
  fireEvent.change(view.getByLabelText("Title"), { target: { value: "Unsaved title" } });
  fireEvent.change(body, { target: { value: draft } });
  body.setSelectionRange(3, 8, "backward");
  body.scrollTop = 75;
  body.scrollLeft = 14;
  const editorPanel = body.closest("form")!;
  editorPanel.scrollTop = 120;
  const toggle = view.getByRole("button", { name: "Markdown preview" });
  const calls = invoke.mock.calls.length;
  fireEvent.click(toggle);
  const preview = view.getByRole("article", { name: "Markdown preview" });
  expect(preview.querySelector("h1")?.textContent).toBe("Unsaved title");
  expect(preview.querySelector("h2")?.textContent).toBe("Draft heading");
  expect(preview.querySelector("strong")?.textContent).toBe("Strong");
  expect(preview.textContent).toContain("Diagram");
  expect(preview.querySelector("[src], [href], button, iframe")).toBeNull();
  expect(view.queryByRole("textbox", { name: "Markdown text" })).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(calls);
  expect(editorPanel.scrollTop).toBe(0);
  editorPanel.scrollTop = 22;
  body.scrollTop = 0;
  body.scrollLeft = 0;
  body.setSelectionRange(0, 0);
  fireEvent.click(toggle);
  expect(view.getByRole("textbox", { name: "Markdown text" })).toBe(body);
  expect([body.selectionStart, body.selectionEnd, body.selectionDirection, body.value]).toEqual([3, 8, "backward", draft]);
  expect([editorPanel.scrollTop, body.scrollTop, body.scrollLeft]).toEqual([120, 75, 14]);
  fireEvent.click(toggle);
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    fireEvent.click(view.getByText("next.md"));
    expect(view.getByRole("article")).toBeTruthy();
    await waitFor(() => expect((view.getByRole("button", { name: "next.md" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(view.getByText("next.md"));
    await waitFor(() => expect(view.queryByRole("article")).toBeNull());
    expect(body.value).toContain("Next body");
  } finally {
    confirm.mockRestore();
  }
});

const pendingReview = {
  reviewId: "retry-review", repository: "example/fixture", branch: "main", commit: "0123456789abcdef",
};

it("requires a fresh review after commit and status checks fail, keeping the saved article editable", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/retry", paths: [], homepagePicks: false,
    changedPaths: [], pendingPush: false, gitAvailable: true };
  const deleted = "@asset/public/images/sample/old.png";
  const approval = { name: "I approve this push and any deployment it triggers." };
  const deletion = { name: /Confirm deletion.*old\.png/ };
  const submit = { name: "Commit and push selected changes" };
  const pushes: unknown[] = [];
  const saves: { text: string; expected: string | null }[] = [];
  let reviews = 0;
  let offline = false;
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list":
        if (offline) throw Error("blog_read_failed");
        return { ...site };
      case "save":
        saves.push({ text: request.text, expected: request.expected });
        site.paths = site.changedPaths = ["sample.md"];
        return request.text;
      case "preview":
        return { reviewId: "review-" + ++reviews, paths: ["sample.md", deleted], deletions: [deleted] };
      case "push":
        pushes.push(request);
        if (pushes.length === 1) {
          offline = true;
          throw Error("blog_git_commit_failed");
        }
        if (pushes.length === 2) throw Error("blog_git_index_busy");
        return { ...site, changedPaths: [] };
      default: throw Error("Unexpected action " + request.action);
    }
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("New article"));
  fireEvent.change(await view.findByLabelText("Title"), { target: { value: "Sample" } });
  fireEvent.change(view.getByLabelText("Article slug"), { target: { value: "sample" } });
  fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: "First version" } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText("Article saved locally");
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  async function review() {
    fireEvent.click(view.getByText("Sync articles to GitHub"));
    fireEvent.click(view.getByRole("checkbox", { name: "sample.md" }));
    fireEvent.click(view.getByText("Review files to sync"));
    const confirm = await view.findByRole("checkbox", deletion);
    const approve = view.getByRole("checkbox", approval);
    expect((confirm as HTMLInputElement).checked).toBe(false);
    expect((approve as HTMLInputElement).checked).toBe(false);
    fireEvent.click(confirm);
    fireEvent.click(approve);
    fireEvent.click(view.getByRole("button", submit));
  }
  await review();
  await view.findByText(/Git could not create the commit/);
  expect(view.queryByRole("button", submit)).toBeNull();
  expect(view.queryByRole("checkbox", deletion)).toBeNull();
  expect(view.queryByRole("button", { name: "Retry push" })).toBeNull();
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  fireEvent.change(view.getByLabelText("Markdown text"), { target: { value: "Latest version" } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText(/Article saved locally/);
  expect(saves[0].expected).toBeNull();
  expect(saves[1].expected).toBe(saves[0].text);
  expect(saves[1].text).toContain("Latest version");
  offline = false;
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(view.getByRole("button", { name: "Refresh blog Git status" }));
  await view.findByText("Sync articles to GitHub");
  expect(pushes).toHaveLength(1);
  await review();
  await view.findByText("Finish the staged changes in Git first.");
  expect(view.queryByRole("button", submit)).toBeNull();
  expect(view.queryByRole("button", { name: "Retry push" })).toBeNull();
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toContain("Latest version");
  await review();
  await view.findByText("Changes pushed");
  expect(pushes).toEqual(["review-1", "review-2", "review-3"].map(confirmationId => ({
    action: "push", site: site.root, owners: ["sample.md"], paths: ["sample.md", deleted],
    deletions: [deleted], confirmationId,
  })));
});

it("checks the same site before retrying an uncertain push as an existing commit", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/retry", paths: ["a.md"], changedPaths: ["a.md"],
    homepagePicks: false, pendingPush: false, gitAvailable: true };
  const approval = { name: "I approve this push and any deployment it triggers." };
  let lists = 0;
  const pushes: unknown[] = [];
  const invoke = vi.fn(async request => {
    if (request.action === "list") {
      if (++lists === 1) return site;
      if (lists === 2) throw Error("blog_read_failed");
      return { ...site, root: lists === 3 ? "C:/fixture/other" : site.root, pendingPush: true, pendingReview };
    }
    if (request.action === "preview") return { reviewId: "first", paths: ["a.md"], deletions: [] };
    if (request.action === "push") {
      pushes.push(request);
      if (pushes.length === 1) throw Error("blog_git_push_pending");
      return { ...site, homepagePicks: true };
    }
    if (request.action === "read" && request.path === "@homepagePicks") throw Error("blog_read_failed");
    throw Error("Unexpected action " + request.action);
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(await view.findByText("Sync articles to GitHub"));
  fireEvent.click(view.getByRole("checkbox", { name: "a.md" }));
  fireEvent.click(view.getByText("Review files to sync"));
  fireEvent.click(await view.findByRole("checkbox", approval));
  fireEvent.click(view.getByText("Commit and push selected changes"));
  const recovery = await view.findByRole("region", { name: "Sync articles to GitHub" });
  const refresh = await within(recovery).findByRole("button", { name: "Refresh blog Git status" });
  fireEvent.click(view.getByText("Publish with GitHub Actions"));
  expect(view.queryByText("Verify pushed commit")).toBeNull();
  fireEvent.click(refresh);
  await view.findByText("The selected site changed. Open the folder again.");
  expect(view.queryByRole("checkbox", approval)).toBeNull();
  fireEvent.click(refresh);
  const retry = await view.findByRole("button", { name: "Retry push" });
  expect(retry.hasAttribute("disabled")).toBe(true);
  expect(pushes).toHaveLength(1);
  fireEvent.click(view.getByRole("checkbox", approval));
  fireEvent.click(retry);
  await view.findByText("Changes pushed · The article could not be read.");
  expect(lists).toBe(4);
  expect(pushes).toHaveLength(2);
  expect(view.queryByRole("button", { name: "Retry push" })).toBeNull();
  expect(pushes[1]).toEqual({ action: "push", site: site.root, confirmationId: pendingReview.reviewId,
    owners: [], paths: [], deletions: [] });
});

it("lets a pending commit recover without a second push and requires a fresh release check", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/first", paths: ["a.md"], framework: "astro", homepagePicks: false,
    changedPaths: [], pendingPush: true, gitAvailable: true };
  const invoke = vi.fn()
    .mockResolvedValueOnce(site)
    .mockResolvedValueOnce({ ...site, pendingReview })
    .mockResolvedValueOnce({ ...site, pendingReview: { ...pendingReview, repository: "example/other", reviewId: "other" } })
    .mockResolvedValueOnce({ ...site, pendingPush: false })
    .mockResolvedValueOnce({ repository: "example/fixture", branch: "main", commit: "b".repeat(40), workflows: [] });
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  const retry = await view.findByRole("button", { name: "Retry push" });
  expect(retry.hasAttribute("disabled")).toBe(true);
  expect(view.queryByRole("checkbox", { name: "I approve this push and any deployment it triggers." })).toBeNull();
  fireEvent.click(view.getByText("Publish with GitHub Actions"));
  expect(view.queryByText("Verify pushed commit")).toBeNull();
  expect(view.getByText("Refresh Git status or finish the pending push before checking the release.")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Refresh blog Git status" }));
  const approval = await view.findByRole("checkbox", { name: "I approve this push and any deployment it triggers." });
  expect((approval as HTMLInputElement).checked).toBe(false);
  fireEvent.click(approval);
  fireEvent.click(view.getByRole("button", { name: "Refresh blog Git status" }));
  await view.findByText("example/other");
  expect((view.getByRole("checkbox", { name: "I approve this push and any deployment it triggers." }) as HTMLInputElement).checked).toBe(false);
  expect(view.getByRole("button", { name: "Retry push" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Refresh blog Git status" }));
  await view.findByText("Verify pushed commit");
  expect(view.queryByText("Retry push")).toBeNull();
  expect(view.queryByRole("link")).toBeNull();
  fireEvent.click(view.getByText("Publish with GitHub Actions"));
  fireEvent.click(view.getByRole("button", { name: "Verify pushed commit" }));
  await view.findByText("This commit contains no GitHub Actions workflows.");
  expect(invoke.mock.calls.map(([request]) => request.action)).toEqual(["list", "list", "list", "list", "releaseReview"]);
});

it("retires old Git and release information if listing fails after saving a new article", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/blog", framework: "astro", paths: [], changedPaths: [],
    pendingPush: false, homepagePicks: false, gitAvailable: true };
  const invoke = vi.fn()
    .mockResolvedValueOnce(site)
    .mockResolvedValueOnce({ repository: "example/fixture", branch: "main", commit: "a".repeat(40), workflows: ["site.yml"] })
    .mockImplementationOnce(async request => request.text)
    .mockRejectedValueOnce(Error("blog_read_failed"))
    .mockResolvedValueOnce({ ...site, paths: ["notes.md"], changedPaths: ["notes.md"] });
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(await view.findByText("Publish with GitHub Actions"));
  fireEvent.click(view.getByText("Verify pushed commit"));
  await view.findByText("site.yml");
  fireEvent.click(view.getByText("New article"));
  fireEvent.change(await view.findByLabelText("Title"), { target: { value: "Notes" } });
  fireEvent.change(view.getByLabelText("Article slug"), { target: { value: "notes" } });
  fireEvent.click(view.getByText("Save article"));
  await view.findByText(/Article saved locally/);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  expect(view.queryByText("site.yml")).toBeNull();
  expect(view.queryByText("Verify pushed commit")).toBeNull();
  expect(view.queryByText("Sync articles to GitHub")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Refresh blog Git status" }));
  await view.findByText("Sync articles to GitHub");
  expect(view.getByText("Verify pushed commit")).toBeTruthy();
  expect(view.queryByText("site.yml")).toBeNull();
  expect((view.getByLabelText("Title") as HTMLInputElement).value).toBe("Notes");
  expect(invoke.mock.calls.map(([request]) => request.action)).toEqual(["list", "releaseReview", "save", "list", "list"]);
});

it("requires new approval after the retry destination changes", async () => {
  setLocale("en");
  let site: Site = { root: "C:/fixture/first", paths: ["a.md"], framework: "astro", homepagePicks: false,
    changedPaths: [], pendingPush: true, pendingReview, gitAvailable: true };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "push") {
      expect(request.confirmationId).toBe("retry-review");
      site = { ...site, pendingReview: { ...pendingReview, repository: "example/other", reviewId: "changed" } };
      throw new Error("blog_git_refresh");
    }
    throw new Error(`Unexpected action ${request.action}`);
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  const approval = { name: "I approve this push and any deployment it triggers." };
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(await view.findByRole("checkbox", approval));
  fireEvent.click(view.getByRole("button", { name: "Retry push" }));
  expect(await view.findByText("example/other")).toBeTruthy();
  expect((view.getByRole("checkbox", approval) as HTMLInputElement).checked).toBe(false);
  expect(view.getByRole("button", { name: "Retry push" }).hasAttribute("disabled")).toBe(true);
});

it("shows a pending push outside the disclosure on failure, reopening, and returning to the same site", async () => {
  setLocale("en");
  const first: Site = { root: "C:/fixture/first", paths: ["a.md"], framework: "astro", homepagePicks: false,
    changedPaths: ["a.md"], pendingPush: false, gitAvailable: true };
  const other: Site = { ...first, root: "C:/fixture/other", paths: ["b.md"], changedPaths: [] };
  const pending = { ...first, changedPaths: [], pendingPush: true, pendingReview };
  let current = first;
  let pushes = 0;
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list": return current;
      case "choose":
        current = current.root === first.root ? other : pending;
        return current;
      case "preview": return { reviewId: "sync-review", paths: ["a.md"], deletions: [] };
      case "push":
        if (++pushes === 1) {
          current = pending;
          throw new Error("blog_git_push_pending");
        }
        current = { ...pending, pendingPush: false };
        return current;
      default: throw new Error(`Unexpected action ${request.action}`);
    }
  }) as Invoke;
  const firstView = render(<Blog invoke={invoke} />);
  fireEvent.click(await firstView.findByRole("button", { name: "Version sync" }));
  const sync = await firstView.findByText("Sync articles to GitHub");
  fireEvent.click(sync);
  fireEvent.click(firstView.getByRole("checkbox", { name: "a.md" }));
  fireEvent.click(firstView.getByRole("button", { name: "Review files to sync" }));
  fireEvent.click(await firstView.findByRole("checkbox", {name:"I approve this push and any deployment it triggers."}));
  fireEvent.click(await firstView.findByRole("button", { name: "Commit and push selected changes" }));
  expect(await firstView.findByText("GitHub did not confirm the push. Check the connection and retry.")).toBeTruthy();
  expect(firstView.getByRole("region", { name: "Sync articles to GitHub" }).closest("details")).toBeNull();
  expect(firstView.getByText("Local commit saved · waiting to push")).toBeTruthy();
  expect(firstView.getByText("example/fixture").parentElement?.textContent).toBe("example/fixture · main · 0123456789ab");
  firstView.unmount();

  const reopened = render(<Blog invoke={invoke} />);
  fireEvent.click(await reopened.findByRole("button", { name: "Version sync" }));
  expect(await reopened.findByText("Retry sends the existing commit.")).toBeTruthy();
  fireEvent.click(reopened.getByRole("button", { name: "Choose blog folder" }));
  expect(await reopened.findByText("b.md")).toBeTruthy();
  expect(reopened.queryByRole("button", { name: "Retry push" })).toBeNull();
  fireEvent.click(reopened.getByRole("button", { name: "Choose blog folder" }));
  fireEvent.click(await reopened.findByRole("checkbox", {name:"I approve this push and any deployment it triggers."}));
  fireEvent.click(await reopened.findByRole("button", { name: "Retry push" }));
  expect(await reopened.findByText("Changes pushed")).toBeTruthy();
  expect(reopened.queryByText("Local commit saved · waiting to push")).toBeNull();
  expect(vi.mocked(invoke).mock.calls.map(([request]) => request).filter(request => request.action === "push")).toEqual([
    { action: "push", site: first.root, confirmationId: "sync-review", owners: ["a.md"], paths: ["a.md"], deletions: [] },
    { action: "push", site: first.root, confirmationId: "retry-review", owners: [], paths: [], deletions: [] },
  ]);
  expect(vi.mocked(invoke).mock.calls.every(([{ action }]) => !/publish|deploy/i.test(action))).toBe(true);
});

it.each([
  ["blog_git_upstream", "The current branch has no matching GitHub upstream."],
  ["blog_git_push_diverged", "The local and GitHub branches differ."],
  ["blog_git_remote_unavailable", "Could not reach the GitHub remote."],
])("keeps local editing available after %s", async (code, description) => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/first", paths: ["a.md"], framework: "astro", homepagePicks: false,
    changedPaths: [], pendingPush: true, pendingReview, gitAvailable: true };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "push") throw new Error(code);
    throw new Error(`Unexpected action ${request.action}`);
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(await view.findByRole("checkbox", {name:"I approve this push and any deployment it triggers."}));
  fireEvent.click(await view.findByRole("button", { name: "Retry push" }));
  await waitFor(() => expect(view.getByRole("status").textContent).toContain(description));
  expect(view.getByText("Local commit saved · waiting to push")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "New article" }));
  expect(await view.findByLabelText("Title")).toBeTruthy();
});

it.each(["astro", "hugo"] as const)("recovers an unsaved %s article across a fresh editor mount", async (framework) => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/recovery-" + framework, paths: ["recover.md"], framework,
    homepagePicks: false, changedPaths: [], pendingPush: false,
  };
  let disk = "---\ntitle: Original\nslug: recover\n" +
    (framework === "astro" ? "pubDate: 2026-12-01\n" : "date: 2026-12-01\n") +
    "custom: keep\n---\nOriginal body\n";
  const original = disk;
  const invoke = vi.fn(async (request) => {
    if (request.action === "list") return site;
    if (request.action === "read") return disk;
    if (request.action === "save") {
      expect(request.expected).toBe(disk);
      disk = request.text;
      return disk;
    }
    throw Error("unexpected request");
  });
  const first = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await first.findByRole("button", { name: "recover.md" }));
  fireEvent.change(await first.findByLabelText("Markdown text"), {
    target: { value: "保留 **当前草稿**\n\n<FrameworkComponent />\n" },
  });
  expect(first.getByText("Unsaved changes")).toBeTruthy();
  expect(disk).toBe(original);
  first.unmount();

  const second = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await second.findByRole("button", { name: "recover.md" }));
  const restore = await second.findByRole("button", { name: "Restore local copy" });
  expect((second.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toContain("Original body");
  fireEvent.click(restore);
  expect((second.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toContain("<FrameworkComponent />");
  fireEvent.change(second.getByLabelText("Markdown text"), {
    target: { value: "保留 **当前草稿**\n\nSecond session" },
  });
  second.unmount();

  const resumed = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await resumed.findByRole("button", { name: "recover.md" }));
  fireEvent.click(await resumed.findByRole("button", { name: "Restore local copy" }));
  expect((resumed.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toContain("Second session");
  fireEvent.click(resumed.getByRole("button", { name: "Save article" }));
  await resumed.findByText("Article saved locally");
  expect(disk).toContain("custom: keep");
  expect(disk).toContain("保留 **当前草稿**");
  expect(disk).toContain("Second session");
  resumed.unmount();

  const third = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await third.findByRole("button", { name: "recover.md" }));
  await third.findByLabelText("Markdown text");
  expect(third.queryByRole("button", { name: "Restore local copy" })).toBeNull();
});

it("preserves a new article across a failed recovery write and a filename conflict", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/new-recovery", paths: [], framework: "astro",
    homepagePicks: false, changedPaths: [], pendingPush: false };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "save") throw Error("blog_file_changed");
    throw Error("Unexpected operation");
  });
  async function start() {
    const view = render(<Blog invoke={invoke as Invoke} />);
    fireEvent.click(await view.findByText("New article"));
    await view.findByLabelText("Title");
    return view;
  }
  const first = await start();
  fireEvent.change(first.getByLabelText("Title"), { target: { value: "Note" } });
  fireEvent.change(first.getByLabelText("Article slug"), { target: { value: "note" } });
  fireEvent.change(first.getByLabelText("Markdown text"), { target: { value: "Unpublished text" } });
  first.unmount();

  const second = await start();
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("Quota exceeded"); });
  try {
    fireEvent.click(second.getByText("Restore local copy"));
    await second.findByText("Local recovery storage is unavailable.");
    fireEvent.click(second.getByText("Save article"));
    await second.findByText(/Choose another article slug/);
    expect(second.queryByLabelText("New draft slug")).toBeNull();
    expect(invoke.mock.calls.find(([r]) => r.action === "save")?.[0]).toMatchObject({
      path: "note.md", expected: null,
    });
  } finally {
    write.mockRestore();
    second.unmount();
  }
  const third = await start();
  fireEvent.click(third.getByText("Restore local copy"));
  expect((third.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("Unpublished text");
});

it("keeps edits made in another window after the recovery prompt appeared", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/two-windows", paths: ["note.md"], framework: "astro",
    homepagePicks: false, changedPaths: [], pendingPush: false };
  let disk = "---\ntitle: Note\nslug: note\npubDate: 2026-12-01\n---\nOriginal\n";
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return disk;
    if (request.action === "save") {
      disk = request.text;
      return disk;
    }
    throw Error("Unexpected operation");
  }) as Invoke;
  async function open() {
    const view = render(<Blog invoke={invoke} />);
    const panel = within(view.container);
    fireEvent.click(await panel.findByRole("button", { name: "note.md" }));
    const body = await panel.findByLabelText("Markdown text");
    return { panel, body, close: view.unmount };
  }
  const first = await open();
  fireEvent.change(first.body, { target: { value: "Snapshot" } });
  const second = await open();
  const restore = await second.panel.findByText("Restore local copy");
  fireEvent.change(first.body, { target: { value: "Later edit in first window" } });
  first.close();
  fireEvent.click(restore);
  fireEvent.click(second.panel.getByText("Save article"));
  await second.panel.findByText("Article saved locally");
  expect(disk).toContain("Snapshot");
  second.close();
  const reopened = await open();
  fireEvent.click(await reopened.panel.findByText("Restore local copy"));
  expect((reopened.body as HTMLTextAreaElement).value).toBe("Later edit in first window");
  expect(reopened.panel.getByText(/The file changed since this copy/)).toBeTruthy();
});

it("restores a stale copy for recovery without replacing the current file version", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/stale-recovery", paths: ["recover.md"], framework: "astro",
    homepagePicks: false, changedPaths: [], pendingPush: false,
  };
  const original = "---\ntitle: Original\nslug: recover\npubDate: 2026-12-01\n---\nOriginal body\n";
  let disk = original;
  const invoke = vi.fn(async (request) => {
    if (request.action === "list") return site;
    if (request.action === "read") return disk;
    if (request.action === "save") {
      if (request.expected !== disk) throw Error("blog_file_changed");
      disk = request.text;
      return disk;
    }
    throw Error("unexpected request");
  });
  const first = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await first.findByRole("button", { name: "recover.md" }));
  fireEvent.change(await first.findByLabelText("Markdown text"), { target: { value: "My unsaved copy" } });
  first.unmount();

  disk = original.replace("Original body", "From another machine");
  const second = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await second.findByRole("button", { name: "recover.md" }));
  fireEvent.click(await second.findByRole("button", { name: "Restore local copy" }));
  expect(second.getByText(/The file changed since this copy/)).toBeTruthy();
  fireEvent.click(second.getByRole("button", { name: "Save article" }));
  await second.findByText(/The article changed on disk/);
  expect(disk).toContain("From another machine");
  expect((second.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe("My unsaved copy");
  expect(invoke.mock.calls.find(([request]) => request.action === "save")?.[0].expected).toBe(original);
});

it("opens the legacy publishing profile and switches sites without publishing or losing an article draft", async () => {
  setLocale("en");
  const makeSite = (root: string): Site => ({ root, framework: "astro", paths: [], homepagePicks: false, changedPaths: [], pendingPush: false });
  const invoke = vi.fn(async request => makeSite(request.action === "choose" ? "C:/second" : "C:/first")) as Invoke;
  const config = (host: string) => ({
    wechat: { appId: "", appSecretSet: true, siteUrl: "", author: "", thumbImagePath: null, openComment: false, fansCanComment: false },
    blog: { host, username: "", passwordSet: true, remoteDir: "", sourceDir: null },
  });
  const fetcher = vi.fn(async (input: string) => new Response(JSON.stringify(config(new URL(input).searchParams.get("siteRoot") || "library"))));
  vi.stubGlobal("fetch", fetcher);
  try {
    const view = render(<Blog invoke={invoke} sceneId="writing" />);
    fireEvent.click(await view.findByRole("button", { name: "New article" }));
    const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: "unsaved" } });
    fireEvent.click(await view.findByRole("button", { name: "Settings" }));
    fireEvent.click(view.getByRole("button", { name: "Publishing settings" }));
    // The profile selector can show the folder before its configuration arrives.
    const expectHost = (value: string) =>
      waitFor(() => expect((view.getByLabelText("Host") as HTMLInputElement).value).toBe(value));
    await expectHost("C:/first");
    expect(body.value).toBe("unsaved");
    act(() => window.dispatchEvent(new Event("zicode:blog-publishing")));
    await expectHost("library");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      fireEvent.click(view.getByRole("button", { name: "Choose blog folder" }));
      await expectHost("C:/second");
    } finally { confirm.mockRestore(); }
    expect(fetcher.mock.calls.map(([url]) => new URL(url).searchParams.get("siteRoot"))).toEqual(["C:/first", "", "C:/second"]);
    expect(fetcher.mock.calls.every(([url]) => new URL(url).searchParams.get("sceneId") === "writing")).toBe(true);
    expect(vi.mocked(invoke).mock.calls.map(([r]) => r.action)).toEqual(["list", "choose"]);
  } finally { vi.unstubAllGlobals(); }
});it("confirms a saved site's library upload separately and sends only the reviewed target", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture", framework: "astro", paths: [], homepagePicks: false, changedPaths: [], pendingPush: false };
  const blog = { host: "fixture.invalid", username: "editor", remoteDir: "/posts" };
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST"
    ? { uploaded: 3 }
    : { wechat: { appId: "", author: "", siteUrl: "", openComment: false }, blog: { ...blog, passwordSet: true } })));
  vi.stubGlobal("fetch", fetcher);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    const view = render(<Blog invoke={vi.fn(async () => site) as Invoke} sceneId="writing" />);
    fireEvent.click(await view.findByRole("button", { name: "Settings" }));
    fireEvent.click(await view.findByRole("button", { name: "Publishing settings" }));
    await view.findByDisplayValue("fixture.invalid");
    const upload = view.getByRole("button", { name: "Upload Articles library to this server" }) as HTMLButtonElement;
    fireEvent.click(upload);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("editor@fixture.invalid"));
    expect(fetcher).toHaveBeenCalledTimes(1);
    confirm.mockReturnValue(true);
    fireEvent.click(upload);
    await view.findByText("Published 3 files to blog");
    const [url, options] = fetcher.mock.calls[1];
    expect(new URL(url).pathname).toBe("/v2/articles/blog/publish");
    expect(JSON.parse(String(options?.body))).toEqual({ sceneId: "writing", siteRoot: site.root, confirmedTarget: blog });
    fireEvent.change(view.getByDisplayValue("fixture.invalid"), { target: { value: "changed.invalid" } });
    expect(upload.disabled).toBe(true);
  } finally {
    confirm.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("distinguishes a verified GitHub commit from the blog edits still on disk", async () => {
  setLocale("en");
  const site: Site = { root: "C:/fixture/blog", framework: "astro", paths: ["draft.md"], changedPaths: ["draft.md"],
    pendingPush: false, homepagePicks: false, gitAvailable: true };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "releaseReview") return {
      repository: "example/fixture", branch: "main", commit: "a".repeat(40), workflows: ["site.yml"],
    };
    throw Error("Unexpected action");
  }) as Invoke;
  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  const summary = await view.findByText("Publish with GitHub Actions");
  summary.closest("details")!.open = true;
  fireEvent.click(view.getByRole("button", { name: "Verify pushed commit" }));
  await view.findByText("site.yml");
  expect(view.queryByText("Local changes are not included in this commit. Review and push them before deploying updates.")).toBeTruthy();
  expect(vi.mocked(invoke).mock.calls.map(([request]) => request.action)).toEqual(["list", "releaseReview"]);
});

it("keeps the isolated editor available without opening desktop settings or a folder picker", async () => {
  setLocale("en");
  const site: Site = { root: "sample", paths: [], homepagePicks: false, changedPaths: [], pendingPush: false };
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  try {
    const view = render(<Blog invoke={vi.fn(async () => site) as Invoke} isolated />);
    fireEvent.click(await view.findByRole("button", { name: "New article" }));
    expect(await view.findByLabelText("Markdown text")).toBeTruthy();
    act(() => { window.dispatchEvent(new Event("zicode:blog-publishing")); });
    expect(view.queryByText("Choose blog folder")).toBeNull();
    expect(view.queryByText("Publishing settings")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});
