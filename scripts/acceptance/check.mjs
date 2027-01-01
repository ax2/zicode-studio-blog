import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { setLocale, t } from "@zicode/studio-sdk";
import { setupBlogApp } from "../../src/index";
import { sampleSite } from "./site.mjs";
import { testBlog } from "./probe.mjs";

const binary = resolve(
  process.env.CARGO_TARGET_DIR || "native/target",
  "debug",
  process.platform === "win32" ? "studio-blog-dev.exe" : "studio-blog-dev",
);

async function checkConflict(app, site) {
  const open = async (path) => {
    const entry = await screen.findByTitle(path, { selector: ".entry" });
    await waitFor(() => expect(entry.disabled).toBe(false));
    fireEvent.click(entry);
    await waitFor(() => expect(entry.getAttribute("aria-current")).toBe("page"));
    return screen.findByLabelText(t("Markdown text"));
  };
  app.renderContent(document.body);
  const body = await open("guide/post.md");
  fireEvent.change(body, { target: { value: "My local edit\n" } });
  site.changeArticleExternally();
  fireEvent.click(screen.getByText(t("Save article")));
  const slug = await screen.findByLabelText(t("New draft slug"));
  site.verify();
  async function copy(name) {
    fireEvent.change(slug, { target: { value: name } });
    await screen.findByText(`guide/${name}.md`, { selector: ".blog-draft-copy code" });
    fireEvent.click(screen.getByText(t("Save a draft copy")));
  }
  await copy("ref");
  await screen.findByText(t("A file with this name already exists. Choose another draft slug."));
  site.verify();
  await copy("副本");
  await screen.findByText(t("Draft copy saved locally"));
  site.expectDraftCopy();
  site.verify();
  app.destroy();

  app.renderContent(document.body);
  const saved = await open("guide/副本.md");
  expect(saved.value).toBe("My local edit\n");
  fireEvent.click(screen.getByRole("button", { name: t("Properties") }));
  expect((await screen.findByRole("checkbox", { name: t("Draft") })).checked).toBe(true);
  await open("guide/post.md");
  await waitFor(() => expect(screen.getByLabelText(t("Markdown text")).value).toContain("# Externally updated"));
  expect(screen.queryByText(t("Restore local copy"))).toBeNull();
  site.verify();
}

async function checkMissingArticle(app, site) {
  fireEvent.change(screen.getByLabelText(t("Markdown text")), { target: { value: "Unfinished edit\n" } });
  app.destroy();
  site.renameArticleExternally();
  app.renderContent(document.body);
  const recover = await screen.findByText(t("Recover local drafts"), { exact: false, selector: "button" });
  await waitFor(() => expect(recover.disabled).toBe(false));
  // jsdom has no native modal implementation.
  const prototype = HTMLDialogElement.prototype;
  try {
    prototype.showModal = function () { this.open = true; };
    prototype.close = function () { this.open = false; };
    fireEvent.click(recover);
    await screen.findByText("guide/post.md", { selector: "dialog code" });
    const input = screen.getByLabelText(t("New draft slug"));
    const save = screen.getByText(t("Save a draft copy"));
    fireEvent.change(input, { target: { value: "moved" } });
    await screen.findByText("guide/moved.md", { selector: ".blog-draft-copy code" });
    await waitFor(() => expect(save.matches(":disabled")).toBe(false));
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toBe(t("A file with this name already exists. Choose another draft slug."));
    site.verify();
    fireEvent.change(input, { target: { value: "recovered" } });
    await screen.findByText("guide/recovered.md", { selector: ".blog-draft-copy code" });
    fireEvent.click(save);
    await screen.findByText(t("Draft copy saved locally"));
    site.expectRecoveredCopy();
    site.verify();
    app.destroy();
    app.renderContent(document.body);
    await screen.findByTitle("guide/recovered.md");
    expect(screen.queryByText(t("Recover local drafts"), { exact: false })).toBeNull();
  } finally {
    app.destroy();
    delete prototype.showModal;
    delete prototype.close;
  }
}

