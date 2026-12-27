// All roots are selected by the launcher. A browser or manifest may only name files below them.
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, extname, join } from "node:path";
import { rename } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export const MiB = 1024 * 1024;
export const limits = { files: 5000, file: 100 * MiB, total: 256 * MiB, manifest: 2 * MiB };
export const digest = data => createHash("sha256").update(data).digest("hex");
export const fingerprint = value => digest(JSON.stringify(value));
export const fail = message => { throw Error(message); };

export function safeName(name) {
  if (typeof name !== "string" || name.length > 1024 || name.split("/").some(part =>
    !part || part.startsWith(".") || /[. ]$/.test(part) || /[\\:<>"|?*\p{Cc}\p{Cf}]/u.test(part) ||
    /^(con|nul|prn|aux|conin\$|conout\$|com\d|lpt\d)(\.|$)/i.test(part) || /^node_modules$/i.test(part)
  )) fail("blog_invalid_path");
  return name;
}

export function directory(root) {
  mkdirSync(root, { recursive: true });
  if (!lstatSync(root).isDirectory()) fail("blog_invalid_path");
  return root;
}

function regularFile(root, relative) {
  const parts = safeName(relative).split("/");
  let path = root;
  for (const part of parts) {
    if (!lstatSync(path).isDirectory()) fail("blog_invalid_path");
    path = join(path, part);
  }
  if (!lstatSync(path).isFile()) fail("blog_invalid_path");
  return path;
}

export function resolveFile(root, relative, publicRoot) {
  const path = regularFile(root, relative);
  const info = lstatSync(path, { bigint: true });
  if (info.nlink !== 1n) {
    // Astro can hard-link public assets into dist. Only accept a verified twin
    // at the identical safe path. Normal editor, preview and receiver reads stay strict.
    if (!publicRoot || !info.ino) fail("blog_invalid_path");
    const source = lstatSync(regularFile(publicRoot, relative), { bigint: true });
    if (source.dev !== info.dev || source.ino !== info.ino) fail("blog_invalid_path");
  }
  if (info.size > limits.file) fail("blog_file_too_large");
  return path;
}

export function bytes(root, name) {
  return readFileSync(resolveFile(root, name));
}

export function atomicWrite(path, data) {
  const temp = join(dirname(path), ".write-" + randomUUID());
  writeFileSync(temp, data, { flag: "wx", mode: 0o600 });
  try { renameSync(temp, path); }
  finally { if (existsSync(temp)) unlinkSync(temp); }
}

export function jsonFile(root, name, fallback) {
  if (!existsSync(join(root, safeName(name)))) return fallback;
  return JSON.parse(bytes(root, name).toString());
}

export function writeJson(root, name, data) {
  atomicWrite(join(root, safeName(name)), JSON.stringify(data, null, 2) + "\n");
}

export function inspect(root, ignore = () => false, maxTotal = limits.total) {
  const files = [];
  let total = 0;
  function walk(prefix) {
    const dir = join(root, prefix);
    if (!lstatSync(dir).isDirectory() || prefix.split("/").length > 48) fail("blog_invalid_path");
    for (const name of readdirSync(dir).sort()) {
      const path = prefix ? prefix + "/" + name : name;
      if (ignore(path)) continue;
      const file = join(root, safeName(path));
      const info = lstatSync(file);
      if (info.isDirectory()) {
        walk(path);
      } else {
        if (!info.isFile() || info.nlink !== 1) fail("blog_invalid_path");
        total += info.size;
        if (files.length >= limits.files || info.size > limits.file || total > maxTotal)
          fail("blog_publish_too_large");
        const data = readFileSync(file);
        files.push({ path, bytes: data.length, sha256: digest(data) });
      }
    }
  }
  walk("");
  return files;
}

const types = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript", ".json": "application/json", ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".avif": "image/avif", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff",
  ".mjs": "text/javascript", ".htm": "text/html; charset=utf-8", ".webmanifest": "application/manifest+json",
  ".ttf": "font/ttf", ".otf": "font/otf", ".pdf": "application/pdf", ".mp4": "video/mp4", ".webm": "video/webm",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".rss": "application/rss+xml", ".atom": "application/atom+xml",
};
export function mediaType(path) {
  if (["CNAME", "_headers", "_redirects"].includes(path)) return types[".txt"];
  return types[extname(path).toLowerCase()];
}

export function checkFiles(files, maxTotal = limits.total, maxFiles = limits.files) {
  if (!Array.isArray(files) || !files.length || files.length > maxFiles) fail("blog_invalid_manifest");
  let total = 0;
  const seen = new Set();
  for (const entry of files) {
    const path = safeName(entry?.path).normalize("NFC").toLowerCase();
    if (!mediaType(entry.path) || typeof entry.sha256 !== "string") fail("blog_invalid_manifest");
    total += entry.bytes;
    if (seen.has(path) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 ||
        entry.bytes > limits.file || total > maxTotal || !/^[a-f0-9]{64}$/.test(entry.sha256))
      fail("blog_invalid_manifest");
    seen.add(path);
  }
  if (!files.some(entry => entry.path === "index.html" && entry.bytes > 0)) fail("blog_invalid_manifest");
}

export function checkedBytes(root, entry) {
  const data = bytes(root, entry.path);
  if (data.length !== entry.bytes || digest(data) !== entry.sha256) fail("blog_publish_changed");
  return data;
}

export function writeNew(root, name, data) {
  const path = join(root, safeName(name));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data, { flag: "wx" });
}

export function copySnapshot(source, files, destination) {
  for (const entry of files) writeNew(destination, entry.path, checkedBytes(source, entry));
}

// A Windows file scanner can hold a handle on a just-written child. Retry only a transient lock.
export async function installDirectory(stage, destination) {
  for (const wait of [0, 50, 100, 200, 400, 800, 1500]) {
    if (wait) await delay(wait);
    if (existsSync(destination)) fail("blog_publish_changed");
    try { return await rename(stage, destination); }
    catch (error) {
      if (process.platform !== "win32" || !["EBUSY", "EPERM", "EACCES"].includes(error.code)) throw error;
    }
  }
  fail("blog_publish_write_failed");
}

export function compareFiles(expected, actual) {
  const found = new Map(actual.map(entry => [entry.path, entry.sha256]));
  const changes = Object.create(null);
  for (const entry of expected) {
    if (!found.has(entry.path)) changes[entry.path] = "missing";
    else if (found.get(entry.path) !== entry.sha256) changes[entry.path] = "changed";
    found.delete(entry.path);
  }
  for (const path of found.keys()) changes[path] = "added";
  return changes;
}
