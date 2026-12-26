// Disposable synthetic site for rehearsing a release. The sender and receiver
// communicate only through the TLS fixture, with independent, in-memory keys.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directory, writeNew } from "../files.mjs";
import { host } from "../host.mjs";
import { seedSite, starterSites } from "../sites.mjs";
import { githubFixture } from "./github-fixture.mjs";
import { receiver } from "./receiver.mjs";

const root = mkdtempSync(join(tmpdir(), "studio-demo-"));
const sourceDir = realpathSync(directory(join(root, "Studio Demo")));
seedSite(sourceDir, starterSites[0]);
writeNew(sourceDir, "dist/index.html", "<!doctype html><title>Studio Demo</title><h1>First release</h1>");
writeNew(sourceDir, "dist/blog/winter-ferry/index.html", "<h1>Winter ferry</h1>");
writeNew(sourceDir, "dist/private/index.html", "excluded");
writeNew(sourceDir, "dist/novels/sample.png", "excluded");

const relay = await githubFixture(root);
const server = await receiver(relay.server);
const editor = await host({
  home: join(root, "editor"), port: 0, sites: [sourceDir], pickFolder: null,
  deploy: { ...relay.authors[0], sourceDir },
});
console.log("Synthetic data only. Editor", editor.url, "Origin", server.url);
let stopping = false;
let timer;
async function poll() {
  try {
    const result = await server.poll();
    if (result.state === "verified" || result.state === "rejected") console.log(result.state, result.current);
  } catch { console.error("Demo receiver failed"); }
  if (!stopping) timer = setTimeout(poll, 2000);
}
async function close() {
  if (stopping) return;
  stopping = true;
  process.stdin.pause();
  clearTimeout(timer);
  await editor.close();
  await server.close();
  await relay.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
process.once("SIGINT", close);
process.once("SIGTERM", close);
process.stdin.on("data", input => { if (input.toString().trim() === "stop") void close(); });
await poll();
