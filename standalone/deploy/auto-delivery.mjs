// This entry is for a trusted, separate signing job. No editor RPC, repository
// build script, or ordinary publisher profile can opt into automatic delivery.
import { existsSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { bytes, fail, fingerprint } from "../files.mjs";
import { git } from "../sync.mjs";
import { fileWorker } from "../worker.mjs";
import { publisher } from "./publisher.mjs";
import { readManifest } from "./protocol.mjs";

const changed = () => fail("blog_publish_changed");

export function pushIdentity(config, event) {
  const { automation, sourceGuard, protectArticles, store } = config;
  if (!automation || !sourceGuard?.upstream || !store || protectArticles !== true ||
      event.GITHUB_ACTIONS !== "true" || event.GITHUB_EVENT_NAME !== "push" ||
      event.GITHUB_REPOSITORY !== automation.repository ||
      event.GITHUB_REPOSITORY_ID !== String(automation.repositoryId) ||
      event.GITHUB_REF !== "refs/heads/" + sourceGuard.branch ||
      !/^[a-f0-9]{40}$/.test(event.GITHUB_SHA)) fail("blog_deploy_config");
  return fingerprint(["github-push-v1", automation.repositoryId, sourceGuard.branch, event.GITHUB_SHA]);
}

// Both checkout and artifact are fresh, separate job directories. Never
// overlay another build or use a stale output already present in the checkout.
export function stageArtifact(dir, artifact, commit) {
  const output = join(artifact, "dist");
  const stamp = "studio-site-build.json";
  if (!lstatSync(artifact).isDirectory() || !lstatSync(output).isDirectory() ||
      bytes(artifact, "commit.txt").toString().trim() !== commit || existsSync(join(dir, "dist"))) changed();
  if (existsSync(join(artifact, stamp))) {
    if (bytes(artifact, stamp).length > 8 * 1024 * 1024) changed();
    mkdirSync(join(dir, ".astro"));
    renameSync(join(artifact, stamp), join(dir, ".astro", stamp));
  }
  renameSync(output, join(dir, "dist"));
}

async function checkHead(config, commit, signal) {
  const { root, upstream } = config.sourceGuard;
  if (await git(root, ["rev-parse", "HEAD"], { signal }) !== commit ||
      await upstream(signal) !== commit) changed();
}

// The manifest carries an opaque source identity. A rerun after a lost reply
// finds the same instruction even if a rebuild would have new timestamps.
async function previous(config, status, identity, signal) {
  if (status.state === "empty") return;
  const { source } = await readManifest(config, status.version, signal);
  if (status.operation === "rollback") fail("blog_auto_rollback");
  if (source === identity) return status;
  if (status.state === "pending") fail("blog_deploy_pending");
}

export async function deliverPush(config, event, data) {
  const pushSource = pushIdentity(config, event);
  const commit = event.GITHUB_SHA;
  const signal = AbortSignal.timeout(120000);
  await checkHead(config, commit, signal);
  const dir = config.sourceDir;
  const worker = fileWorker(dir);
  let writer;
  try {
    const { framework, collection } = await worker.call({ action: "list" });
    if (framework !== "astro" || !collection) fail("blog_invalid_site");
    const output = join(dir, "dist");
    const root = config.sourceGuard.root;
    // A tracked output tree must never be mistaken for this run's artifact.
    const path = relative(root, output).split(sep).join("/");
    if (await git(root, ["ls-files", "--", path], { signal })) changed();
    writer = publisher({ dir, worker, framework, collection, data, pushSource }, config);
    const base = await writer.status();
    const existing = await previous(config, base, pushSource, signal);
    if (existing) return existing;
    if (writer.progress().error === "blog_deploy_uncertain") fail("blog_deploy_uncertain");
    writer.prepare({ external: true });
    const review = await writer.settled();
    if (review.phase === "error") fail(review.error);
    if (review.phase !== "review" || review.blocked || review.sourceCheck?.state !== "synced" ||
        review.sourceCheck.head !== commit || !review.articles.counts.included) fail("blog_auto_review");
    if ((await writer.status()).id !== base.id) changed();
    // publisher rechecks the source branch, worktree, output hashes, hidden
    // articles and channel head again during upload and before signing.
    writer.confirm({ confirmationId: review.confirmationId, approved: true });
    const result = await writer.settled();
    if (result.phase !== "submitted") throw Object.assign(Error(result.error ?? "blog_publish_changed"), { id: result.id });
    return { state: "pending", id: result.id, version: result.target };
  } finally {
    await writer?.close();
    await worker.close();
  }
}

// Only a matching signed receipt verifies deployment. Never re-submit because
// the server is slow, unavailable, or has already moved to another command.
export async function waitForReceipt(config, data, submitted, signal, interval = 15000) {
  const writer = publisher({ data }, config);
  try {
    for (;;) {
      signal.throwIfAborted();
      const status = await writer.status();
      if (status.id !== submitted.id || status.version !== submitted.version) changed();
      if (status.state !== "pending") return status;
      await delay(interval, undefined, { signal });
    }
  } finally { await writer.close(); }
}
