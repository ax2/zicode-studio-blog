// Exchange data only. Never extract a site-provided archive or execute site code here.
import { constants, existsSync, lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, rename, unlink } from "node:fs/promises";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { compress, decompress } from "./compression.mjs";
import { parallel } from "./parallel.mjs";
import { dirname, join } from "node:path";
import { bytes, checkedBytes, digest, fail, fingerprint, resolveFile, writeNew } from "../files.mjs";
import { maxManifest, scanOutput, validateManifest } from "./manifest.mjs";

const changed = () => fail("blog_publish_changed");
const commit = /^[a-f0-9]{40}$/;
function validate(files) {
  validateManifest({ format: 1, channel: "runner", source: "external", files }, "runner");
}

// A bounded, ordered HTML stream avoids creating and reopening hundreds
// of tiny documents on the signer. Offsets are derived from validated sizes.
// Keep the original disk path for small sites and oversized page sets.
const html = file => /\.html?$/i.test(file.path);
const maxPages = 64 * 1024 * 1024;
function compact(files) {
  const pages = files.filter(html);
  return pages.length >= 16 && pages.reduce((sum, file) => sum + file.bytes, 0) <= maxPages;
}

function encode(chunks) {
  return deflateRawSync(Buffer.concat(chunks), { level: 1 });
}

// Keep the signer's local cache and legacy format 2 readable.
function inflate(compressed) {
  try {
    const { buffer, engine } = inflateRawSync(compressed, { info: true, maxOutputLength: maxPages });
    if (engine.bytesWritten === compressed.length) return buffer;
  } catch { /* Invalid compressed stream. */ }
  changed();
}

function stream(root, brotli = false) {
  const name = brotli ? "html.br" : "html.deflate";
  const file = resolveFile(root, name);
  const info = lstatSync(file);
  // Allow a small overhead for incompressible input. Reject truncated
  // streams, trailing data and expansion beyond the page budget.
  if (info.size > maxPages + 1024 * 1024) changed();
  const compressed = bytes(root, name);
  const body = brotli ? decompress(compressed, maxPages, "blog_publish_changed") : inflate(compressed);
  let offset = 0;
  return {
    take(entry, mtimeMs = info.mtimeMs) {
      const data = body.subarray(offset, offset + entry.bytes);
      offset += entry.bytes;
      if (data.length !== entry.bytes || digest(data) !== entry.sha256) changed();
      return { entry, data, mtimeMs };
    },
    finish() { if (offset !== body.length) changed(); },
  };
}

// This index is local to the signer. Timestamps for unchanged articles
// survive a repack and cannot be supplied by the build job.
export function readPages(root, sha) {
  const raw = bytes(root, "html.json");
  if (raw.length > maxManifest) changed();
  const index = JSON.parse(raw);
  const { files, times } = index;
  if (index.sha !== sha || !commit.test(sha)) changed();
  validate(files);
  if (files.some(file => Object.keys(file).length !== 3) || !files.every(html) || !compact(files) || !Array.isArray(times) ||
      times.length !== files.length || !times.every(Number.isFinite)) changed();
  const source = stream(root);
  const pages = new Map(files.map(({ path, bytes, sha256 }, i) =>
    [path, source.take({ path, bytes, sha256 }, times[i])]));
  source.finish();
  return pages;
}

function restorePages(artifact, cache, staging, sha, parent, files, brotli) {
  const old = parent ? readPages(cache, parent) : new Map();
  const source = stream(artifact, brotli);
  const pages = files.map(file => {
    const previous = old.get(file.path);
    if (previous?.entry.sha256 !== file.sha256) return source.take(file);
    if (previous.entry.bytes !== file.bytes) changed();
    return previous;
  });
  source.finish();
  const index = Buffer.from(JSON.stringify({ sha, files, times: pages.map(page => page.mtimeMs) }));
  if (index.length > maxManifest) fail("blog_publish_too_large");
  if (pages.length === old.size && pages.every(page => old.get(page.entry.path) === page)) {
    renameSync(join(cache, "html.deflate"), join(staging, "html.deflate"));
  } else writeNew(staging, "html.deflate", encode(pages.map(page => page.data)));
  writeNew(staging, "html.json", index);
  readPages(staging, sha);
}

