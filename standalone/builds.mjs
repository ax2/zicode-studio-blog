import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import { renderer } from "./bundle.mjs";
import { artifact } from "./origin.mjs";
import {
  atomicWrite, bytes, copySnapshot, directory, fail, fingerprint, inspect, jsonFile, safeName, writeJson, writeNew,
} from "./files.mjs";

const idle = { state: "idle", buildId: null, previewBuildId: null, error: null, diagnostics: "", files: null };
const config = /^(?:astro\.config\.[cm]?[tj]s|hugo\.(?:toml|yaml|yml|json))$/;
const code = error => /^blog_\w+$/.test(error.message) ? error.message : "blog_build_failed";
const outputName = framework => framework === "hugo" ? "public" : "dist";

function sources(site) {
  const { dir, framework } = site;
  const inputs = framework === "astro" ? ["src", "public", "tsconfig.json"] :
    ["archetypes", "assets", "content", "data", "i18n", "layouts", "static"];
  const files = inspect(dir, path => {
    const parts = path.split("/");
    if (!inputs.includes(parts[0]) && !config.test(path)) return true;
    return parts.some(segment => segment.startsWith(".") || segment === "node_modules");
  });
  const configName = files.find(file => file.path.startsWith(framework) && config.test(file.path))?.path;
  if (!configName) fail("blog_build_unsupported_config");
  const revision = fingerprint({ files, name: site.name, framework, configName, native: !!site.tool, direct: site.direct });
  return { files, revision, configName };
}

function renderTheme(input, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./render-worker.mjs", import.meta.url), {
      execArgv: [],
      workerData: { ...input, renderer }, resourceLimits: { maxOldGenerationSizeMb: 384 },
    });
    const stop = () => {
      void worker.terminate();
      reject(Error(signal.reason?.name === "TimeoutError" ? "blog_build_timeout" : "blog_build_cancelled"));
    };
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    worker.once("message", result => result.error ? reject(Error(result.error)) : resolve(result.posts));
    worker.once("error", reject);
    worker.once("exit", () => {
      signal.removeEventListener("abort", stop);
      reject(Error("blog_build_failed"));
    });
  });
}

// A static generator can copy all public files, including images that are
// referenced exclusively by a private article. Do not serve those assets or
// unused imports. Keep shared files if any public article or template uses them.
export function publicFiles(list, usage) {
  const prefix = list.framework === "astro" ? "public/" : "static/";
  const hidden = new Set(Object.entries(list.catalog ?? {})
    .filter(([, item]) => item.draft || item.offline)
    .map(([path]) => list.collection + "/" + path));
  const exclude = new Set();
  for (const [source, locations] of Object.entries(usage.used)) {
    if (source.startsWith(prefix) && locations.length &&
        locations.every(location => hidden.has(location.replace(/:\d+$/, "")))) {
      exclude.add(source.slice(prefix.length));
    }
  }
  for (const source of usage.unused) {
    if (source.startsWith(prefix) && /^uploads\/[a-f0-9]{64}\.(?:jpg|png|webp)$/.test(source.slice(prefix.length)))
      exclude.add(source.slice(prefix.length));
  }
  return entry => !exclude.has(entry.path);
}

function nativePosts(list, files) {
  const known = new Set(files.map(file => file.path));
  const section = list.framework === "astro" ? "blog" : list.collection.split("/").at(-1);
  return Object.entries(list.catalog ?? {}).flatMap(([path, post]) => {
    if (post.draft || post.offline) return [];
    const slug = post.urlSlug || path.replace(/\.mdx?$/i, "").replace(/\/index$/, "");
    const url = post.customUrl || "/" + section + "/" + slug + "/";
    if (!url.startsWith("/") || url.startsWith("//")) return [];
    const file = url.slice(1) + (url.endsWith("/") ? "index.html" : "");
    return known.has(file) ? [{ path, title: post.title, url }] : [];
  });
}

async function nativeBuild(worker, key, { overlay, list }, out, signal) {
  const request = action => worker.call({ action, confirmationId: key, previewDraft: !!overlay });
  let state = await request("engineStart");
  while (state.state === "running" || state.state === "cancelling") {
    await delay(100);
    state = await request(signal.aborted && state.state === "running" ? "engineCancel" : "engineStatus");
  }
  if (state.state !== "completed") {
    const error = Error(state.error || (state.state === "cancelled" ? "blog_build_cancelled" : "blog_build_failed"));
    error.diagnostics = state.diagnostics;
    throw error;
  }
  const source = await request("engineOutput");
  const files = inspect(source);
  const approved = overlay ? files : files.filter(publicFiles(list, await worker.call({ action: "imageUsage" })));
  copySnapshot(source, approved, out);
  return { posts: overlay ? [] : nativePosts(list, approved), diagnostics: state.diagnostics };
}

