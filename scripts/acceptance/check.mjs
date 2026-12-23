import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { setupBlogApp } from "../../src/index";
import { sampleSite } from "./site.mjs";
import { testBlog } from "./probe.mjs";

const binary = resolve(
  process.env.CARGO_TARGET_DIR || "native/target",
  "debug",
  process.platform === "win32" ? "studio-blog-dev.exe" : "studio-blog-dev",
);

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
  } finally {
    app.destroy();
    host.stdin.end();
    const [code] = await closed;
    expect(code).toBe(0);
  }
  expect(existsSync(root)).toBe(false);
}, 45000);
