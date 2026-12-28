import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale, t } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { LocalSiteBuild } from "./LocalSiteBuild";
import { messageForError } from "./messages";

afterEach(cleanup);

it.each([
  ["astro", "Astro", "edit"],
  ["hugo", "Hugo", "switch"],
] as const)("retires a reviewed %s preview when the editor changes (%s, %s)", async (framework, engine, operation) => {
  setLocale("en");
  const root = "C:/fixture/review-" + framework;
  const site: Site = {
    root, framework, paths: ["one.md", "two.md"], homepagePicks: false, changedPaths: [],
    pendingPush: false, localPublishing: true, defaultHomepage: { path: "index.html", status: "missing" },
  };
  const prepared: string[] = [];
  const calls = vi.fn(async request => {
    switch (request.action) {
      case "list": return site;
      case "listLocalPublications": return [];
      case "read": return `---\ntitle: Story\npubDate: 2026-01-01\n---\nBody of ${request.path}`;
      case `${framework}BuildStatus`: return { state: "idle" };
      case `prepare${engine}Build`:
        prepared.push(request.text);
        return { id: "review-" + prepared.length, engine, executable: "fixture", source: root,
          configName: "fixture", files: [request.path], previewArticle: request.path };
      case `discard${engine}Build`: return null;
      case `start${engine}Build`: return { state: "completed", previewOnly: true, previewBuildId: "preview" };
      default: throw Error("Unexpected action " + request.action);
    }
  });
  const view = render(<Blog invoke={calls as Invoke} />);
  fireEvent.click(await view.findByText("one.md"));
  const body = await view.findByLabelText("Markdown text") as HTMLTextAreaElement;
  if (operation === "edit") fireEvent.change(body, { target: { value: "Earlier text" } });
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByText("Review current article for site preview"));
  const confirm = await view.findByText("Confirm preview build") as HTMLButtonElement;
  expect(confirm.disabled).toBe(false);
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  if (operation === "edit") fireEvent.change(body, { target: { value: "Latest text" } });
  else {
    fireEvent.click(view.getByText("two.md"));
    await waitFor(() => expect(body.value).toBe("Body of two.md"));
  }
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  expect(confirm.disabled).toBe(true);
  expect(view.getByRole("alert").textContent).toContain("Cancel this review");
  fireEvent.click(confirm);
  expect(calls.mock.calls.some(([request]) => request.action.startsWith("start"))).toBe(false);
  fireEvent.click(view.getByText("Cancel build review"));
  const prepare = await view.findByText("Review current article for site preview");
  expect(calls).toHaveBeenCalledWith({ action: `discard${engine}Build`, site: root, confirmationId: "review-1" });
  fireEvent.click(prepare);
  fireEvent.click(await view.findByText("Confirm preview build"));
  await view.findByText("Site preview build is ready");
  expect(prepared[1]).toContain(body.value);
  expect(calls).toHaveBeenCalledWith({ action: `start${engine}Build`, site: root, confirmationId: "review-2" });
  expect(calls.mock.calls.every(([request]) => !["save", "confirmLocalPublish", "push"].includes(request.action))).toBe(true);
});

it.each([true, false])("invalidates a normal build review after saving (refresh succeeds: %s)", async refresh => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/saved-review-" + refresh, framework: "astro", paths: ["one.md"],
    homepagePicks: false, changedPaths: [], pendingPush: false, localPublishing: true,
    defaultHomepage: { path: "index.html", status: "missing" },
  };
  let saved = false;
  const calls = vi.fn(async request => {
    switch (request.action) {
      case "list":
        if (saved && !refresh) throw Error("blog_read_failed");
        return site;
      case "read": return "---\ntitle: One\npubDate: 2026-01-01\n---\nOriginal";
      case "listLocalPublications": return [];
      case "astroBuildStatus": return { state: "idle" };
      case "prepareAstroBuild": return { id: "build", engine: "Astro", executable: "fixture",
        source: site.root, configName: "fixture", files: ["one.md"] };
      case "save":
        saved = true;
        return request.text;
      default: throw Error("Unexpected action " + request.action);
    }
  });
  const view = render(<Blog invoke={calls as Invoke} />);
  fireEvent.click(await view.findByText("one.md"));
  const body = await view.findByLabelText("Markdown text");
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByText("Choose Astro toolchain and review build"));
  const confirm = await view.findByText("Confirm local build") as HTMLButtonElement;
  expect(confirm.disabled).toBe(false);
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  fireEvent.change(body, { target: { value: "New content" } });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(view.getByText("Save article"));
  await view.findByText(/Article saved locally/);
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  expect(confirm.disabled).toBe(true);
  expect(view.getByRole("alert").textContent).toContain("Cancel this review");
  expect(calls.mock.calls.some(([request]) => request.action === "startAstroBuild")).toBe(false);
});

