import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { directory } from "../files.mjs";
import { git } from "../sync.mjs";

const template = parse(readFileSync(new URL("../deploy/examples/auto-push.yml.example", import.meta.url), "utf8"));

function runStep(job, root, env) {
  const step = template.jobs[job].steps.find(s => s.run?.startsWith("node --input-type=module"));
  const input = step.run.match(/<<'JS'\n([\s\S]+)\nJS\s*$/)[1];
  return spawnSync(process.execPath, ["--input-type=module"], {
    input, cwd: root, windowsHide: true, encoding: "utf8",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(root, "empty.gitconfig"), ...env },
  });
}

test("staging workflow accepts one post and its images, excluding code, deleted files and stale bases", async t => {
  const root = mkdtempSync(join(tmpdir(), "auto-workflow-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  assert.deepEqual(template.on.push.branches, ["main"]);
  assert.deepEqual(template.permissions, { contents: "read" });
  assert.equal(template.jobs.deliver.needs, "build");
  const cache = template.jobs.build.steps.find(step => step.id === "images");
  assert.equal(cache.if, "vars.BLOG_IMAGE_CACHE == 'true'");
  assert.equal(cache.with.path, "${{ runner.temp }}/blog-images");
  assert.match(cache.with.key, /astro-site\/public/);
  assert.doesNotMatch(cache.with.key, /src\/content/);
  const prior = template.jobs.build.steps.find(step => step.id === "previous");
  assert.equal(prior.if, "vars.BLOG_ASTRO_INCREMENTAL == 'true'");
  assert.match(prior.with.key, /github\.event\.before/);
  assert.equal(prior.with["restore-keys"], undefined);
  assert.doesNotMatch(JSON.stringify(template.jobs.deliver), /blog-images|image-cache\.mjs|astro-incremental|astro-pages/);
  assert.equal(template.jobs.deliver.environment, "blog-staging");
  assert.doesNotMatch(JSON.stringify(template.jobs.build), /secrets|SIGNING_KEY|RELAY_TOKEN/);
  await git(root, ["init", "--initial-branch=main"]);
  await git(root, ["commit", "--allow-empty", "-m", "base"]);
  const posts = directory(join(root, "astro-site/src/content/blog"));
  const assets = directory(join(root, "astro-site/public/images"));
  async function check(allowed) {
    const BEFORE = await git(root, ["rev-parse", "HEAD"]);
    await git(root, ["add", "--all"]);
    await git(root, ["commit", "-m", "push"]);
    assert.equal(runStep("build", root, { BEFORE }).status, allowed ? 0 : 1);
  }
  writeFileSync(join(posts, "post.md"), "post");
  writeFileSync(join(assets, "image.png"), "image");
  await check(true);
  assert.equal(runStep("build", root, { BEFORE: "0".repeat(40) }).status, 1);
  writeFileSync(join(posts, "second.md"), "post");
  writeFileSync(join(posts, "post.md"), "edited");
  await check(false);
  rmSync(join(posts, "second.md"));
  await check(false);
  writeFileSync(join(posts, "post.md"), "update");
  writeFileSync(join(root, "astro-site/astro.config.mjs"), "not allowed");
  await check(false);
  const profile = runStep("deliver", root, { RUNNER_TEMP: root, GITHUB_WORKSPACE: root,
    SOURCE: "studio-test/site", SOURCE_ID: "41", RELAY: "studio-test/relay", RELAY_ID: "42",
    SOURCE_TOKEN: "fake-source", RELAY_TOKEN: "fake-relay", SIGNING_KEY: "dummy", AUTHOR_PUBLIC: "author", RECEIVER_PUBLIC: "server" });
  assert.equal(profile.status, 0);
  assert.equal(profile.stdout, "");
  const json = readFileSync(join(root, "blog-signer/profile.json"), "utf8");
  assert.doesNotMatch(json, /fake-source|fake-relay|dummy/);
  assert.equal(JSON.parse(json).role, "automation");
  assert.equal(JSON.parse(json).sourceGuard.repositoryId, 41);
});
