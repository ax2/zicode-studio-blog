// Local rehearsal only. The source is an isolated file-only replica and the
// HTTPS relay, publisher keys and visitor origin belong to this one run.
import { appendFileSync, mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { builds } from "../builds.mjs";
import { copySnapshot, directory, fail, writeNew } from "../files.mjs";
import { git } from "../sync.mjs";
import { fileWorker } from "../worker.mjs";
import { sourceGuard } from "./source-guard.mjs";
import { deliverPush, stageArtifact } from "./auto-delivery.mjs";

async function buildSample(dir, data, artifact) {
  const worker = fileWorker(dir);
  let builder;
  try {
    const { framework, collection } = await worker.call({ action: "list" });
    builder = builds({ dir, data, framework, collection, worker, id: "demo", name: "山海手记" });
    const review = await builder.prepare({});
    if (review.missingImages?.length) fail("blog_asset_missing");
    builder.start(review.id);
    while (builder.state().state === "running") await delay(50);
    const result = builder.state();
    if (!result.buildId || result.previewOnly) fail(result.error ?? "blog_build_failed");
    const output = await builder.snapshot(result.buildId);
    copySnapshot(output.dir, output.files, join(artifact, "dist"));
  } finally {
    await builder?.close();
    await worker.close();
  }
}

export function autoFixture(root, replica, relay, build = buildSample) {
  const head = () => git(replica, ["rev-parse", "refs/heads/main"]);
  relay.behavior.sourceHead = head;
  const data = directory(join(root, "automation"));
  const automation = { repository: "studio-test/site", repositoryId: 41 };
  let last;
  async function run(commit) {
    const job = mkdtempSync(join(root, "job-"));
    try {
      const dir = realpathSync.native(directory(join(job, "source")));
      // This fixture owns a local bare replica. Copy its objects without a
      // pack round trip or shared writable objects, then pin the observed tip.
      await git(job, ["clone", "--local", "--no-hardlinks", "--no-checkout", "--branch", "main",
        "--no-tags", "--", replica, dir], { fullSite: true });
      await git(dir, ["remote", "remove", "origin"]);
      if (await git(dir, ["rev-parse", "HEAD"]) !== commit) fail("blog_publish_changed");
      await git(dir, ["checkout", "main"], { fullSite: true });
      appendFileSync(join(dir, ".git/info/exclude"), "\n/dist/\n");
      const artifact = directory(join(job, "artifact"));
      await build(dir, directory(join(job, "build")), artifact);
      if (await head() !== commit) fail("blog_publish_changed");
      writeNew(artifact, "commit.txt", commit + "\n");
      stageArtifact(dir, artifact, commit);
      const guard = sourceGuard({ ...automation, root: dir, branch: "main" }, dir, false,
        relay.source.read, relay.source.transport);
      const config = { ...relay.authors[0], sourceDir: dir, automation, sourceGuard: guard, protectArticles: true };
      const event = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_REPOSITORY: automation.repository,
        GITHUB_REPOSITORY_ID: "41", GITHUB_REF: "refs/heads/main", GITHUB_SHA: commit };
      const result = await deliverPush(config, event, data);
      last = commit;
      return { ...result, commit };
    } finally {
      // Let the loopback receiver poll while the disposable checkout drains.
      await rm(job, { recursive: true, force: true, maxRetries: 5 });
    }
  }
  return {
    head, data,
    async tick() {
      const commit = await head();
      return commit === last ? { state: "unchanged", commit } : run(commit);
    },
  };
}
