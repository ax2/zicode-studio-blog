import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { jsonFile } from "../files.mjs";
import { bundle } from "../bundle.mjs";
import { host } from "../host.mjs";
import { githubFixture } from "./github-fixture.mjs";
import { receiver } from "./receiver.mjs";
import { autoFixture } from "./auto-fixture.mjs";

const root = mkdtempSync(join(tmpdir(), "studio-auto-"));
const home = join(root, "editor");
const stop = new AbortController();
const close = () => { stop.abort(); process.stdin.pause(); };
process.once("SIGINT", close);
process.once("SIGTERM", close);
process.stdin.on("data", input => { if (input.toString().trim() === "stop") close(); });

async function loop(task, name) {
  while (!stop.signal.aborted) {
    try {
      const result = await task();
      if (!["unchanged", "empty"].includes(result.state))
        console.log(name, result.state, result.commit || "", result.version || result.current, result.error || "");
    } catch (error) {
      console.error(name, /^blog_\w+$/.test(error.message) ? error.message : "blog_deploy_failed");
    }
    await delay(2000, undefined, { signal: stop.signal }).catch(() => {});
  }
}

let relay, server, editor;
try {
  const clientDir = join(root, "client");
  await bundle({ clientDir });
  relay = await githubFixture(root);
  server = await receiver({ ...relay.server, protectArticles: true });
  editor = await host({ home, port: 0, pickFolder: null }, clientDir);
  const { selected } = jsonFile(home, "workspace.json");
  const job = autoFixture(root, join(home, selected, "replica"), relay);
  console.log("本机自动交付演练 · 仅「山海手记」· 关闭后清除样例");
  console.log("写作台", editor.url);
  console.log("模拟站点", server.url);
  console.log("等待首次 verified，再在写作台点「发布本篇 → 同步到本地副本」。仅保存不会更新站点。");
  await Promise.all([loop(job.tick, "构建与交付"), loop(() => server.poll(), "接收端")]);
} finally {
  await editor?.close();
  await server?.close();
  await relay?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