// The build runner sends a complete inventory and only the necessary blobs.
// A full transfer (parent=null) also bootstraps or repairs an empty signer.
export function packPages(pages, artifact, sha, files, parent = null, previous = []) {
  validate(files);
  const packed = compact(files);
  if (parent && compact(previous) !== packed) parent = null;
  const chunks = [];
  mkdirSync(artifact);
  const old = new Map(previous.map(file => [file.path, file.sha256]));
  const sent = new Set();
  for (const file of files) {
    if (parent && old.get(file.path) === file.sha256) continue;
    if (packed && html(file)) {
      chunks.push(checkedBytes(join(pages, "dist"), file));
      continue;
    }
    if (sent.has(file.sha256)) continue;
    writeNew(artifact, file.sha256, checkedBytes(join(pages, "dist"), file));
    sent.add(file.sha256);
  }
  if (packed) writeNew(artifact, "html.br", compress(Buffer.concat(chunks)));
  const index = Buffer.from(JSON.stringify({ format: packed ? 3 : 1, sha, parent, files }));
  if (index.length > maxManifest) fail("blog_publish_too_large");
  writeNew(artifact, "pages.json", index);
  return sent.size + chunks.length;
}

// Consume the signer's private baseline. A failed job cannot promote its
// unfinished output. The next attempt must use a full package if necessary.
export async function unpackPages(artifact, cache, staging, sha, before) {
  const raw = bytes(artifact, "pages.json");
  if (raw.length > maxManifest) changed();
  const index = JSON.parse(raw);
  const { parent, files } = index;
  const packed = index.format === 2 || index.format === 3;
  if ((!packed && index.format !== 1) || !commit.test(sha) || index.sha !== sha ||
      (parent !== null && (!commit.test(before) || parent !== before))) changed();
  validate(files);
  mkdirSync(staging);
  const dist = join(staging, "dist");
  if (packed && !compact(files)) changed();
  const disk = packed ? files.filter(file => !html(file)) : files;
  const wanted = new Map(disk.map(file => [file.path, file.sha256]));
  const kept = new Set();
  let prior;
  if (parent) {
    if (bytes(cache, "commit.txt").toString().trim() !== parent ||
        !lstatSync(join(cache, "dist")).isDirectory()) changed();
    renameSync(join(cache, "dist"), dist);
    prior = await scanOutput(dist);
    await parallel(prior, async file => {
      if (wanted.get(file.path) === file.sha256) kept.add(file.path);
      else await unlink(resolveFile(dist, file.path));
    }, undefined, 12);
  } else mkdirSync(dist);
  if (packed) restorePages(artifact, cache, staging, sha, parent, files.filter(html), index.format === 3);
  // Consume each downloaded blob once. The final scan checks every
  // destination, including duplicates, before any credential is loaded.
  const destinations = new Map();
  for (const file of disk) {
    if (kept.has(file.path)) continue;
    if (!destinations.has(file.sha256)) destinations.set(file.sha256, []);
    destinations.get(file.sha256).push(join(dist, file.path));
  }
  await parallel([...destinations], async ([hash, paths]) => {
    const [first, ...copies] = paths;
    await mkdir(dirname(first), { recursive: true });
    await rename(resolveFile(artifact, hash), first);
    for (const dest of copies) {
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(first, dest, constants.COPYFILE_EXCL);
    }
  }, undefined, 12);
  const unchanged = prior && kept.size === prior.length && !destinations.size;
  if (fingerprint(unchanged ? prior : await scanOutput(dist)) !== fingerprint(disk)) changed();
  writeFileSync(join(staging, "commit.txt"), sha + "\n", { flag: "wx" });
}

// Run only after the signed server receipt was verified. Retire any older
// baseline into this job's temporary directory instead of overlaying it.
export function acceptPages(dir, cache, staging, sha) {
  if (bytes(staging, "commit.txt").toString().trim() !== sha) changed();
  if (existsSync(cache)) renameSync(cache, join(staging, "retired"));
  mkdirSync(cache);
  renameSync(join(dir, "dist"), join(cache, "dist"));
  if (existsSync(join(staging, "html.json"))) {
    for (const file of ["html.deflate", "html.json"]) renameSync(join(staging, file), join(cache, file));
  }
  renameSync(join(staging, "commit.txt"), join(cache, "commit.txt"));
}
