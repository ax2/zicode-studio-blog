import assert from "node:assert/strict";
import { appendFileSync, existsSync, linkSync, readdirSync, utimesSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { brotliDecompressSync, deflateRawSync } from "node:zlib";
import { parse } from "yaml";
import { digest, directory, writeNew } from "../files.mjs";
import { git } from "../sync.mjs";
import { stageArtifact } from "../deploy/auto-delivery.mjs";
import { releaseSnapshot, scanOutput } from "../deploy/manifest.mjs";
import { acceptPages, packPages, readPages, unpackPages } from "../deploy/runner-pages.mjs";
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
  assert.equal(steps.at(-2).env.COMPRESS_BLOCKS, "${{ vars.BLOG_COMPRESS_BLOCKS }}");
  assert.match(steps.at(-2).run, /auto\.mjs[\s\S]+--runner/);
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
  await buildPages({ root, dir, cache, tmp, sha, before: parent }, (args, env) => {
    calls.push(args);
    if (args[0] === "ci") directory(join(dir, "node_modules/.astro"));
    else {
      assert.equal(env.NODE_COMPILE_CACHE, join(dir, "node_modules/.cache/studio-compile"));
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

test("cold warm-up isolates its output and a failed warm-up never seeds the cache", async t => {
  for (const fail of [false, true]) {
    const root = scratch(t), dir = directory(join(root, "astro-site"));
    const cache = join(root, "cache"), tmp = directory(join(root, "tmp"));
    for (const name of ["package.json", "package-lock.json"]) writeNew(dir, name, "{}");
    const npm = args => {
      if (args[0] === "ci") return directory(join(dir, "node_modules"));
      directory(join(dir, ".astro"));
      const dist = directory(join(dir, "dist"));
      writeNew(dist, "index.html", "full");
      writeNew(dist, "search-index.json", JSON.stringify([{ slug: "new" }, { slug: "middle" }, { slug: "old" }]));
      writeNew(dist, "blog/middle/index.html", "full article");
      writeNew(dist, "_astro/BlogPost.astro_astro_type_script_index_0_lang.a.js",
        'import("./mermaid.core.b.js");import("./preload-helper.c.js")');
      for (const name of ["mermaid.core.b.js", "preload-helper.c.js"]) writeNew(dist, "_astro/" + name, "code");
    };
    let warmed = 0;
    await buildPages({ root, dir, cache, tmp, sha, before: parent }, npm, async (cwd, slug) => {
      warmed++;
      assert.equal(slug, "middle");
      writeNew(cwd, "dist-inc/index.html", "warm");
      if (fail) throw Error("incomplete");
      writeFileSync(join(directory(join(cwd, "node_modules/.astro")), "data-store.json"), "primed");
    });
    assert.equal(warmed, 1);
    assert.equal(existsSync(join(cache, "key")), !fail);
    if (!fail) assert.equal(readFileSync(join(cache, "node_modules/.astro/data-store.json"), "utf8"), "primed");
    const staged = join(root, "staged");
    await unpackPages(join(tmp, "transfer"), join(root, "unused"), staged, sha, parent);
    assert.equal(readFileSync(join(staged, "dist/index.html"), "utf8"), "full");
  }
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

async function packedFixture(t) {
  const root = scratch(t);
  const build = directory(join(root, "build")), dir = directory(join(root, "site"));
  const dist = directory(join(build, "dist")), cache = join(root, "cache");
  const first = join(root, "first"), stage = join(root, "stage");
  writeNew(dist, "index.html", "home");
  writeNew(dist, "blog/secret/index.html", "not public");
  writeNew(dist, "category/旧/index.html", "old");
  writeNew(dist, "photo.png", "image");
  for (let i = 0; i < 16; i++) writeNew(dist, "blog/post-" + i + "/index.html", "正文 " + i);
  const original = await scanOutput(dist);
  packPages(build, first, parent, original);
  assert.equal(readdirSync(first).length, 3);
  const then = new Date(Date.now() - 60000);
  utimesSync(join(first, "html.br"), then, then);
  await unpackPages(first, cache, stage, parent, null);
  assert.throws(() => stageArtifact(dir, stage, parent));
  const prior = stageArtifact(dir, stage, parent, true)();
  acceptPages(dir, cache, stage, parent);
  renameSync(join(dist, "category/旧"), join(dist, "category/新"));
  writeNew(dist, "blog/new/index.html", "added");
  writeFileSync(join(dist, "index.html"), "updated");
  const files = await scanOutput(dist);
  const artifact = join(root, "transfer"), next = join(root, "next");
  assert.equal(packPages(build, artifact, sha, files, parent, original), 3);
  assert.deepEqual(readdirSync(artifact).sort(), ["html.br", "pages.json"]);
  return { dir, build, files, cache, next, prior, artifact, restore: () => unpackPages(artifact, cache, next, sha, parent) };
}

test("packed delta matches the full site, preserves freshness and applies the same visibility checks", async t => {
  const { dir, build, next, prior, restore } = await packedFixture(t);
  await restore();
  const pages = stageArtifact(dir, next, sha, true);
  const loaded = pages();
  assert.equal(loaded.get("index.html").data.toString(), "updated");
  assert.equal(loaded.get("category/新/index.html").data.toString(), "old");
  assert.ok(!loaded.has("category/旧/index.html"));
  const path = "blog/post-1/index.html";
  assert.equal(loaded.get(path).mtimeMs, prior.get(path).mtimeMs);
  assert.ok(loaded.get("index.html").mtimeMs > loaded.get(path).mtimeMs);
  const list = { framework: "astro", collection: "src/content/blog", paths: ["post-1.md", "secret.md"],
    catalog: { "post-1.md": {}, "secret.md": { draft: true } } };
  const worker = { call: async msg => msg.action === "list" ? list : { used: {}, unused: [] } };
  const snapshot = (dir, pages) => releaseSnapshot({ ...list, worker, dir, pages, pushSource: digest("push") },
    { external: true }, { channel: "test", exclude: ["category/"] });
  const full = await snapshot(build);
  const result = await snapshot(dir, pages);
  assert.equal(result.id, full.id);
  assert.equal(result.input, full.input);
  assert.ok(!result.manifest.files.some(f => /secret|category/.test(f.path)));
  list.collectionGuard = true;
  writeNew(dir, "src/content/blog/post-1.md", "new source");
  assert.equal((await snapshot(dir, pages)).articles.rows[0].reason, "stale");
  appendFileSync(join(next, "html.deflate"), "tampered after staging");
  await assert.rejects(snapshot(dir, pages), /blog_publish_changed/);
});

test("packed pages reject missing, extra or corrupt bytes and stale parent metadata", async t => {
  for (const damage of [
    ({ artifact }) => writeFileSync(join(artifact, "html.br"), ""),
    ({ artifact }) => {
      const name = join(artifact, "pages.json");
      const index = JSON.parse(readFileSync(name));
      index.files.find(f => f.path === "index.html").sha256 = digest("wrong");
      writeFileSync(name, JSON.stringify(index));
    },
    ({ artifact }) => appendFileSync(join(artifact, "html.br"), "extra"),
    ({ cache }) => writeFileSync(join(cache, "html.deflate"), "bad parent"),
    ({ cache }) => {
      const name = join(cache, "html.json");
      const data = JSON.parse(readFileSync(name));
      writeFileSync(name, JSON.stringify({ ...data, sha }));
    },
  ]) {
    const fixture = await packedFixture(t);
    damage(fixture);
    await assert.rejects(fixture.restore(), /blog_publish_changed/);
  }
});

test("private links inside packed HTML still block publication", async t => {
  const { build, dir, next, cache, files, restore } = await packedFixture(t);
  await restore();
  stageArtifact(dir, next, sha, true);
  acceptPages(dir, cache, next, sha);
  writeFileSync(join(build, "dist/index.html"), '<a href="/blog/secret/">draft</a>');
  const transfer = join(build, "transfer"), staging = join(build, "stage");
  const head = "c".repeat(40);
  packPages(build, transfer, head, await scanOutput(join(build, "dist")), sha, files);
  await unpackPages(transfer, cache, staging, head, sha);
  assert.throws(() => readPages(staging, parent));
  const pages = stageArtifact(dir, staging, head, true);
  const list = { framework: "astro", collection: "src/content/blog", paths: ["secret.md"], catalog: { "secret.md": { draft: true } } };
  const worker = { call: async msg => msg.action === "list" ? list : { used: {}, unused: [] } };
  const result = await releaseSnapshot({ ...list, dir, pages, worker, pushSource: digest("push") },
    { external: true }, { channel: "test" });
  assert.deepEqual(result.flagged, ["index.html"]);
});


test("asset-only deltas keep the verified pages and their original timestamps", async t => {
  const { build, dir, next, cache, files, restore } = await packedFixture(t);
  await restore();
  const prior = stageArtifact(dir, next, sha, true)();
  acceptPages(dir, cache, next, sha);
  writeFileSync(join(build, "dist/photo.png"), "new image");
  const transfer = join(build, "transfer"), staging = join(build, "stage");
  const head = "d".repeat(40);
  assert.equal(packPages(build, transfer, head, await scanOutput(join(build, "dist")), sha, files), 1);
  await unpackPages(transfer, cache, staging, head, sha);
  assert.deepEqual(readPages(staging, head), prior);
  assert.equal(readFileSync(join(staging, "dist/photo.png"), "utf8"), "new image");
  renameSync(join(staging, "html.json"), join(staging, "missing"));
  assert.throws(() => stageArtifact(dir, staging, head, true), /blog_publish_changed/);
});

test("a signer upgrade can still consume the previous deflate page stream", async t => {
  const { artifact, next, restore } = await packedFixture(t);
  const manifest = join(artifact, "pages.json");
  const old = JSON.parse(readFileSync(manifest));
  assert.equal(old.format, 3);
  writeFileSync(manifest, JSON.stringify({ ...old, format: 2 }));
  const data = brotliDecompressSync(readFileSync(join(artifact, "html.br")));
  writeFileSync(join(artifact, "html.deflate"), deflateRawSync(data));
  rmSync(join(artifact, "html.br"));
  await restore();
  assert.equal(readPages(next, sha).get("index.html").data.toString(), "updated");
});
