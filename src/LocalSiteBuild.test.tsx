import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale, t } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { LocalSiteBuild } from "./LocalSiteBuild";
import { messageForError } from "./messages";

afterEach(cleanup);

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
  fireEvent.click(await view.findByText("站点详情"));
  expect(view.getByText("请在外部构建 Astro，然后在这里发布现有静态文件。")).toBeTruthy();
  expect(view.getByRole("button", { name: "将已构建站点发布到目录" })).toBeTruthy();
  fireEvent.click(view.getByText("选择 Astro 工具链并核对构建范围"));
  const notice = await view.findByText(/使用集成、服务端适配器或自定义路径的站点请在外部构建/);
  expect(notice.getAttribute("role")).toBe("status");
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
  fireEvent.click(view.getByText("Site details"));
  fireEvent.click(view.getByRole("button", { name: "Choose Astro toolchain and review build" }));
  fireEvent.click(await view.findByRole("button", { name: "Confirm local build" }));
  await waitFor(() => expect(view.getByText("Build output log")).toBeTruthy());
  fireEvent.click(view.getByText("Build output log"));
  const log = view.container.querySelector(".blog-build-log");
  expect(log?.textContent).toContain("Astro process exited (0xC0000409).");
  expect(log?.textContent).toContain("[WARN] [vite] Building static entrypoints...");
  expect(log?.textContent).not.toContain("\u001b");
  fireEvent.change(view.getByLabelText("Markdown text"), {
    target: { value: "Unsaved after failure" },
  });
  fireEvent.click(view.getByText("Site details"));
  expect((view.getByLabelText("Markdown text") as HTMLTextAreaElement).value).toBe(
    "Unsaved after failure",
  );
  expect(invoke.mock.calls.some(([request]) => request.action === "save")).toBe(false);
});