export function builds(site) {
  const { id, name, data, dir, framework, worker } = site;
  const root = directory(join(data, "builds"));
  const staged = directory(join(data, "scratch"));
  const reviews = new Map();
  let current = jsonFile(root, "build.json", null);
  let draft = null;
  let status = current ? { ...idle, state: "completed", buildId: current.key, ...summary(current) } : idle;
  let active;

  function summary(record) {
    return { files: record.files, posts: record.posts, revision: record.revision, createdAt: record.createdAt };
  }

  async function prepare(message) {
    if (active) fail("blog_build_busy");
    const list = await worker.call({ action: "list" });
    if (list.framework !== framework) fail("blog_site_changed");
    const { files, revision, configName } = sources(site);
    let overlay;
    if (message.previewDraft) {
      const { path, expected, text } = message;
      if (!safeName(path).endsWith(".md") || typeof text !== "string" || Buffer.byteLength(text) > 8 * 1024 * 1024)
        fail("blog_site_preview_markdown_only");
      const found = list.paths.includes(path);
      const original = found ? await worker.call({ action: "read", path, collection: list.collection }) : null;
      if (original !== expected) fail("blog_file_changed");
      overlay = { path, text, found };
    }
    const engine = site.tool ? await worker.call({ ...message, action: "enginePrepare" }) : null;
    const key = engine?.id ?? randomUUID();
    if (reviews.size >= 4) reviews.delete(reviews.keys().next().value);
    reviews.set(key, { list, files, revision, overlay, expires: Date.now() + 900000 });
    return engine || {
      id: key, engine: "Studio Journal", executable: "Markdown", source: dir, configName,
      files: files.map(file => file.path), revision, previewArticle: overlay?.path,
    };
  }

  function take(key) {
    const review = reviews.get(key);
    reviews.delete(key);
    if (!review || review.expires < Date.now() || review.revision !== sources(site).revision)
      fail("blog_build_review_changed");
    return review;
  }

  async function builtinBuild({ list, files, overlay }, out, signal) {
    const work = mkdtempSync(join(staged, "source-"));
    try {
      copySnapshot(dir, files, work);
      const paths = [...list.paths];
      const collection = list.collection;
      if (overlay) {
        const path = collection + "/" + overlay.path;
        if (overlay.found) atomicWrite(join(work, path), overlay.text);
        else {
          writeNew(work, path, overlay.text);
          paths.push(overlay.path);
        }
      }
      const picks = list.homepagePicks ? bytes(work, "src/lib/homepagePicks.ts").toString() : undefined;
      const posts = await renderTheme({ paths, collection, picks, dir: work, framework, out, name }, signal);
      return { posts, diagnostics: "" };
    } finally {
      rmSync(work, { force: true, recursive: true, maxRetries: 3 });
    }
  }

  async function execute(key, review, signal) {
    const { revision, overlay } = review;
    const out = join(root, key);
    try {
      const { posts, diagnostics } = site.tool ? await nativeBuild(worker, key, review, out, signal)
        : await builtinBuild(review, out, signal);
      if (signal.aborted) fail("blog_build_cancelled");
      if (sources(site).revision !== revision) fail("blog_build_review_changed");
      const snapshot = artifact(out, id, revision);
      const record = { key, revision, posts, digest: snapshot.id, files: snapshot.files.length, createdAt: new Date().toISOString() };
      if (overlay) {
        draft = record;
      } else {
        writeJson(root, "build.json", record);
        current = record;
        draft = null;
      }
      status = { ...idle, state: "completed", buildId: current?.key ?? null, previewBuildId: draft?.key ?? null,
        previewOnly: Boolean(overlay), diagnostics, ...summary(record) };
    } catch (error) {
      rmSync(out, { force: true, recursive: true });
      const message = code(error);
      status = { ...idle, state: message === "blog_build_cancelled" ? "cancelled" : "failed", error: message,
        diagnostics: error.diagnostics ?? "" };
    } finally {
      active = null;
    }
  }

  function start(key) {
    if (active) fail("blog_build_busy");
    const review = take(key);
    const controller = new AbortController();
    status = { ...idle, state: "running", id: key, previewOnly: Boolean(review.overlay) };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(site.tool ? 420000 : 120000)]);
    active = { controller, task: Promise.resolve().then(() => execute(key, review, signal)) };
    return status;
  }

  async function snapshot(key, preview = false) {
    if (!key) {
      const folder = join(dir, outputName(framework));
      if (!existsSync(join(folder, "index.html"))) fail("blog_publish_output_missing");
      const list = await worker.call({ action: "list" });
      if (list.framework !== framework || list.collection !== site.collection) fail("blog_site_changed");
      const keep = publicFiles(list, await worker.call({ action: "imageUsage" }));
      return artifact(folder, id, "external", keep);
    }
    const record = preview && draft?.key === key ? draft : current;
    if (!record || record.key !== key || !/^[a-f0-9-]{36}$/.test(key) || record.revision !== sources(site).revision)
      fail("blog_build_review_changed");
    const result = artifact(join(root, key), id, record.revision);
    if (result.id !== record.digest) fail("blog_publish_changed");
    return { ...result, posts: record.posts };
  }

  function state() {
    if (status.state === "completed" && status.revision !== sources(site).revision) {
      return { ...idle, stale: true };
    }
    return status;
  }
  async function stop(key) {
    const job = active;
    if (job && key === status.id) {
      job.controller.abort();
      await job.task;
    }
    return state();
  }

  async function discard(key) {
    const discarded = reviews.delete(key);
    if (site.tool && discarded) await worker.call({ action: "engineDiscard", confirmationId: key });
    return discarded;
  }
  return { prepare, start, state, snapshot, discard, stop,
    close: async () => { if (active) await stop(status.id); } };
}
