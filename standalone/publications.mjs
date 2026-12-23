import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import {
  compareFiles, copySnapshot, directory, fail, fingerprint, inspect, installDirectory, jsonFile, safeName, writeJson,
} from "./files.mjs";
import { artifact } from "./origin.mjs";

function identity(folder) {
  if (!existsSync(folder)) return null;
  const stat = lstatSync(folder, { bigint: true });
  return stat.isDirectory() && stat.ino ? String(stat.dev) + ":" + String(stat.ino) : null;
}

// History and baselines are kept outside the exported site. The browser cannot supply a destination path.
export function publications({ id, data, builds }) {
  const root = directory(join(data, "exports"));
  const records = directory(join(data, "records"));
  const reviews = new Map();
  const history = () => jsonFile(records, "history.json", []);
  const save = list => writeJson(records, "history.json", list);

  function find(publicationId) {
    const entry = history().find(item => item.id === publicationId);
    if (!entry) fail("blog_publish_record_unavailable");
    return entry;
  }

  function compare(publicationId, locate = false) {
    const entry = find(publicationId);
    const baseline = jsonFile(records, entry.id + ".json");
    if (!baseline?.identity || fingerprint(baseline.files) !== entry.digest) return { status: "baselineUnavailable" };
    let destination = join(root, safeName(basename(entry.destination)));
    if (identity(destination) !== baseline.identity && locate) {
      const name = readdirSync(root).find(item => identity(join(root, item)) === baseline.identity);
      if (name) {
        destination = join(root, safeName(name));
        save(history().map(record => record.id === entry.id ? { ...record, destination } : record));
      }
    }
    if (identity(destination) !== baseline.identity) return { status: "targetUnavailable" };
    try {
      const changes = compareFiles(baseline.files, inspect(destination));
      return { status: "compared", destination, changes, complete: true };
    } catch {
      return { status: "compared", destination, changes: { "/": "unreadable" }, complete: false };
    }
  }

  function source({ buildId, publicationId }) {
    if (publicationId === undefined) return builds.snapshot(buildId);
    const entry = find(publicationId);
    const report = compare(publicationId);
    if (entry.outcome !== "verified" || !report.complete || Object.keys(report.changes).length)
      fail("blog_publish_historical_artifact_unavailable");
    const snapshot = artifact(report.destination, id, entry.digest);
    if (fingerprint(snapshot.files) !== entry.digest) fail("blog_publish_changed");
    return snapshot;
  }

  async function prepare({ buildId, publicationId }) {
    const snapshot = await source({ buildId, publicationId });
    const key = randomUUID();
    const destination = join(root, "site-" + new Date().toISOString().slice(0, 10) + "-" + key.slice(0, 8));
    if (reviews.size >= 8) reviews.delete(reviews.keys().next().value);
    reviews.set(key, { buildId, publicationId, destination, expected: snapshot.id, expires: Date.now() + 900000 });
    return {
      confirmationId: key, source: snapshot.dir, destination, files: snapshot.files.map(file => file.path),
      totalBytes: snapshot.files.reduce((total, file) => total + file.bytes, 0),
    };
  }

  async function confirm(key) {
    const review = reviews.get(key);
    reviews.delete(key);
    if (!review || review.expires < Date.now() || existsSync(review.destination)) fail("blog_publish_changed");
    const snapshot = await source(review);
    if (snapshot.id !== review.expected) fail("blog_publish_changed");
    const list = history();
    const entry = {
      id: (list[0]?.id ?? 0) + 1, startedAt: new Date().toISOString(), completedAt: null, outcome: "pending", error: null,
      destination: review.destination, source: snapshot.dir, files: snapshot.files.length, digest: fingerprint(snapshot.files),
    };
    list.unshift(entry);
    save(list);
    const stage = mkdtempSync(join(root, ".export-"));
    let installed = false;
    try {
      copySnapshot(snapshot.dir, snapshot.files, stage);
      await installDirectory(stage, entry.destination);
      installed = true;
      const key = identity(entry.destination);
      writeJson(records, entry.id + ".json", { identity: key, files: snapshot.files });
      entry.outcome = key && fingerprint(inspect(entry.destination)) === entry.digest ? "verified" : "unverified";
    } catch (error) {
      if (process.env.BLOG_DEBUG) console.error("Export", error);
      entry.error = "blog_publish_write_failed";
      entry.outcome = installed ? "unverified" : "failed";
    } finally {
      rmSync(stage, { force: true, recursive: true });
      entry.completedAt = new Date().toISOString();
    }
    let historySaved = true;
    try { save(list); } catch { historySaved = false; }
    if (!installed) fail("blog_publish_write_failed");
    return { destination: entry.destination, files: entry.files, verified: entry.outcome === "verified", historySaved };
  }

  return { history, compare, prepare, confirm, cancel: key => reviews.delete(key) };
}