it("leaves a cancelled picker unopened, discards an unconfirmed Astro review and cancels the confirmed job", async () => {
  setLocale("zh-CN");
  const site = "C:/offline/studio-site";
  const prepareName = "选择 Astro 工具链并核对构建范围";
  let choices = 0;
  let state = "idle";
  let id: string | undefined;
  const currentStatus = () => ({
    id,
    state,
    error: null,
    diagnostics: "",
    buildId: null,
    files: null,
  });
  const invoke = vi.fn(async (request) => {
    switch (request.action) {
      case "astroBuildStatus":
        return currentStatus();
      case "prepareAstroBuild":
        choices += 1;
        if (choices === 1) return null;
        return {
          id: `review-${choices}`,
          engine: "Astro 5.16.6 / Bun 1.4.3 (Windows x64)",
          executable: "C:/tools/bun.exe",
          source: site,
          configName: "astro.config.mjs",
          files: ["astro.config.mjs", "src/pages/index.astro"],
        };
      case "discardAstroBuild":
        return null;
      case "startAstroBuild":
        id = request.confirmationId;
        state = "running";
        return currentStatus();
      case "cancelAstroBuild":
        state = "cancelled";
        return currentStatus();
      default:
        throw new Error("unexpected action");
    }
  });

  const onBuild = vi.fn();
  const run = async (action: () => Promise<void>) => action();
  const props = {
    site,
    framework: "astro" as const,
    disabled: false,
    invoke: invoke as Invoke,
    run,
    onBuild,
  };
  const view = render(<LocalSiteBuild {...props} dirty={false} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith({ action: "astroBuildStatus", site }));
  fireEvent.click(view.getByRole("button", { name: prepareName }));
  await waitFor(() => expect(choices).toBe(1));
  expect(view.queryByRole("button", { name: "确认本地构建" })).toBeNull();

  fireEvent.click(view.getByRole("button", { name: prepareName }));
  const confirm = (await view.findByRole("button", { name: "确认本地构建" })) as HTMLButtonElement;
  view.rerender(<LocalSiteBuild {...props} dirty={true} />);
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(invoke.mock.calls.some(([request]) => request.action === "startAstroBuild")).toBe(false);
  fireEvent.click(view.getByRole("button", { name: "取消本次构建核对" }));
  expect(invoke).toHaveBeenCalledWith({
    action: "discardAstroBuild",
    site,
    confirmationId: "review-2",
  });
  expect((view.getByRole("button", { name: prepareName }) as HTMLButtonElement).disabled).toBe(
    true,
  );

  view.rerender(<LocalSiteBuild {...props} dirty={false} />);
  fireEvent.click(view.getByRole("button", { name: prepareName }));
  fireEvent.click(await view.findByRole("button", { name: "确认本地构建" }));
  const cancelBuild = await view.findByRole("button", { name: "取消本地构建" });
  expect(onBuild).toHaveBeenLastCalledWith(null, true, null);
  expect(view.queryByRole("button", { name: prepareName })).toBeNull();
  fireEvent.click(cancelBuild);
  expect(invoke).toHaveBeenCalledWith({
    action: "cancelAstroBuild",
    site,
    confirmationId: "review-3",
  });
  expect((await view.findByRole("status")).textContent).toBe("站点构建已取消");
  expect(onBuild).toHaveBeenLastCalledWith(null, false, null);
});