async function checkMovedFolder(app, site) {
  app.renderContent(document.body);
  const entry = await screen.findByTitle("guide/moved.md");
  await waitFor(() => expect(entry.disabled).toBe(false));
  fireEvent.click(entry);
  await waitFor(() => expect(screen.getByLabelText(t("Markdown text")).value).toContain("# Externally updated"));
  fireEvent.change(screen.getByLabelText(t("Markdown text")), { target: { value: "Still editing\n" } });
  site.moveGuideExternally();
  const save = screen.getByRole("button", { name: t("Save article") });
  await waitFor(() => expect(save.disabled).toBe(false));
  fireEvent.click(save);
  const slug = await screen.findByLabelText(t("New draft slug"));
  site.verify();
  async function copy(name, path) {
    fireEvent.change(slug, { target: { value: name } });
    await screen.findByText(path, { selector: ".blog-draft-copy code" });
    fireEvent.click(screen.getByText(t("Save a draft copy")));
  }
  await copy("rescued", "guide/rescued.md");
  await screen.findByText(t("The file could not be saved. Check its permissions."));
  site.verify();
  fireEvent.click(screen.getByLabelText(t("Save in the top-level article folder")));
  await copy("draft", "draft.md");
  await screen.findByText(t("A file with this name already exists. Choose another draft slug."));
  site.verify();
  await copy("rescued", "rescued.md");
  await screen.findByText(t("Draft copy saved locally"));
  site.expectTopLevelCopy();
  site.verify();
  app.destroy();
  app.renderContent(document.body);
  const rescued = await screen.findByTitle("rescued.md");
  await waitFor(() => expect(rescued.disabled).toBe(false));
  fireEvent.click(rescued);
  await waitFor(() => expect(screen.getByLabelText(t("Markdown text")).value).toBe("Still editing\n"));
  expect(screen.queryByText(t("Restore local copy"))).toBeNull();
  site.verify();
}

it.each([
  "astro",
  "hugo",
])("reviews and edits a temporary %s site through the native host", async (framework) => {
  setLocale(framework === "hugo" ? "zh-CN" : "en");
  const host = spawn(binary, ["--acceptance"], { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(host, "close");
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const unexpected = [],
    saves = [];
  async function next() {
    const line = await lines.next();
    if (line.done) throw Error("Blog native host stopped responding");
    return JSON.parse(line.value);
  }
  async function invoke(request) {
    // Expose the desktop preflight panel without installing or running a site generator.
    if (request.action === `${framework}BuildStatus`) return { state: "idle" };
    if (!["list", "read", "save", "imageUsage", "listLocalPublications"].includes(request.action)) {
      unexpected.push(request.action);
      throw Error(`Unexpected operation: ${request.action}`);
    }
    if (request.action === "read" || request.action === "save") {
      const expected = framework === "astro" ? "src/content/blog" : "content/posts";
      if (request.collection !== expected) unexpected.push("unscoped " + request.action);
    }
    if (request.action === "save") saves.push(request.path);
    host.stdin.write(`${JSON.stringify(request)}\n`);
    const { data, error } = await next();
    if (error) throw Error(error);
    return request.action === "list" ? { ...data, localPublishing: true } : data;
  }
  const app = setupBlogApp(invoke, () => "acceptance", { isolated: true });
  let root;
  try {
    ({ root } = await next());
    const site = sampleSite(root, framework);
    for (const phase of ["first", "restart"]) {
      app.renderContent(document.body);
      const report = await testBlog(phase, "debug-site", (count) => expect(saves).toHaveLength(count));
      app.destroy();
      expect(report.framework.toLowerCase()).toBe(framework);
      expect(unexpected).toEqual([]);
      expect(saves).toEqual(["pictures.md", "guide/ref.md", "guide/ref.md"]);
      site.verify();
      if (phase === "first") site.correctPermalink();
    }
    await checkConflict(app, site);
    expect(saves.slice(3)).toEqual(["guide/post.md", "guide/ref.md", "guide/副本.md"]);
    await checkMissingArticle(app, site);
    expect(saves.slice(6)).toEqual(["guide/moved.md", "guide/recovered.md"]);
    await checkMovedFolder(app, site);
    expect(saves.slice(8)).toEqual(["guide/moved.md", "guide/rescued.md", "draft.md", "rescued.md"]);
    expect(unexpected).toEqual([]);
  } finally {
    app.destroy();
    host.stdin.end();
    const [code] = await closed;
    expect(code).toBe(0);
  }
  expect(existsSync(root)).toBe(false);
}, 45000);
