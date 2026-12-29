import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { blankArticle, type Framework } from "./article";
import { checkArticleLinks } from "./articleLinks";
import { Blog, type Invoke, type Site } from "./index";

afterEach(cleanup);

function sample(framework: Framework): Site {
  return {
    framework, root: "C:/fixture/local", paths: ["guide/write.md", "guide/start.md", "page/index.md", "draft.md"],
    collection: framework === "astro" ? "src/content/blog" : "content/posts",
    catalog: { "guide/start.md": { title: "Start", urlSlug: "intro", categories: [], tags: [] } },
    changedPaths: [], homepagePicks: false, pendingPush: false,
  };
}

function source(path: string) {
  return `---\ntitle: Page\ndraft: ${String(path === "draft.md")}\n---\n# 入门 指南\n## 选项\n## 选项`;
}

it.each(["astro", "hugo"] as const)("checks %s source paths, decoded anchors, aliases and drafts without reading external URL or code", async framework => {
  const site = sample(framework);
  const read = vi.fn(async ({ path }) => source(path));
  const prefix = framework === "astro" ? "blog" : "posts";
  const body = [
    "# 本地标题", "[同页](#本地标题) [开始](./start.md#入门-指南) [标题](../page/#%E9%80%89%E9%A1%B9)",
    `[别名](/${prefix}/intro/?lang=zh#选项-1)`, "[旧页](../deleted.md) [草稿](/draft)",
    "[错误](./start.md#未找到)", "[外部](https://example.invalid) [邮件](mailto:a@example.test)",
    "[外部](//example.invalid) ![图](missing.md) [资源](/other.pdf)",
    "~~~md", "[代码](ignored.md)", "~~~", "\u0060[代码](ignored.md)\u0060", "",
    "    [代码](ignored.md)", "", "> - [引文][bad]", "", "[bad]: ../gone.md",
  ].join("\r\n");
  const result = await checkArticleLinks(site, site.paths[0], { ...blankArticle(), body }, read as Invoke, new AbortController().signal);
  expect(result.checked).toBe(8);
  expect(result.findings.map(item => [item.problem, item.line])).toEqual([
    ["missing", 4], ["draft", 4], ["anchor", 5], ["missing", 15],
  ]);
  expect(result.findings.map(item => body.replace(/\r/g, "").slice(item.start, item.end)))
    .toEqual(["[旧页](../deleted.md)", "[草稿](/draft)", "[错误](./start.md#未找到)", "[引文][bad]"]);
  expect(read.mock.calls.map(([request]) => request.path)).toEqual(["guide/start.md", "page/index.md", "draft.md"]);
});

it("separates unreadable pages and ambiguous routes and never passes traversal to read", async () => {
  const site = sample("hugo");
  site.paths.push("intro.md");
  const read = vi.fn(async () => { throw Error("offline"); });
  const body = "[escape](../../secret.md) [bad](%FF) [ambiguous](/intro) [none](/draft) [other](/draft#test)";
  const report = await checkArticleLinks(site, site.paths[0], { ...blankArticle(), body }, read as Invoke, new AbortController().signal);
  expect(report.findings.map(item => item.problem)).toEqual(["missing", "missing", "ambiguous", "unreadable", "unreadable"]);
  expect(read.mock.calls).toEqual([[{ action: "read", site: site.root, path: "draft.md" }]]);
});

it("stops reading further catalog entries when preview closes", async () => {
  const site = sample("hugo");
  const controller = new AbortController();
  const read = vi.fn(async () => {
    controller.abort();
    return source("draft.md");
  });
  const body = "[first](/draft) [second](./start.md)";
  await expect(checkArticleLinks(site, site.paths[0], { ...blankArticle(), body }, read as Invoke, controller.signal))
    .rejects.toMatchObject({ name: "AbortError" });
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(["astro", "hugo"] as const)("returns to the exact unsaved %s Markdown link from the preview without writing", async framework => {
  setLocale("en");
  const site = sample(framework);
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return source(request.path);
    throw Error("unexpected action");
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "guide/write.md" }));
  const editor = await view.findByRole("textbox", { name: "Markdown text" }) as HTMLTextAreaElement;
  const body = "🚀 未保存\n[同名](./start.md#选项)\n[同名](./start.md#未知)";
  fireEvent.change(editor, { target: { value: body } });
  fireEvent.click(view.getByRole("button", { name: "Markdown preview" }));
  expect(view.queryByText("Check article links")).toBeNull();
  fireEvent.click(await view.findByText(/Links checked/));
  fireEvent.click(await view.findByRole("button", { name: /Body line 3.*Heading not found/ }));
  expect(document.activeElement).toBe(editor);
  expect(editor.value).toBe(body);
  expect(body.slice(editor.selectionStart, editor.selectionEnd)).toBe("[同名](./start.md#未知)");
  expect(invoke.mock.calls.map(([request]) => request.action)).toEqual(["list", "read", "read"]);
});

it.each(["astro", "hugo"] as const)("uses the opened %s article route when the catalog predates a file change", async framework => {
  setLocale("en");
  const site = sample(framework);
  site.catalog!["guide/start.md"].customUrl = "/previous.html";
  const invoke = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read") return "---\ntitle: Start\nslug: start\nurlSlug: updated\nurl: /current.html\n---\n# 说明";
    throw Error("unexpected action");
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Start" }));
  const editor = await view.findByRole("textbox", { name: "Markdown text" });
  fireEvent.change(editor, { target: { value: "# 说明\n[当前](/updated#说明)\n[旧地址](/intro#说明)\n[新网址](/current.html#说明)\n[旧网址](/previous.html#说明)" } });
  fireEvent.click(view.getByRole("button", { name: "Markdown preview" }));
  expect(view.queryByText("Check article links")).toBeNull();
  fireEvent.click(await view.findByText(/Links checked/));
  const findings = await view.findAllByRole("button", { name: /Page not found in collection/ });
  expect(findings[0].textContent).toContain("/intro#说明");
  expect(findings[1].textContent).toContain("/previous.html#说明");
  expect(view.getAllByRole("button", { name: /Body line/ })).toHaveLength(2);
  expect(invoke.mock.calls.map(([request]) => request.action)).toEqual(["list", "read"]);
});