it("explains rejected Astro configurations in the blog with the current locale", async () => {
  setLocale("zh-CN");
  const site: Site = {
    root: "C:/offline/site-with-integration",
    paths: [],
    framework: "astro",
    homepagePicks: false,
    changedPaths: [],
    pendingPush: false,
    localPublishing: true,
    defaultHomepage: { path: "dist/index.html", status: "missing" },
  };
  const invoke = vi.fn(async ({ action }) => {
    if (action === "list") return site;
    if (action === "astroBuildStatus") return { state: "idle", buildId: null };
    if (action === "prepareAstroBuild") throw new Error("blog_build_unsupported_config");
    throw new Error("unexpected action");
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "发布中心" }));
  fireEvent.click(view.getByText("导出到本地目录与历史复查"));
  expect(view.getByText("请在外部构建 Astro，然后在这里发布现有静态文件。")).toBeTruthy();
  expect(view.getByRole("button", { name: "将已构建站点发布到目录" })).toBeTruthy();
  fireEvent.click(view.getByText("选择 Astro 工具链并核对构建范围"));
  const notice = await view.findByText(/使用集成、服务端适配器或自定义路径的站点请在外部构建/);
  expect(notice.closest('[role="status"]')).not.toBeNull();
  expect(view.getByText("请在外部构建 Astro，然后在这里发布现有静态文件。")).toBeTruthy();
  expect(view.getByRole("button", { name: "将已构建站点发布到目录" })).toBeTruthy();
  expect(invoke.mock.calls.some(([request]) => request.action === "startAstroBuild")).toBe(false);
  expect(t(messageForError("blog_build_dependency_unverified", "astro"))).toContain(
    "无法核验 Astro 工具链依赖",
  );
  expect(t(messageForError("blog_build_engine_unverified", "hugo"))).toContain("Hugo 0.170.1");
});

it("shows a readable real Astro failure and keeps the article editable", async () => {
  setLocale("en");
  const root = "C:/synthetic/astro";
  const original = "---\ntitle: Original\n---\nOriginal body\n";
  const site: Site = {
    root,
    paths: ["original.md"],
    framework: "astro",
    homepagePicks: false,
    changedPaths: [],
    pendingPush: false,
    localPublishing: true,
    defaultHomepage: { path: "dist/index.html", status: "missing" },
  };
  const failure =
    "Astro process exited (0xC0000409).\n\u001b[33m[WARN] [vite]\u001b[39m Building static entrypoints...";
  let state = "idle";
  const invoke = vi.fn(async ({ action }) => {
    switch (action) {
      case "list":
        return site;
      case "read":
        return original;
      case "astroBuildStatus":
        return state === "running"
          ? {
              state: "failed",
              error: "blog_build_failed",
              diagnostics: failure,
              buildId: null,
              files: null,
            }
          : { state: "idle", error: null, diagnostics: "", buildId: null, files: null };
      case "prepareAstroBuild":
        return {
          id: "review",
          engine: "Astro",
          executable: "owned bun",
          source: root,
          configName: "astro.config.mjs",
          files: [],
        };
      case "startAstroBuild":
        state = "running";
        return { id: "review", state, error: null, diagnostics: "", buildId: null, files: null };
      default:
        throw Error(`unexpected ${action}`);
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "original.md" }));
  await view.findByLabelText("Markdown text");
  fireEvent.click(await view.findByRole("button", { name: "Publishing" }));
  fireEvent.click(view.getByRole("button", { name: "Choose Astro toolchain and review build" }));
  fireEvent.click(await view.findByRole("button", { name: "Confirm local build" }));
  await waitFor(() => expect(view.getByText("Build output log")).toBeTruthy());
  fireEvent.click(view.getByText("Build output log"));
  const log = view.container.querySelector(".blog-build-log");
  expect(log?.textContent).toContain("Astro process exited (0xC0000409).");
  expect(log?.textContent).toContain("[WARN] [vite] Building static entrypoints...");
  expect(log?.textContent).not.toContain("\u001b");
  fireEvent.click(await view.findByRole("button", { name: "Back to editor" }));
  fireEvent.change(view.getByLabelText("Markdown text"), {
    target: { value: "Unsaved after failure" },
  });
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe(
    "Unsaved after failure",
  );
  expect(invoke.mock.calls.some(([request]) => request.action === "save")).toBe(false);
});
