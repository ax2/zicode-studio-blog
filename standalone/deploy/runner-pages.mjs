// Exchange data only. Never extract a site-provided archive or execute site code here.
import { constants, existsSync, lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, rename, unlink } from "node:fs/promises";
import { parallel } from "./parallel.mjs";
import { dirname, join } from "node:path";
import { bytes, checkedBytes, fail, fingerprint, resolveFile, writeNew } from "../files.mjs";
import { maxManifest, scanOutput, validateManifest } from "./manifest.mjs";

const changed = () => fail("blog_publish_changed");
const commit = /^[a-f0-9]{40}$/;
function validate(files) {
  validateManifest({ format: 1, channel: "runner", source: "external", files }, "runner");
}

// The build runner sends a complete inventory and only the necessary blobs.
// A full transfer (parent=null) also bootstraps or repairs an empty signer.
export function packPages(pages, artifact, sha, files, parent = null, previous = []) {
  validate(files);
  mkdirSync(artifact);
  const old = new Map(previous.map(file => [file.path, file.sha256]));
  const sent = new Set();
  for (const file of files) {
    if ((parent && old.get(file.path) === file.sha256) || sent.has(file.sha256)) continue;
    writeNew(artifact, file.sha256, checkedBytes(join(pages, "dist"), file));
    sent.add(file.sha256);
  }
  const index = Buffer.from(JSON.stringify({ format: 1, sha, parent, files }));
  if (index.length > maxManifest) fail("blog_publish_too_large");
  writeNew(artifact, "pages.json", index);
  return sent.size;
}

// Consume the signer's private baseline. A failed job cannot promote its
// unfinished output. The next attempt must use a full package if necessary.
export async function unpackPages(artifact, cache, staging, sha, before) {
  const raw = bytes(artifact, "pages.json");
  if (raw.length > maxManifest) changed();
  const index = JSON.parse(raw);
  const { parent, files } = index;
  if (index.format !== 1 || !commit.test(sha) || index.sha !== sha ||
      (parent !== null && (!commit.test(before) || parent !== before))) changed();
  validate(files);
  mkdirSync(staging);
  const dist = join(staging, "dist");
  const wanted = new Map(files.map(file => [file.path, file.sha256]));
  const kept = new Set();
  if (parent) {
    if (bytes(cache, "commit.txt").toString().trim() !== parent ||
        !lstatSync(join(cache, "dist")).isDirectory()) changed();
    renameSync(join(cache, "dist"), dist);
    await parallel(await scanOutput(dist), async file => {
      if (wanted.get(file.path) === file.sha256) kept.add(file.path);
      else await unlink(resolveFile(dist, file.path));
    }, undefined, 12);
  } else mkdirSync(dist);
  // Consume each downloaded blob once. The final scan checks every
  // destination, including duplicates, before any credential is loaded.
  const destinations = new Map();
  for (const file of files) {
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
  if (fingerprint(await scanOutput(dist)) !== fingerprint(files)) changed();
  writeFileSync(join(staging, "commit.txt"), sha + "\n", { flag: "wx" });
}

// Run only after the signed server receipt was verified. Retire any older
// baseline into this job's temporary directory instead of overlaying it.
export function acceptPages(dir, cache, staging, sha) {
  if (bytes(staging, "commit.txt").toString().trim() !== sha) changed();
  if (existsSync(cache)) renameSync(cache, join(staging, "retired"));
  mkdirSync(cache);
  renameSync(join(dir, "dist"), join(cache, "dist"));
  renameSync(join(staging, "commit.txt"), join(cache, "commit.txt"));
}
