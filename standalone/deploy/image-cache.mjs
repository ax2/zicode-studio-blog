// Opt-in adapter for optimize-blog-images.mjs + generate-hero-thumbs.mjs.
// Run only in a fresh, disposable build checkout. Never reuse dist or HTML.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { parallel } from "./protocol.mjs";
import { utimesSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const hash = data => createHash("sha256").update(data).digest("hex");
const state = ".cache/image-optimize-state.json";
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const json = path => {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
};

export async function imageInputs(dir) {
  const tools = ["package.json", "package-lock.json", "scripts/optimize-blog-images.mjs",
    "scripts/generate-hero-thumbs.mjs"].map(name => hash(readFileSync(join(dir, name))));
  const key = hash(JSON.stringify([1, process.platform, process.arch, process.version, ...tools,
    process.env.IMAGE_OPTIMIZE_MIN_BYTES, process.env.IMAGE_OPTIMIZE_TARGET_MAX_BYTES]));
  const files = new Map();
  const groups = [];
  const stems = new Map();
  function visit(prefix) {
    const folder = join(dir, "public", prefix);
    if (!stat(folder)?.isDirectory()) throw Error("Expected a regular public directory");
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory()) { visit(path + "/"); continue; }
      if (!entry.isFile() || entry.name.includes("\\")) throw Error("Invalid public asset");
      if (!/\.(png|jpe?g|webp|avif|svg)$/i.test(path)) continue;
      const file = join(folder, entry.name);
      if (stat(file).nlink !== 1) throw Error("Expected an isolated checkout");
      files.set(path, null);
      if (/^heroes\/[^/]+$/i.test(path)) {
        const stem = posix.parse(path).name;
        stems.set(stem, (stems.get(stem) ?? 0) + 1);
      }
    }
  }
  visit("");
  await parallel([...files.keys()], async path => {
    files.set(path, hash(await readFile(join(dir, "public", path))));
  }, new AbortController().signal, 8);
  for (const [path, digest] of files) {
    if (!/\.(png|jpe?g|webp)$/i.test(path) || /(^|\/)(featured|thumbs|novels?)\//.test(path)) continue;
    const { name, dir: folder } = posix.parse(path);
    const paths = [path];
    // Only direct heroes are unconditionally generated. Markdown-dependent
    // variants and ambiguous names must go through the site's own generator.
    if (folder === "heroes" && stems.get(name) === 1) {
      paths.push("heroes/thumbs/" + name + "-480.webp", "heroes/featured/" + name + "-960.webp");
    }
    groups.push({ path, paths, input: hash(JSON.stringify([path, digest, ...paths.slice(1).map(p => files.get(p))])) });
  }
  return { key, files, groups };
}

export async function saveImages(dir, cache, inputs) {
  const assets = json(join(dir, state))?.assets;
  if (!assets) throw Error("Missing image optimizer state");
  mkdirSync(cache);
  const entries = {};
  await parallel(inputs.groups, async ({ path, paths, input }) => {
    if (!Object.hasOwn(assets, "/" + path)) return;
    const outputs = [];
    for (const name of paths) {
      const file = join(dir, "public", name);
      if (!stat(file)?.isFile()) break;
      const data = await readFile(file);
      const id = hash(data);
      // Unmodified files already come from the new checkout.
      if (id !== inputs.files.get(name) && !stat(join(cache, id))) writeFileSync(join(cache, id), data, { flag: "wx" });
      outputs.push(id);
    }
    if (outputs.length === paths.length) entries[input] = outputs;
  }, new AbortController().signal, 8);
  writeFileSync(join(cache, "index.json"), JSON.stringify({ key: inputs.key, entries }));
  return Object.keys(entries).length;
}

export async function restoreImages(dir, cache, inputs) {
  const local = stat(join(dir, ".cache"));
  if ((local && !local.isDirectory()) || stat(join(dir, state)))
    throw Error("Expected a fresh image cache in the build checkout");
  const index = json(join(cache, "index.json"));
  if (!index) return 0;
  const assets = {};
  await parallel(inputs.groups, async ({ path, paths, input }) => {
    // A freshly checked-out tracked thumbnail may look newer than a replaced
    // source. Force the mtime-based generator to revisit misses.
    function miss() {
      for (const name of paths.slice(1)) {
        if (inputs.files.has(name)) utimesSync(join(dir, "public", name), 1, 1);
      }
    }
    const ids = index.key === inputs.key && index.entries?.[input];
    if (!Array.isArray(ids) || ids.length !== paths.length) return miss();
    // Derive all destination paths from this checkout. Validate the entire
    // group before writing anything to avoid partially restored variants.
    const blobs = await Promise.all(ids.map(async (id, i) => {
      if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) return false;
      if (inputs.files.get(paths[i]) === id) return null;
      const file = join(cache, id);
      if (!stat(file)?.isFile()) return false;
      const data = await readFile(file);
      return hash(data) === id ? data : false;
    }));
    if (blobs.includes(false)) return miss();
    const source = join(dir, "public", path);
    if (blobs[0]) writeFileSync(source, blobs[0]);
    const { size, mtimeMs } = stat(source);
    // JS Date truncates NTFS sub-milliseconds. Round up for both variants.
    const time = new Date(Math.ceil(mtimeMs) + 1);
    for (let i = 1; i < paths.length; i++) {
      const file = join(dir, "public", paths[i]);
      mkdirSync(join(dir, "public", posix.dirname(paths[i])), { recursive: true });
      if (blobs[i]) writeFileSync(file, blobs[i]);
      utimesSync(file, time, time);
    }
    assets["/" + path] = { size, mtimeMs: Math.round(mtimeMs) };
  }, new AbortController().signal, 8);
  mkdirSync(join(dir, ".cache"), { recursive: true });
  writeFileSync(join(dir, state), JSON.stringify({ assets }), { flag: "wx" });
  return Object.keys(assets).length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const dir = process.cwd();
  const inputs = await imageInputs(dir);
  console.log("Reused images:", await restoreImages(dir, process.argv[2], inputs));
  const build = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
  if (build.status !== 0) throw build.error ?? Error("Site build failed");
  if (process.argv[3]) console.log("Cached images:", await saveImages(dir, process.argv[3], inputs));
}
