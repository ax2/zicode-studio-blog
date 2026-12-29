// Only the repository's own templates and synthetic posts. Never run a linked site's code here.
// This separately exercises the prebuilt dist/ workflow. It does not certify Windows AppContainer.
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { digest, directory, writeNew } from "./files.mjs";
import { project } from "./worker.mjs";
import { autoFixture } from "./deploy/auto-fixture.mjs";
import { githubFixture } from "./deploy/github-fixture.mjs";
import { receiver } from "./deploy/receiver.mjs";
import { workspace } from "./workspace.mjs";

test("the bundled Astro starter renders with the pinned CLI and imports as a prebuilt site", { timeout: 180000 }, async t => {
  const tools = join(project, ".cache/standalone-engines/astro-fixed");
  const pins = readFileSync(join(project, "native/src/blog_workspace/astro_build.rs"), "utf8");
  function pinned(key, path) {
    const file = join(tools, path);
    const hash = digest(readFileSync(file));
    assert.ok(pins.includes('const ' + key + ': &str = "' + hash + '";'), "Unexpected " + key);
    return file;
  }
  const bun = pinned("BUN", "bun.exe");
  const cli = pinned("ASTRO", "node_modules/astro/astro.js");
  const esbuild = pinned("ESBUILD", "node_modules/@esbuild/win32-x64/esbuild.exe");
  pinned("LOCK", "bun.lock");
  const temp = mkdtempSync(join(tools, "template-"));
  const profile = directory(join(temp, "temp"));
  let app, server, relay;
  t.after(async () => {
    await server?.close();
    await relay?.close();
    await app?.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  });
  app = await workspace({ home: directory(join(temp, "new-workspace")) });
  const { selected: site } = await app.invoke({ action: "sites" });
  const call = (action, input) => app.invoke({ action, site, ...input });
  const { folder, framework } = await call("list");
  assert.equal(framework, "astro");
  writeNew(folder, "package.json", '{"private":true,"type":"module","dependencies":{"astro":"5.16.6"}}');
  const env = {
    ASTRO_TELEMETRY_DISABLED: "1", CI: "1", NODE_ENV: "production", ESBUILD_BINARY_PATH: esbuild,
    TEMP: profile, TMP: profile, USERPROFILE: profile, HOME: profile, APPDATA: profile,
    LOCALAPPDATA: profile, ProgramData: profile, PATH: tools, SystemRoot: process.env.SystemRoot,
    windir: process.env.SystemRoot,
  };
  const build = dir => promisify(execFile)(bun, ["--no-install", cli, "build", "--root", dir], {
    cwd: dir, windowsHide: true, timeout: 120000, env,
  });
  await build(folder);
  const review = await call("preparePull", { external: true });
  assert.ok(!review.files.some(file => file.path.includes("coast")));
  const result = await call("confirmPull", review);
  assert.equal((await call("verifyLive")).id, result.id);
  const home = await (await fetch(review.url)).text();
  assert.match(home, /<small>Astro<\/small>/);
  assert.match(home, /冬日渡口/);
  assert.match(home, /class="lead"/);
  assert.deepEqual([...home.matchAll(/<time>([^<]+)<\/time>/g)].map(match => match[1]), [
    "2026-12-18", "2026-12-12", "2026-11-27", "2026-11-16", "2026-10-21",
  ]);
  assert.doesNotMatch(home, /轻装出行清单|沿着海岸线/);
  const post = await (await fetch(review.url + "blog/winter-ferry/")).text();
  assert.match(post, /冬日渡口/);
  assert.match(post, /2026-12-18/);
  assert.equal((await fetch(review.url + "blog/field-kit/")).status, 404);

  // Exercise the actual article submission and a separate clean Astro build.
  const path = "winter-ferry.md";
  const { collection } = await call("list");
  const expected = await call("read", { path, collection });
  await call("save", { path, collection, expected, text: expected + "\n\nAstro delivery test\n" });
  const owners = [path];
  const plan = await call("preview", { paths: owners });
  await call("push", { paths: plan.paths, owners, deletions: [], confirmationId: plan.reviewId });
  relay = await githubFixture(temp);
  server = await receiver({ ...relay.server, protectArticles: true, probePaths: ["blog/winter-ferry/"] });
  const job = autoFixture(temp, join(temp, "new-workspace", site, "replica"), relay, async (dir, scratch, artifact) => {
    const source = join(scratch, "astro-site");
    cpSync(dir, source, { recursive: true });
    writeNew(source, "package.json", readFileSync(join(folder, "package.json")));
    await build(source);
    cpSync(join(source, "dist"), join(artifact, "dist"), { recursive: true });
  });
  const pushed = await job.tick();
  const verified = await server.poll();
  assert.equal(verified.state, "verified");
  assert.equal(verified.current, pushed.version);
  const live = await (await fetch(server.url + "blog/winter-ferry/")).text();
  assert.match(live, /Astro delivery test/);
  assert.equal((await fetch(server.url + "blog/field-kit/")).status, 404);
});
