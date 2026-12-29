import { createServer } from "node:http";
import { constants, existsSync, lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  atomicWrite, digest, directory, fail, installDirectory, jsonFile, resolveFile, writeJson,
} from "../files.mjs";
import { listen, localHost, staticFile } from "../http.mjs";
import { isDigest, scanOutput, validateManifest } from "./manifest.mjs";
import { command, envelope, maxMessage, parallel, readManifest, verifiedReceipt } from "./protocol.mjs";
import { writeOnce } from "./storage.mjs";
import { checklist, probe } from "./probe.mjs";
import { removedArticles } from "./articles.mjs";

function serving(root, id, manifest) {
  return { id, directory: join(root, id), files: new Map(manifest.files.map(file => [file.path, file])) };
}

async function verifyTree(dir, manifest, signal) {
  const files = await scanOutput(dir, null, signal);
  if (files.length !== manifest.files.length || files.some((file, i) => {
    const entry = manifest.files[i];
    return entry.path !== file.path || entry.bytes !== file.bytes || entry.sha256 !== file.sha256;
  })) fail("blog_pull_mismatch");
}

async function stage(config, job, live, dir, signal) {
  const { root, store } = config;
  const manifest = await readManifest(config, job.version, signal);
  if (live && job.operation === "publish" &&
      removedArticles(live.files.keys(), manifest.files, config.protectArticles).length)
    fail("blog_deploy_articles");
  const next = serving(root, job.version, manifest);
  if (existsSync(next.directory)) {
    await verifyTree(next.directory, manifest, signal);
  } else {
    await mkdir(dir);
    try {
      const old = new Map();
      if (live) for (const entry of live.files.values()) old.set(entry.sha256, entry.path);
      const folders = new Map();
      // Keep the default bound for initial transfers and large assets.
      // Small incremental releases mostly copy verified local files.
      const count = live && manifest.files.every(entry => entry.bytes <= 4 * 1024 * 1024) ? 16 : 8;
      await parallel(manifest.files, async (entry, stop) => {
        const destination = join(dir, entry.path);
        const parent = dirname(destination);
        if (parent !== dir) {
          if (!folders.has(parent)) folders.set(parent, mkdir(parent, { recursive: true }));
          await folders.get(parent);
        }
        const local = old.get(entry.sha256);
        if (local) {
          const source = resolveFile(live.directory, local);
          // Never modify the live version or carry an unchecked local file forward.
          const data = await readFile(source, { signal: stop });
          if (data.length === entry.bytes && digest(data) === entry.sha256) {
            if (process.platform !== "win32" && data.length < 1024 * 1024) {
              // Reuse the bytes we just checked instead of opening thousands of small files twice.
              await writeFile(destination, data, { flag: "wx", signal: stop });
            } else {
              // Native Windows copies avoid thousands of small JS writes. The full
              // destination tree is hashed again before installation.
              await copyFile(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
            }
            return;
          }
        }
        const blob = await store.read("blobs/" + entry.sha256, entry.bytes, stop);
        if (blob?.bytes.length !== entry.bytes || digest(blob.bytes) !== entry.sha256) fail("blog_pull_mismatch");
        await writeFile(destination, blob.bytes, { flag: "wx", signal: stop });
      }, signal, count);
      await verifyTree(dir, manifest, signal);
      await installDirectory(dir, next.directory);
    } finally {
      if (existsSync(dir)) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
  atomicWrite(join(root, job.version + ".json"), JSON.stringify(manifest));
  return next;
}

function restore(config, state) {
  if (state?.channel !== config.channel) fail("blog_deploy_invalid");
  if (state.sequence === 0) {
    if (state.id !== null || state.current !== null || state.previous !== null || state.receipt)
      fail("blog_deploy_invalid");
    return null;
  }
  if (typeof state.receipt !== "string") fail("blog_deploy_invalid");
  const ack = verifiedReceipt(config, Buffer.from(state.receipt));
  for (const field of ["id", "sequence", "current", "previous", "state", "files", "probe", "at", "error", "checks", "failedCheck"]) {
    if (state[field] !== ack[field]) fail("blog_deploy_invalid");
  }
  if (state.current === null) return null;
  if (!isDigest(state.current)) fail("blog_deploy_invalid");
  const bytes = readFileSync(resolveFile(config.root, state.current + ".json"));
  if (digest(bytes) !== state.current) fail("blog_pull_mismatch");
  const manifest = JSON.parse(bytes);
  validateManifest(manifest, config.channel, config.exclude);
  if (manifest.files.length !== ack.files) fail("blog_pull_mismatch");
  return serving(config.root, state.current, manifest);
}

async function receipt(config, state, signal) {
  const key = "receipts/" + state.id;
  const body = Buffer.from(state.receipt);
  const existing = await config.store.read(key, maxMessage, signal);
  if (!existing) await writeOnce(config.store, key, body, signal);
  else if (!existing.bytes.equals(body)) fail("blog_deploy_invalid");
}

export async function receiver(config) {
  const { channel, root, port } = config;
  directory(root);
  // Never adopt an existing document root, or silently start over after losing state.
  if (!existsSync(join(root, "state.json"))) {
    if (readdirSync(root).length) fail("blog_deploy_config");
    await writeFile(join(root, "state.json"), JSON.stringify({
      channel, current: null, previous: null, sequence: 0, id: null,
    }), { flag: "wx", mode: 0o600 });
  }
  let state = jsonFile(root, "state.json");
  let live = restore(config, state);
  if (live) await verifyTree(live.directory, { files: [...live.files.values()] });
  // Only a static origin behind the web server. There is no deploy/admin HTTP route.
  const origin = await listen(createServer((req, res) => {
    if (!localHost(req) || !["GET", "HEAD"].includes(req.method)) return res.writeHead(403).end();
    if (!live) return res.writeHead(503).end();
    res.setHeader("X-Blog-Version", live.id);
    staticFile(req, res, live.directory, live.files);
  }), port);

  async function poll(signal) {
    const job = await command(config, signal);
    if (!job) {
      if (state.sequence) fail("blog_deploy_invalid");
      return { state: "empty" };
    }
    if (job.id === state.id) {
      // A process exit or network outage after commit only needs a receipt retry.
      await receipt(config, state, signal);
      return { state: "unchanged", current: state.current };
    }
    if (job.parent !== state.id || job.sequence !== state.sequence + 1 || job.before !== state.current ||
        job.issued > Date.now() + 300000) fail("blog_deploy_invalid");

    const old = live;
    let error, checks, failedCheck;
    try {
      // Derive the staging path only from the authenticated, next-in-sequence
      // instruction. A process exit mid-transfer must not strand a full site.
      const dir = join(root, "incoming-" + job.id);
      if (existsSync(dir)) {
        if (!lstatSync(dir).isDirectory()) fail("blog_invalid_path");
        await rm(dir, { recursive: true, maxRetries: 3 });
      }
      if (job.expires <= Date.now()) fail("blog_deploy_expired");
      if (job.operation === "rollback" && state.previous !== job.version) fail("blog_deploy_invalid");
      const next = await stage(config, job, old, dir, signal);
      if (job.expires <= Date.now()) fail("blog_deploy_expired");
      if ((await command(config, signal))?.id !== job.id) fail("blog_deploy_invalid");
      const targets = checklist(config, next);
      live = next;
      checks = await probe(config, origin.url, next, targets, signal);
    } catch (reason) {
      live = old;
      signal.throwIfAborted();
      // Keep transient failures pending. A retry can reuse the previous complete stage.
      if (["blog_deploy_network", "blog_deploy_denied", "blog_deploy_rate"].includes(reason.message)) throw reason;
      failedCheck = reason.failedCheck;
      error = /^blog_[a-z_]+$/.test(reason.message) ? reason.message : "blog_deploy_failed";
    }

    const result = {
      id: job.id, sequence: job.sequence, current: live?.id ?? null,
      previous: error ? state.previous : state.current, files: live?.files.size ?? 0,
      probe: config.publicUrl ? "https" : "loopback", at: Date.now(),
      ...(error ? { state: "rejected", error, ...(failedCheck && { failedCheck }) } : { state: "verified", checks }),
    };
    const obsolete = state.previous;
    try {
      signal.throwIfAborted();
      const signed = envelope(config.signingKey, "receipt", channel, result);
      const committed = { channel, ...result, receipt: signed.toString() };
      writeJson(root, "state.json", committed);
      state = committed;
    } catch (reason) {
      live = old;
      throw reason;
    }
    // The signed state is durable. Acknowledge it before slow cleanup,
    // and still prune on transport failure so retries stay idempotent.
    try {
      await receipt(config, state, signal);
    } finally {
      // Retain current and previous only. Remove only a version we installed and
      // can still identify, never the operator's original web root.
      for (const id of [obsolete, job.version]) {
        if (!id || id === state.current || id === state.previous) continue;
        const path = join(root, id + ".json");
        if (!existsSync(path) || digest(readFileSync(resolveFile(root, id + ".json"))) !== id) continue;
        await rm(join(root, id), { recursive: true, force: true, maxRetries: 3 });
        rmSync(path);
      }
    }
    return result;
  }

  let task;
  return {
    url: origin.url,
    async poll(signal = AbortSignal.timeout(30 * 60 * 1000)) {
      if (task) fail("blog_deploy_busy");
      try { task = poll(signal); return await task; }
      finally { task = null; config.store.releaseBuffers?.(); }
    },
    async close() {
      try { await task; } finally { await origin.close(); }
    },
  };
}
