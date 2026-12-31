import { createPublicKey, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { compareFiles, digest, fail, fingerprint, jsonFile, resolveFile, writeJson } from "../files.mjs";
import { isDigest, releaseSnapshot } from "./manifest.mjs";
import { command, envelope, parallel, publicStatus, readManifest, remoteStatus, validity } from "./protocol.mjs";
import { writeOnce } from "./storage.mjs";
import { removedArticles } from "./articles.mjs";
import { approvalInput, inspectSource } from "./source-guard.mjs";

function errorCode(reason) {
  if (reason?.name === "TimeoutError") return "blog_deploy_timeout";
  if (reason?.name === "AbortError") return "blog_deploy_cancelled";
  if (reason?.message === "blog_publish_too_large") return "blog_deploy_too_large";
  return /^blog_[a-z_]+$/.test(reason?.message) ? reason.message : "blog_deploy_failed";
}

// A lost response and an explicit conditional conflict both need a fresh,
// authenticated read. Identical static files can have different authors.
async function submitCommand(config, base, body, id, prepared, signal) {
  let uncertain = false;
  try {
    if (await config.store.write("channel.json", body, signal, base.etag, prepared)) return;
  } catch (error) {
    if (error.message !== "blog_deploy_uncertain") throw error;
    uncertain = true;
  }
  // The upload deadline may have caused the lost response. No more writes
  // are permitted here, but the final read still needs its own short budget.
  const read = AbortSignal.timeout(30000);
  let current;
  try {
    current = await command(config, read);
    read.throwIfAborted();
  } catch (error) {
    // Even an unreadable or untrusted response cannot disprove a commit.
    // Preserve its ID. A later status request must validate everything again.
    if (uncertain) fail("blog_deploy_uncertain");
    throw error;
  }
  if (current?.id === id) return;
  if (uncertain && (current?.id ?? null) === base.id) fail("blog_deploy_uncertain");
  fail("blog_publish_changed");
}

function changes(previous, files) {
  const delta = compareFiles(previous, files);
  const old = new Set(previous.map(entry => entry.sha256));
  const pending = new Map();
  const review = files.map(entry => {
    if (!old.has(entry.sha256)) pending.set(entry.sha256, entry);
    const change = delta[entry.path] === "added" ? "added" : delta[entry.path] === "changed" ? "changed" : "same";
    return { ...entry, change };
  });
  const removed = previous.filter(entry => delta[entry.path] === "missing").map(entry => entry.path);
  const bytes = entries => entries.reduce((sum, entry) => sum + entry.bytes, 0);
  return { files: review, removed, totalBytes: bytes(files), pending: [...pending.values()] };
}

export function publisher(site, config) {
  const { channel, store } = config;
  let task, review, progress = { phase: "idle" };
  const online = !!store;
  const url = online && new URL(config.endpoint);
  const info = { channel, online, ...(online && { host: url.host + url.pathname.slice(0, -1) }) };
  // Pin the high-water mark per workstation. Do not present an earlier signed
  // receipt as current if a cache or a restored bucket goes backwards.
  const checkpoint = "delivery-" + digest(JSON.stringify([config.endpoint, channel])) + ".json";
  let seen, submission, unreadable = false;
  if (online && site.data) {
    try {
      seen = jsonFile(site.data, checkpoint);
      if (seen !== undefined && (!Number.isSafeInteger(seen?.sequence) || seen.sequence < 0 ||
          typeof seen.acknowledged !== "boolean" || (seen.sequence ? !isDigest(seen.id) : seen.id !== null)))
        unreadable = true;
      // A profile directory can hold multiple authors or sites. Only the
      // command digest is persisted, never a reusable approval or envelope.
      const author = createPublicKey(config.signingKey).export({ type: "spki", format: "pem" });
      submission = "submission-" + fingerprint([config.endpoint, channel, config.sourceDir ?? site.dir, author]) + ".json";
      const id = jsonFile(site.data, submission, null);
      if (id !== null) {
        if (!isDigest(id)) fail("blog_deploy_invalid");
        progress = { phase: "error", error: "blog_deploy_uncertain", id };
      }
    } catch { unreadable = true; }
  }
  function forgetSubmission(id) {
    if (!submission) return;
    try {
      // A delayed status request must not clear a newer attempt.
      if (jsonFile(site.data, submission) === id) writeJson(site.data, submission, null);
    } catch {
      // A leftover digest can safely be rechecked on the next launch.
    }
  }
  function remember({ sequence, id, state }) {
    const acknowledged = state === "verified" || state === "rejected";
    if (seen) {
      if (sequence < seen.sequence || (sequence === seen.sequence &&
          (seen.id !== id || (seen.acknowledged && !acknowledged)))) fail("blog_deploy_invalid");
      if (sequence === seen.sequence && acknowledged === seen.acknowledged) return;
    }
    const updated = { sequence, id, acknowledged };
    if (site.data) writeJson(site.data, checkpoint, updated);
    seen = updated;
  }
  async function status(signal) {
    if (unreadable) fail("blog_deploy_invalid");
    const result = await remoteStatus(config, signal);
    remember(result);
    return result;
  }

  function start(phase, work) {
    if (task) fail("blog_deploy_busy");
    review = null;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)]);
    progress = { phase };
    const done = Promise.resolve().then(() => work(signal)).then(result => {
      progress = result;
    }, error => {
      const final = progress.phase === "submitting" &&
        (error?.message === "blog_deploy_uncertain" || error?.message === "blog_publish_changed");
      const code = errorCode(signal.aborted && !final ? signal.reason : error);
      progress = { phase: "error", error: code, ...(final && { id: progress.id }) };
    }).finally(() => { task = null; });
    task = { controller, done };
    return progress;
  }

  function prepare({ buildId, external, rollbackId, unpublish }) {
    if (unpublish !== undefined && (rollbackId != null || typeof unpublish !== "string" || !unpublish))
      fail("blog_deploy_articles");
    return scan({ buildId, external, unpublish }, rollbackId);
  }

  // Only the trusted push runner has a pinned source identity, no user
  // approval gap and an isolated checkout. Never take this path for UI/CLI reviews.
  function publishPush(commit, baseId) {
    if (!site.pushSource || !config.automation || !config.protectArticles || !config.sourceGuard?.upstream)
      fail("blog_deploy_config");
    return scan({ external: true }, null, { commit, baseId });
  }

  function scan(options, rollbackId, push) {
    return start("scanning", async signal => {
      const base = online ? await status(signal) : { current: null };
      if (base.state === "pending") fail("blog_deploy_pending");
      const previous = base.current ? (await readManifest(config, base.current, signal)).files : [];
      let snapshot, manifest, target, skipped, sourcePath, flagged, articles, sourceCheck, protectedPages;
      let candidate;
      if (rollbackId != null) {
        if (!online || !isDigest(rollbackId) || rollbackId !== base.previous) fail("blog_publish_changed");
        manifest = await readManifest(config, rollbackId, signal);
        target = rollbackId;
      } else {
        snapshot = await releaseSnapshot(site, options, config, signal);
        ({ manifest, skipped, flagged, articles, dir: sourcePath, id: target } = snapshot);
        sourceCheck = await inspectSource(site, articles.rows, config.sourceGuard, signal);
        options.input = approvalInput(snapshot.input, sourceCheck);
        protectedPages = removedArticles(previous.map(file => file.path), manifest.files, config.protectArticles);
      }
      // A normal publish (including automation) remains blocked. A separate
      // author review must explicitly name the single page backed by a draft.
      if (online && !push && !rollbackId && config.protectArticles) {
        candidate = snapshot.draftRemoval(protectedPages);
      }
      if (options.unpublish !== undefined) {
        if (!candidate || candidate !== options.unpublish) fail("blog_deploy_articles");
        protectedPages = [];
      }
      signal.throwIfAborted();
      const { pending, ...diff } = changes(previous, manifest.files);
      const confirmationId = randomUUID();
      const expires = Date.now() + 15 * 60 * 1000;
      const coverageBlocked = !!(config.protectArticles && articles && (articles.counts.missing || articles.counts.review));
      const blocked = !!(flagged?.length || sourceCheck?.blocked || protectedPages?.length || coverageBlocked);
      const plan = { confirmationId, expires, base, options, target, rollbackId, pending, manifest };
      if (push) {
        if (push.baseId !== base.id) fail("blog_publish_changed");
        if (!online || blocked || base.current === target || sourceCheck?.state !== "synced" ||
            sourceCheck.head !== push.commit || !articles.counts.included) fail("blog_auto_review");
        progress = { phase: "uploading" };
        return upload(plan, signal, snapshot);
      }
      if (online && base.current !== target && !blocked) review = plan;
      return { phase: "review", confirmationId, expires, current: base.current, target,
        articles, sourceCheck, protectedPages, blocked, coverageBlocked,
        candidate, unpublish: options.unpublish, rollback: !!rollbackId, source: manifest.source, sourcePath, skipped, flagged, ...diff,
        uploadBytes: rollbackId ? 0 : pending.reduce((sum, file) => sum + file.bytes, 0) };
    });
  }

  function confirm({ confirmationId, approved }) {
    if (task) fail("blog_deploy_busy");
    if (!review || review.confirmationId !== confirmationId || review.expires < Date.now() || approved !== true)
      fail("blog_publish_changed");
    const plan = review;
    return start("uploading", signal => upload(plan, signal));
  }

  async function upload(plan, signal, initial) {
    const { base, options, target, rollbackId, pending, manifest } = plan;
    // A second workstation might have delivered a version during review.
    const latest = await command(config, signal);
    if ((latest?.id ?? null) !== base.id || latest?.etag !== base.etag) fail("blog_publish_changed");
    const recheck = async () => {
      const snapshot = await releaseSnapshot(site, options, config, signal);
      const source = await inspectSource(site, snapshot.articles.rows, config.sourceGuard, signal);
      if (snapshot.id !== target || approvalInput(snapshot.input, source) !== options.input || source?.blocked ||
          snapshot.flagged.length || (config.protectArticles && (snapshot.articles.counts.missing || snapshot.articles.counts.review)))
        fail("blog_publish_changed");
      return snapshot;
    };
    const snapshot = rollbackId ? null : initial ?? await recheck();
    await store.checkConditions(signal);
    progress.total = rollbackId ? 0 : pending.length;
    progress.completed = 0;
    const load = async (file, stop = signal) => {
      const data = snapshot.pages?.get(file.path)?.data ??
        await readFile(resolveFile(snapshot.dir, file.path, snapshot.publicRoot), { signal: stop });
      if (data.length !== file.bytes || digest(data) !== file.sha256) fail("blog_publish_changed");
      return data;
    };
    const completed = () => { progress.completed++; };
    let prepared;
    if (store.stage) {
      prepared = await store.stage({ base, target, manifest, pending, load, completed }, signal);
    } else if (snapshot) {
      await parallel(pending, async (file, stop) => {
        await writeOnce(store, "blobs/" + file.sha256, await load(file, stop), stop);
        completed();
      }, signal);
      await writeOnce(store, "manifests/" + target, snapshot.raw, signal);
    }
    // Never issue an instruction for a build that changed while uploading.
    if (snapshot) await recheck();
    signal.throwIfAborted();
    const issued = Date.now();
    const body = envelope(config.signingKey, "release", channel, {
      sequence: base.sequence + 1, parent: base.id, before: base.current, version: target,
      ...(options.unpublish && { unpublish: options.unpublish }),
      operation: rollbackId ? "rollback" : "publish", issued, expires: issued + validity,
    });
    const id = digest(body);
    // Record the ID before the only write that can expose this release.
    // A process exit while the server is replying must also be recoverable.
    if (submission) writeJson(site.data, submission, id);
    progress = { phase: "submitting", id };
    try {
      await submitCommand(config, base, body, id, prepared, signal);
    } catch (error) {
      if (error.message !== "blog_deploy_uncertain") forgetSubmission(id);
      throw error;
    }
    // A concurrent receipt refresh may already have acknowledged this command.
    if (seen?.id !== id) remember({ sequence: base.sequence + 1, id, state: "pending" });
    forgetSubmission(id);
    return { phase: "submitted", target, id };
  }

  function cancel() {
    if (progress.phase === "submitting") fail("blog_deploy_pending");
    review = null;
    if (task) task.controller.abort();
    else progress = { phase: "idle" };
    return true;
  }
  return {
    info, prepare, publishPush, confirm, cancel, progress: () => progress,
    async settled() {
      await task?.done;
      return progress;
    },
    // Bind a separate CLI invocation to the exact base *and* source evidence,
    // even when two commits generate byte-identical files.
    reviewDigest() {
      if (!review) fail("blog_publish_changed");
      const { base, options, target, rollbackId } = review;
      return digest(JSON.stringify([base.sequence, base.id, base.etag, base.current, target, rollbackId, options.input, options.unpublish]));
    },
    leave() {
      if (progress.phase === "scanning" || progress.phase === "review") cancel();
    },
    async status() {
      if (!online) return { state: "offline" };
      const latest = await status(AbortSignal.timeout(30000));
      if (progress.error === "blog_deploy_uncertain" && progress.id === latest.id) {
        forgetSubmission(latest.id);
        progress = { phase: "submitted", target: latest.version, id: latest.id };
      }
      return publicStatus(latest);
    },
    async close() {
      if (task && progress.phase !== "submitting") task.controller.abort();
      await task?.done;
    },
  };
}
