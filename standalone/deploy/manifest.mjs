import { createHash } from "node:crypto";
import { lstat, open, readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import { checkFiles, digest, fail, limits, mediaType, MiB, resolveFile, safeName } from "../files.mjs";
import { parallel } from "./parallel.mjs";
import { draftRemoval, inspectArticles } from "./articles.mjs";
import { hiddenPaths } from "./article-scope.mjs";
import { managedInput } from "../manage/delivery.mjs";

// The relay handles complete static sites, independently of the small loopback demo.
export const maxManifest = 12 * MiB;
const maxFiles = 25000;
const maxTotal = 4 * 1024 * MiB;
const fold = path => path.normalize("NFC").toLowerCase();
const digestPattern = /^[0-9a-f]{64}$/;
export const isDigest = value => typeof value === "string" && digestPattern.test(value);
const reserved = /^(private|novel|novels|blog\/tag\/私密|node_modules)(\/|$)/i;
const metadata = /^(?:package(?:-lock)?\.json|tsconfig\.json|_headers|_redirects|cname|.*\.map)$/i;

function normalized(path) {
  // A proxy and a static server must not interpret this name as different paths.
  if (path.includes("%") || path.includes("#") || path.split("/").length > 48) fail("blog_invalid_path");
  return fold(safeName(path));
}

export function policy(prefixes = []) {
  if (!Array.isArray(prefixes) || prefixes.length > 512) fail("blog_deploy_config");
  const excluded = prefixes.map(prefix => {
    if (typeof prefix !== "string" || !prefix) fail("blog_deploy_config");
    return normalized(prefix.replace(/\/$/, "")) + (prefix.endsWith("/") ? "/" : "");
  });
  return path => reserved.test(path) || metadata.test(posix.basename(path)) ||
    excluded.some(prefix => path.startsWith(prefix) || path + "/" === prefix);
}

export function validateManifest(manifest, channel, prefixes) {
  const { files, source } = manifest ?? {};
  if (manifest?.format !== 1 || manifest.channel !== channel ||
      (source !== "external" && !isDigest(source))) fail("blog_invalid_manifest");
  checkFiles(files, maxTotal, maxFiles);
  const blocked = policy(prefixes);
  const names = new Set();
  let last = "";
  for (const { path } of files) {
    const name = normalized(path);
    if (name <= last || blocked(name)) fail("blog_invalid_manifest");
    for (let slash = name.indexOf("/"); slash !== -1; slash = name.indexOf("/", slash + 1)) {
      if (names.has(name.slice(0, slash))) fail("blog_invalid_manifest");
    }
    names.add(name);
    last = name;
  }
}

async function hashFile(file, size, signal, check, onMatch) {
  const hash = createHash("sha256");
  const decoder = check && new TextDecoder();
  let bytes = 0;
  signal?.throwIfAborted();
  const handle = await open(file, "r");
  try {
    // One bounded buffer per active file. Read through EOF to detect growth.
    const buffer = Buffer.allocUnsafe(Math.min(size + 1, 256 * 1024));
    for (;;) {
      const { bytesRead } = await handle.read(buffer);
      signal?.throwIfAborted();
      if (!bytesRead) break;
      bytes += bytesRead;
      if (bytes > size) fail("blog_publish_changed");
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      if (check && check(decoder.decode(chunk, { stream: true }))) {
        onMatch();
        check = null;
      }
    }
  } finally { await handle.close(); }
  if (bytes !== size) fail("blog_publish_changed");
  return hash.digest("hex");
}

export async function scanOutput(dir, ignore, signal, publicRoot, inspectText) {
  const files = [];
  let total = 0, visited = 0;
  // Traverse one level at a time. A bounded pool overlaps metadata reads
  // and hashing without making every group wait for its slowest file.
  let level = [""];
  while (level.length) {
    const next = [];
    await parallel(level, async (path, stop) => {
      const file = join(dir, path);
      const info = await lstat(file);
      if (info.isDirectory() && !info.isSymbolicLink()) {
        for (const part of await readdir(file)) {
          if (++visited > 100000) fail("blog_publish_too_large");
          const child = path ? path + "/" + part : part;
          if (ignore?.(child)) continue;
          normalized(child);
          next.push(child);
        }
        return;
      }
      if (!path || !info.isFile()) fail("blog_invalid_path");
      if (!mediaType(path) && ignore?.(path, true)) return;
      if (!mediaType(path) || reserved.test(fold(path)) || metadata.test(posix.basename(path))) fail("blog_invalid_path");
      if (info.nlink !== 1) resolveFile(dir, path, publicRoot);
      total += info.size;
      if (info.size > limits.file || total > maxTotal || files.length >= maxFiles) fail("blog_publish_too_large");
      const entry = { path, bytes: info.size };
      files.push(entry);
      entry.sha256 = await hashFile(file, info.size, stop,
        inspectText?.check(path), () => inspectText.flag(path));
    }, signal, Math.min(level.length, 12));
    level = next;
  }
  return files.sort((a, b) => fold(a.path) < fold(b.path) ? -1 : 1);
}

export async function releaseSnapshot(site, options, { channel, exclude }, signal) {
  const { worker, framework, collection, builds } = site;
  const list = await worker.call({ action: "list" });
  if (list.framework !== framework || list.collection !== collection) fail("blog_site_changed");
  const { hidden, check } = hiddenPaths(list, await worker.call({ action: "imageUsage" }));
  const flagged = [];
  const blocked = policy(exclude);
  const skipped = { protected: 0, hidden: 0, unsupported: 0 };
  const reason = path => {
    const name = fold(path);
    if (blocked(name) || name.split("/").some(part => part.startsWith("."))) return "protected";
    if (hidden(path, name)) return "hidden";
    return null;
  };
  let dir, files, source, publicRoot, pages;
  const external = options.external === true && !options.buildId;
  if (external) {
    dir = join(site.dir, framework === "astro" ? "dist" : "public");
    publicRoot = join(site.dir, framework === "astro" ? "public" : "static");
    // Only the trusted push runner can bind an external build to its source commit.
    source = site.pushSource ?? "external";
    files = await scanOutput(dir, (path, unsupported) => {
      const why = unsupported ? "unsupported" : reason(path);
      if (why) skipped[why]++;
      return !!why;
    }, signal, publicRoot, { check, flag: path => flagged.push(path) });
    if (site.pages) {
      if (!site.pushSource || framework !== "astro") fail("blog_deploy_config");
      pages = site.pages();
      for (const { entry, data } of pages.values()) {
        let why = reason(entry.path);
        for (let slash = entry.path.indexOf("/"); !why && slash !== -1; slash = entry.path.indexOf("/", slash + 1))
          why = reason(entry.path.slice(0, slash));
        if (why) { skipped[why]++; continue; }
        if (check(entry.path)?.(data.toString("utf8"))) flagged.push(entry.path);
        files.push(entry);
      }
      files.sort((a, b) => fold(a.path) < fold(b.path) ? -1 : 1);
    }
  } else if (options.buildId && !options.external) {
    const snapshot = await builds.snapshot(options.buildId);
    dir = snapshot.dir;
    source = JSON.parse(snapshot.manifest).revision;
    files = snapshot.files.filter(({ path }) => {
      const why = reason(path);
      if (why) skipped[why]++;
      return !why;
    }).sort((a, b) => fold(a.path) < fold(b.path) ? -1 : 1);
    for (const file of files) {
      const inspect = check(file.path);
      if (inspect && await hashFile(resolveFile(dir, file.path), file.bytes, signal,
        inspect, () => flagged.push(file.path)) !== file.sha256) fail("blog_publish_changed");
    }
  } else fail("blog_build_review_changed");
  const manifest = { format: 1, channel, source, files };
  validateManifest(manifest, channel, exclude);
  const raw = Buffer.from(JSON.stringify(manifest));
  if (raw.length > maxManifest) fail("blog_publish_too_large");
  const { articles, input: articleInput } = await inspectArticles(site, list, files, dir, external, signal, pages);
  const input = managedInput(site, external, files, articleInput, reason);
  return { dir, publicRoot, pages, manifest, raw, id: digest(raw), skipped, flagged, articles, input,
    draftRemoval: removed => draftRemoval(list, removed) };
}
