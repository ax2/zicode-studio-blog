import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import { checkFiles, digest, fail, limits, mediaType, MiB, resolveFile, safeName } from "../files.mjs";
import { inspectArticles } from "./articles.mjs";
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
  for await (const chunk of createReadStream(file, { signal })) {
    bytes += chunk.length;
    if (bytes > size) fail("blog_publish_changed");
    hash.update(chunk);
    if (check && check(decoder.decode(chunk, { stream: true }))) {
      onMatch();
      check = null;
    }
  }
  if (bytes !== size) fail("blog_publish_changed");
  return hash.digest("hex");
}

export async function scanOutput(dir, ignore, signal, publicRoot, inspectText) {
  const files = [];
  let total = 0, visited = 0;
  // Bound open streams and drain every in-flight read, including on cancellation.
  const batch = [];
  async function flush() {
    const results = await Promise.allSettled(batch.splice(0).map(load => load()));
    const failed = results.find(r => r.status === "rejected");
    if (failed) throw failed.reason;
  }
  async function walk(directory, prefix) {
    const root = await lstat(directory);
    if (!root.isDirectory() || root.isSymbolicLink()) fail("blog_invalid_path");
    for (const part of await readdir(directory)) {
      signal?.throwIfAborted();
      if (++visited > 100000) fail("blog_publish_too_large");
      const path = prefix + part;
      if (ignore?.(path)) continue;
      const name = normalized(path);
      const file = join(directory, part);
      const info = await lstat(file);
      if (info.isDirectory()) {
        await walk(file, path + "/");
        continue;
      }
      if (!info.isFile()) fail("blog_invalid_path");
      if (!mediaType(path) && ignore?.(path, true)) continue;
      if (!mediaType(path) || reserved.test(name) || metadata.test(part)) fail("blog_invalid_path");
      if (info.nlink !== 1) resolveFile(dir, path, publicRoot);
      total += info.size;
      if (info.size > limits.file || total > maxTotal || files.length >= maxFiles) fail("blog_publish_too_large");
      const entry = { path, bytes: info.size };
      files.push(entry);
      batch.push(async () => {
        entry.sha256 = await hashFile(file, info.size, signal,
          inspectText?.check(path), () => inspectText.flag(path));
      });
      if (batch.length === 12) await flush();
    }
  }
  await walk(dir, "");
  await flush();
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
  let dir, files, source, publicRoot;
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
  const { articles, input: articleInput } = await inspectArticles(site, list, files, dir, external, signal);
  const input = managedInput(site, external, files, articleInput, reason);
  return { dir, publicRoot, manifest, raw, id: digest(raw), skipped, flagged, articles, input };
}
