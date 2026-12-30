import assert from "node:assert/strict";
import { linkSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import { digest, directory, writeNew } from "../files.mjs";
import { git } from "../sync.mjs";
import { scanOutput } from "../deploy/manifest.mjs";
import { acceptPages, packPages, unpackPages } from "../deploy/runner-pages.mjs";
import { buildPages, cacheKey, checkPush, checkWorker } from "../deploy/self-hosted.mjs";

const parent = "a".repeat(40), sha = "b".repeat(40);
function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "blog-runner-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  return root;
}

test("self-hosted jobs have independent clean checkouts, private caches and a pinned worker", () => {
  const workflow = parse(readFileSync(new URL("../deploy/examples/self-hosted.yml.example", import.meta.url), "utf8"));
  const { build, deliver } = workflow.jobs;
  assert.deepEqual(Object.keys(workflow.on), ["push"]);
  assert.deepEqual(workflow.on.push.branches, ["main"]);
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.equal(deliver.needs, "build");
  assert.equal(deliver.environment, "blog-staging");
  assert.notEqual(build["runs-on"].group, deliver["runs-on"].group);
  assert.notEqual(build.env.BLOG_RUNNER_CACHE, deliver.env.BLOG_RUNNER_CACHE);
  for (const job of [build, deliver]) {
    assert.deepEqual(job.steps[0].with, { clean: true, "persist-credentials": false, "fetch-depth": 2 });
    for (const step of job.steps.filter(s => s.uses)) assert.match(step.uses, /@[a-f0-9]{40}$/);
  }
  assert.doesNotMatch(JSON.stringify(build), /secrets|SIGNING_KEY|RELAY_TOKEN|WORKER_SHA|environment/);
  assert.doesNotMatch(JSON.stringify(deliver), /npm |bun |cargo |astro-incremental|actions\/cache/);
  const steps = deliver.steps;
  assert.ok(steps.at(-3).env.BLOG_WORKER_SHA256);
  assert.match(steps.at(-3).run, /prepare/);
  assert.doesNotMatch(JSON.stringify(steps.slice(0, -2)), /secrets\./);
  assert.match(steps.at(-2).run, /auto\.mjs/);
  assert.match(steps.at(-1).run, /accept/);
});

test("cache depends on the exact parent and lock, both roles reject a mixed push", async t => {
  const root = scratch(t);
  const site = directory(join(root, "astro-site"));
  await git(root, ["init", "--initial-branch=main"]);
  for (const file of ["package.json", "package-lock.json"]) writeNew(site, file, "{}");
  async function commit() {
    await git(root, ["add", "--all"]);
    await git(root, ["commit", "-m", "fixture"]);
    return git(root, ["rev-parse", "HEAD"]);
  }
  const before = await commit();
  writeNew(site, "src/content/blog/first.md", "hello");
  const head = await commit();
  await checkPush(root, head, before);
  await assert.rejects(checkPush(root, head, parent));
  const key = cacheKey(site, head);
  assert.notEqual(key, cacheKey(site, before));
  writeFileSync(join(site, "package-lock.json"), "changed");
  assert.notEqual(key, cacheKey(site, head));
  writeNew(site, "src/content/blog/second.md", "hello");
  const mixed = await commit();
  await assert.rejects(checkPush(root, mixed, head));
  rmSync(join(site, "src/content/blog/first.md"));
  await assert.rejects(checkPush(root, await commit(), mixed));
});

test("cold full build isolates public hard links and seeds the next Astro cache", async t => {
  const root = scratch(t);
  const dir = directory(join(root, "astro-site")), cache = join(root, "cache"), tmp = directory(join(root, "tmp"));
  for (const file of ["package.json", "package-lock.json"]) writeNew(dir, file, "{}");
  writeNew(dir, "public/cover.png", "original");
  const calls = [];
  await buildPages({ root, dir, cache, tmp, sha, before: parent }, args => {
    calls.push(args);
    if (args[0] === "ci") directory(join(dir, "node_modules/.astro"));
    else {
      directory(join(dir, ".astro"));
      writeNew(dir, "dist/index.html", "hello");
      linkSync(join(dir, "public/cover.png"), join(dir, "dist/cover.png"));
    }
  });
  assert.deepEqual(calls, [["ci"], ["run", "build"]]);
  assert.equal(readFileSync(join(cache, "key"), "utf8"), cacheKey(dir, sha));
  writeFileSync(join(dir, "public/cover.png"), "changed");
  assert.equal(readFileSync(join(cache, "dist/cover.png"), "utf8"), "original");
  const staging = join(tmp, "staging");
  await unpackPages(join(tmp, "transfer"), join(root, "unused"), staging, sha, parent);
  assert.deepEqual(await scanOutput(join(staging, "dist")), await scanOutput(join(cache, "dist")));
});

async function fixture(t) {
  const root = scratch(t);
  const pages = directory(join(root, "build")), cache = join(root, "private");
  const dist = directory(join(pages, "dist")), first = join(root, "first"), stage = join(root, "stage");
  writeNew(dist, "index.html", "hello");
  writeNew(dist, "category/旧/index.html", "category");
  writeNew(dist, "cover.png", "unchanged");
  writeNew(dist, "extra/cover.png", "unchanged");
  const original = await scanOutput(dist);
  assert.equal(packPages(pages, first, parent, original), 3);
  await unpackPages(first, cache, stage, parent, null);
  const site = directory(join(root, "site"));
  renameSync(join(stage, "dist"), join(site, "dist"));
  acceptPages(site, cache, stage, parent);
  renameSync(join(dist, "category/旧"), join(dist, "category/新"));
  writeFileSync(join(dist, "index.html"), "updated");
  const files = await scanOutput(dist);
  const artifact = join(root, "transfer"), next = join(root, "next");
  assert.equal(packPages(pages, artifact, sha, files, parent, original), 2);
  return { cache, artifact, files, next, restore: () => unpackPages(artifact, cache, next, sha, parent) };
}

test("only changed blobs cross jobs, including a renamed category and a removed path", async t => {
  const { files, restore, next } = await fixture(t);
  await restore();
  assert.deepEqual(await scanOutput(join(next, "dist")), files);
});

test("wrong event, unsafe name, damaged payload or corrupted local baseline fails before signing", async t => {
  const { cache, artifact, next } = await fixture(t);
  await assert.rejects(unpackPages(artifact, cache, next, parent, sha));
  await assert.rejects(unpackPages(artifact, cache, next, sha, sha));
  const index = join(artifact, "pages.json");
  const data = JSON.parse(readFileSync(index));
  data.files[0].path = "../outside.html";
  writeFileSync(index, JSON.stringify(data));
  await assert.rejects(unpackPages(artifact, cache, next, sha, parent));
  const bad = await fixture(t);
  writeFileSync(join(bad.artifact, bad.files.find(f => f.path === "index.html").sha256), "corrupt");
  await assert.rejects(bad.restore());
  const stale = await fixture(t);
  writeFileSync(join(stale.cache, "dist/cover.png"), "wrong");
  await assert.rejects(stale.restore());
});

test("only the provisioned worker with the pinned digest is eligible", t => {
  const target = scratch(t);
  const path = process.platform === "win32" ? "debug/studio-blog-dev.exe" : "debug/studio-blog-dev";
  writeNew(target, path, "fixture");
  const expected = digest("fixture");
  checkWorker(target, expected);
  assert.throws(() => checkWorker(target, undefined));
  writeFileSync(join(target, path), "replaced");
  assert.throws(() => checkWorker(target, expected));
});
