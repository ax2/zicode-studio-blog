import { strict as assert } from "node:assert";
import { before, after, test } from "node:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkFiles, digest, directory, jsonFile, MiB, safeName, writeNew } from "../files.mjs";
import { listen, serveSite } from "../http.mjs";
import { artifact, localCertificate, openOrigin } from "../origin.mjs";
import { activeSite, pull, readBack, rollback } from "../receiver.mjs";

const temp = mkdtempSync(join(tmpdir(), "blog-receiver-"));
const site = "lake";
const revision = "r1";
let tls;
before(() => { tls = localCertificate(temp); });
after(() => rmSync(temp, { recursive: true, force: true }));

async function fixture(t) {
  const work = mkdtempSync(join(temp, "site-"));
  const root = directory(join(work, "publications"));
  const live = await serveSite(() => activeSite(root));
  t.after(() => live.close());
  const dir = directory(join(work, "build"));
  writeNew(dir, "index.html", "First version");
  writeNew(dir, "notes/山与海/index.html", "日出");
  writeNew(dir, "a b.png", Buffer.from([0, 1, 255]));
  const snapshot = artifact(dir, site, revision);
  const origin = await openOrigin(tls, snapshot);
  t.after(() => origin.close());
  const request = { root, site, revision, id: snapshot.id, url: live.url, origin: origin.url, cert: tls.cert };
  return { root, live, dir, snapshot, request };
}

test("separate HTTPS pull, HTTP readback, idempotent retry, restart and verified rollback", async t => {
  const { root, live, dir, request } = await fixture(t);
  assert.match(request.origin, /^https:\/\/127\.0\.0\.1:/);
  assert.equal((await fetch(live.url)).status, 404);
  assert.equal((await pull(request)).files, 3);
  const liveRoot = join(root, request.id);
  writeNew(liveRoot, "unreviewed.txt", "must not be served");
  assert.equal((await fetch(live.url + "unreviewed.txt")).status, 404);
  await assert.rejects(readBack(root, live.url), /blog_pull_mismatch/);
  rmSync(join(liveRoot, "unreviewed.txt"));
  writeFileSync(join(liveRoot, "index.html"), "substituted");
  assert.equal((await fetch(live.url)).status, 404);
  writeFileSync(join(liveRoot, "index.html"), "First version");
  assert.equal(await (await fetch(live.url + "notes/山与海/")).text(), "日出");
  assert.equal((await pull(request)).unchanged, true);
  assert.equal(jsonFile(root, "state.json").history.length, 1);
  writeFileSync(join(dir, "index.html"), "Second version");
  const next = artifact(dir, site, "r2");
  const server = await openOrigin(tls, next);
  t.after(() => server.close());
  const update = { ...request, id: next.id, revision: "r2", origin: server.url };
  await assert.rejects(pull({ ...update, url: live.url + "missing/" }), /blog_pull_unavailable/);
  assert.equal(await (await fetch(live.url)).text(), "First version");
  assert.equal(jsonFile(root, "state.json").history.length, 1);
  await pull(update);
  assert.equal(await (await fetch(live.url)).text(), "Second version");
  const restarted = await serveSite(() => activeSite(root));
  t.after(() => restarted.close());
  assert.equal((await readBack(root, restarted.url)).id, next.id);
  await assert.rejects(rollback({ ...request, current: request.id }), /blog_publish_changed/);
  await rollback({ ...request, current: next.id });
  assert.equal(await (await fetch(restarted.url)).text(), "First version");
  assert.equal(jsonFile(root, "state.json").history[0].operation, "rollback");
  writeFileSync(join(root, next.id, "index.html"), "tampered");
  await assert.rejects(rollback({ ...update, current: request.id }), /blog_pull_mismatch/);
  assert.equal(activeSite(root).id, request.id);
});

