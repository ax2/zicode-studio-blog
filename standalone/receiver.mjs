// Receiving side. Its inputs contain a trusted HTTPS endpoint and an approved digest, never a source folder.
import { get as httpsGet } from "node:https";
import { get as httpGet } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { loopback } from "./http.mjs";
import {
  checkFiles, compareFiles, digest, directory, fail, inspect, installDirectory, jsonFile, limits, writeJson, writeNew,
} from "./files.mjs";

function download(url, max, { cert, expectedVersion } = {}) {
  const secure = Boolean(cert);
  const target = new URL(url);
  if (target.protocol !== (secure ? "https:" : "http:") || target.hostname !== loopback ||
      !target.port || target.username || target.password) fail("blog_pull_origin");
  return new Promise((resolve, reject) => {
    const request = (secure ? httpsGet : httpGet)(target, {
      ...(secure && { ca: cert, rejectUnauthorized: true, minVersion: "TLSv1.2" }),
      agent: false, signal: AbortSignal.timeout(15000),
    }, res => {
      if (res.statusCode !== 200 || (expectedVersion && res.headers["x-blog-version"] !== expectedVersion)) {
        res.destroy();
        reject(Error("blog_pull_unavailable"));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("error", reject);
      res.on("data", chunk => {
        size += chunk.length;
        if (size > max) res.destroy(Error("blog_pull_mismatch"));
        else chunks.push(chunk);
      });
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    request.on("error", () => reject(Error("blog_pull_unavailable")));
  });
}

export function activeSite(root) {
  const state = jsonFile(root, "state.json", {});
  if (!state.current) return null;
  if (!/^[a-f0-9]{64}$/.test(state.current)) fail("blog_invalid_manifest");
  const id = state.current;
  return {
    id, dir: join(root, id),
    get files() {
      const manifest = jsonFile(root, id + ".json");
      if (!manifest || digest(JSON.stringify(manifest)) !== id) fail("blog_invalid_manifest");
      checkFiles(manifest.files);
      return manifest.files;
    },
  };
}

function verifyTree(dir, files) {
  if (Object.keys(compareFiles(files, inspect(dir))).length) fail("blog_pull_mismatch");
}

export async function readBack(root, url) {
  const active = activeSite(root);
  if (!active) fail("blog_pull_unavailable");
  const files = active.files;
  verifyTree(active.dir, files);
  for (const entry of files) {
    const route = entry.path === "index.html" ? "" : entry.path.split("/").map(encodeURIComponent).join("/");
    const data = await download(new URL(route, url), entry.bytes, { expectedVersion: active.id });
    if (data.length !== entry.bytes || digest(data) !== entry.sha256) fail("blog_pull_mismatch");
  }
  return { id: active.id, files: files.length, checkedAt: new Date().toISOString() };
}

async function activate(root, url, id, manifest, operation) {
  const state = jsonFile(root, "state.json", { current: null, history: [] });
  if (state.current === id) return { ...await readBack(root, url), unchanged: true };
  const record = { id, revision: manifest.revision, operation, at: new Date().toISOString(), files: manifest.files.length };
  // The single pointer is the only mutable part of the live site. Readers never see a partial tree.
  writeJson(root, "state.json", { current: id, history: [record, ...state.history].slice(0, 50) });
  try { return await readBack(root, url); }
  catch (error) {
    writeJson(root, "state.json", state);
    throw error;
  }
}

export async function pull({ origin, cert, id, site, revision, root, url }) {
  if (!cert || !/^[a-f0-9]{64}$/.test(id)) fail("blog_invalid_manifest");
  const base = new URL("/" + id + "/", origin);
  const raw = await download(new URL("manifest.json", base), limits.manifest, { cert });
  if (digest(raw) !== id) fail("blog_pull_mismatch");
  const manifest = JSON.parse(raw);
  if (manifest.format !== 1 || manifest.site !== site || manifest.revision !== revision)
    fail("blog_invalid_manifest");
  checkFiles(manifest.files);
  directory(root);
  const dest = join(root, id);
  if (existsSync(dest)) verifyTree(dest, manifest.files);
  else {
    // A crash mid-download must not leave a partial directory at the permanent version ID.
    const stage = mkdtempSync(join(root, "incoming-"));
    try {
      for (const [index, entry] of manifest.files.entries()) {
        const data = await download(new URL(String(index), base), entry.bytes, { cert });
        if (data.length !== entry.bytes || digest(data) !== entry.sha256) fail("blog_pull_mismatch");
        writeNew(stage, entry.path, data);
      }
      verifyTree(stage, manifest.files);
      await installDirectory(stage, dest);
    } catch (error) {
      rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
      throw error;
    }
  }
  writeJson(root, id + ".json", manifest);
  return activate(root, url, id, manifest, "pull");
}

export async function rollback({ root, url, site, id, current }) {
  const state = jsonFile(root, "state.json", {});
  if (!/^[a-f0-9]{64}$/.test(id) || state.current !== current || current === id ||
      !state.history?.some(record => record.id === id)) fail("blog_publish_changed");
  const manifest = jsonFile(root, id + ".json");
  if (!manifest || manifest.site !== site || digest(JSON.stringify(manifest)) !== id)
    fail("blog_invalid_manifest");
  checkFiles(manifest.files);
  verifyTree(join(root, id), manifest.files);
  return activate(root, url, id, manifest, "rollback");
}