test("interrupted pulls never occupy the final version path and a retry works", async t => {
  const { root, live, snapshot, request } = await fixture(t);
  const dest = join(root, request.id);
  let exposed = false;
  const interrupted = await listen(createServer(tls, (req, res) => {
    if (req.url.endsWith("manifest.json")) return res.end(snapshot.manifest);
    exposed ||= existsSync(dest);
    if (req.url.endsWith("/0")) return res.end(Buffer.from([0, 1, 255]));
    res.writeHead(503).end();
  }), 0, "https");
  t.after(() => interrupted.close());
  await assert.rejects(pull({ ...request, origin: interrupted.url }), /blog_pull_unavailable/);
  assert.equal(exposed, false);
  assert.deepEqual(readdirSync(root), []);
  assert.equal((await fetch(live.url)).status, 404);
  assert.equal((await pull(request)).id, request.id);
  assert.equal(await (await fetch(live.url)).text(), "First version");
});

test("rejects untrusted certificates, mismatched approval, redirected and corrupted downloads", async t => {
  const { root, dir, request, snapshot } = await fixture(t);
  const attempt = change => pull({ ...request, ...change });
  await assert.rejects(attempt({ cert: localCertificate(temp).cert }), /blog_pull_unavailable/);
  await assert.rejects(attempt({ site: "other" }), /blog_invalid_manifest/);
  await assert.rejects(attempt({ revision: "moved" }), /blog_invalid_manifest/);
  await assert.rejects(attempt({ origin: request.url }), /blog_pull_origin/);
  await assert.rejects(attempt({ origin: "https://example.invalid:443" }), /blog_pull_origin/);
  const redirect = await listen(createServer(tls, (_, res) => res.writeHead(302, { Location: request.origin }).end()), 0, "https");
  t.after(() => redirect.close());
  await assert.rejects(attempt({ origin: redirect.url }), /blog_pull_unavailable/);
  const corrupt = await listen(createServer(tls, (req, res) => {
    res.end(req.url.endsWith("manifest.json") ? snapshot.manifest : Buffer.from([1, 2, 3]));
  }), 0, "https");
  t.after(() => corrupt.close());
  await assert.rejects(attempt({ origin: corrupt.url }), /blog_pull_mismatch/);
  await assert.rejects(attempt({ origin: corrupt.url, id: "a".repeat(64) }), /blog_pull_mismatch/);
  writeFileSync(join(dir, "index.html"), "changed since review");
  await assert.rejects(attempt({}), /blog_pull_unavailable/);
  assert.equal(existsSync(join(root, "state.json")), false);
  assert.deepEqual(readdirSync(root), []);
});

test("manifest cannot address other folders, ambiguous names, duplicates or private files", () => {
  for (const name of ["../file", "C:/site", "foo/./bar", "foo//bar", "content\\x", ".env", "AUX.txt", "x:stream", "/root", "dot.", "trail "])
    assert.throws(() => safeName(name), /blog_invalid_path/);
  const entry = { path: "index.html", bytes: 2, sha256: digest("hi") };
  const large = [entry, ...[1, 2, 3].map(i => ({ ...entry, path: i + ".png", bytes: 90 * MiB }))];
  assert.doesNotThrow(() => checkFiles(large, 512 * MiB));
  assert.throws(() => checkFiles(large), /blog_invalid_manifest/);
  assert.throws(() => checkFiles([entry, { ...entry, path: "INDEX.html" }]), /blog_invalid_manifest/);
  assert.throws(() => checkFiles([{ ...entry, bytes: -1 }]), /blog_invalid_manifest/);
  assert.throws(() => checkFiles([{ ...entry, sha256: [entry.sha256] }]), /blog_invalid_manifest/);
  for (const path of ["key.pem", "src/diary.md", "backup.zip", "config.toml", "server.ps1"])
    assert.throws(() => checkFiles([entry, { ...entry, path }]), /blog_invalid_manifest/);
  assert.throws(() => checkFiles([{ ...entry, path: "draft.html" }]), /blog_invalid_manifest/);
});
