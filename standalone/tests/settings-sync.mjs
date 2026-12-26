import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { digest, directory } from "../files.mjs";
import { settingsRepository, settingsRequest } from "../manage/github-settings.mjs";
import { siteManager } from "../manage/settings.mjs";
import { serialize } from "../manage/rules.mjs";

const repository = "studio-test/journal";
const spec = "105:" + repository;
const before = "1".repeat(40), after = "2".repeat(40), concurrent = "3".repeat(40);
const oid = n => n.toString(16).padStart(40, "0");
const ref = sha => ({ ref: "refs/heads/main", object: { type: "commit", sha } });
const path = "astro-site/src/data/studio-site.json";
const config = title => ({
  version: 1, topics: [], pages: [], tags: [], categories: [],
  placements: { hero: "", featured: [], pinned: [], hidden: [], related: [], popular: [],
    popularHidden: [], latestLimit: 8, popularLimit: 5 },
  menu: { header: [], footer: [] },
  seo: { siteTitle: title, description: "Example", author: "", summary: "", llms: false, rules: [] },
});

function fakeGithub({ repo, mode, advance, conflict, mismatch, aliases, aliasMode } = {}) {
  let current = before;
  const writes = [];
  const input = serialize(config("Remote"));
  const info = { id: 105, full_name: repository, private: true, default_branch: "main", ...repo };
  async function api(url, signal, { method = "GET", data, raw } = {}) {
    if (method !== "GET") writes.push({ url, data, method });
    if (url === "") return info;
    if (url === "/git/ref/heads/main") return ref(current);
    if (url === "/git/trees" && method === "POST") return { sha: oid(10) };
    if (url === "/git/commits" && method === "POST") {
      if (advance) current = concurrent;
      return { sha: after, tree: { sha: oid(10) }, parents: [{ sha: before }] };
    }
    if (url === "/git/refs/heads/main" && method === "PATCH") {
      if (conflict) return null;
      current = after;
      return ref(current);
    }
    if (url === "/git/commits/" + current) return { sha: current, tree: { sha: current === before ? oid(1) : oid(10) } };
    if (aliases && url === "/git/blobs/" + oid(99) && raw) return Buffer.from(aliases);
    const names = path.split("/");
    const first = current === before ? 1 : 10;
    for (const [index, name] of names.entries()) {
      const num = first + index;
      if (url === "/git/trees/" + oid(num)) {
        const file = index + 1 === names.length;
        const tree = [{ path: name, size: 420, type: file ? "blob" : "tree",
          mode: file ? (mode || "100644") : "040000", sha: oid(num + 1) }];
        if (file && aliases) tree.push({ path: "studio-tag-aliases.json", size: Buffer.byteLength(aliases),
          type: "blob", mode: aliasMode ?? "100644", sha: oid(99) });
        return { sha: oid(num), tree };
      }
    }
    if (url === "/git/blobs/" + oid(first + 4) && raw) {
      return Buffer.from(current === before || mismatch ? input : writes[0].data.tree[0].content);
    }
    throw Error("Unexpected call " + url);
  }
  return { writes, request: query => settingsRequest(spec, true, query, api), info };
}

test("source sync reads an exact private repository and updates one ordinary JSON blob with the reviewed parent", async () => {
  const remote = fakeGithub();
  const initial = await remote.request({ action: "read" });
  assert.equal(initial.head, before);
  assert.deepEqual(initial.value, config("Remote"));
  assert.equal(remote.writes.length, 0);
  const text = serialize(config("Local"));
  const result = await remote.request({ action: "update", ...initial, text });
  assert.deepEqual(result, { head: after, hash: digest(text) });
  assert.deepEqual(remote.writes[0].data, { base_tree: oid(1), tree: [{ path, mode: "100644", type: "blob", content: text }] });
  assert.deepEqual(remote.writes[1].data.parents, [before]);
  assert.deepEqual(remote.writes[2], { method: "PATCH", url: "/git/refs/heads/main", data: { force: false, sha: after } });
  assert.equal(remote.writes.length, 3);
});

test("remote tag rules must match the reviewed template and can never be written by settings sync", async () => {
  const groups = [{ name: "Example", slug: "example", aliases: ["Example", "example"] }];
  const aliases = JSON.stringify(groups);
  const aliasHash = digest(serialize(groups));
  const remote = fakeGithub({ aliases });
  const reviewed = await remote.request({ action: "read", aliasHash });
  const send = { ...reviewed, action: "update", text: serialize(config("Local")) };
  await assert.rejects(remote.request({ action: "read" }), /alias_mismatch/);
  await assert.rejects(fakeGithub().request({ action: "read", aliasHash }), /alias_mismatch/);
  await assert.rejects(fakeGithub({ aliases, aliasMode: "120000" }).request({ action: "read", aliasHash }), /settings_remote/);
  await assert.rejects(remote.request({ ...send, aliasHash: digest("changed") }), /alias_mismatch/);
  assert.equal(remote.writes.length, 0);
  await remote.request({ ...send, aliasHash });
  assert.deepEqual(remote.writes[0].data.tree.map(item => item.path), [path]);
});

test("source sync rejects public, replaced or archived repositories, symbolic links, invalid specs and unreviewed changes", async () => {
  for (const input of ["0:owner/repo", "123:../bad", "12:owner/repo?branch=name", "owner/repo", "-4:path", "1:owner/repo/path"]) {
    assert.throws(() => settingsRepository(input));
  }
  for (const options of [{ repo: { private: false } }, { repo: { id: 1 } }, { repo: { archived: true } },
    { repo: { full_name: "studio-test/other" } }, { repo: { default_branch: "other" } }, { mode: "120000" }]) {
    const remote = fakeGithub(options);
    await assert.rejects(remote.request({ action: "read" }), /settings_remote/);
    assert.equal(remote.writes.length, 0);
  }
  const remote = fakeGithub();
  const review = await remote.request({ action: "read" });
  for (const change of [{ head: concurrent }, { hash: digest("x") }, { text: "{}" }, { text: serialize(review.value) }]) {
    await assert.rejects(remote.request({ ...review, action: "update", text: serialize(config("Local")), ...change }));
    assert.equal(remote.writes.length, 0);
  }
});

test("a concurrent commit, a refused non-fast-forward update or a mismatched readback is never reported as success", async () => {
  for (const options of [{ advance: true }, { conflict: true }, { mismatch: true }]) {
    const remote = fakeGithub(options);
    const reviewed = await remote.request({ action: "read" });
    await assert.rejects(remote.request({ action: "update", ...reviewed, text: serialize(config("Local")) }), /settings_changed/);
    assert.equal(remote.writes.length, options.advance ? 2 : 3);
  }
});

function fixture(t, base) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "settings-sync-")));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const dir = directory(join(root, "site"));
  const file = join(directory(join(dir, "src/data")), "studio-site.json");
  writeFileSync(file, serialize(config("Local")));
  const list = { framework: "astro", collection: "src/content/blog", paths: [], catalog: {} };
  const remote = fakeGithub();
  const site = {
    ...list, dir, data: directory(join(root, "data")), worker: { call: async () => list },
    settingsRemote: { ...remote, base: async () => base, repository, id: 105, path },
  };
  return { file, manager: siteManager(site), writes: remote.writes };
}

test("review is separate from local saving, requires fresh explicit consent and cannot be replayed", async t => {
  const { manager, writes, file } = fixture(t, digest(serialize(config("Remote"))));
  const expected = (await manager.describe()).hash;
  async function prepare() {
    const result = await manager.remoteReview({ expected });
    assert.deepEqual(result.sections, ["seo"]);
    assert(!result.conflict && result.confirmationId);
    return { expected, confirmationId: result.confirmationId, approved: true };
  }
  const first = await prepare();
  await assert.rejects(manager.remoteSend({ ...first, approved: false }), /settings_changed/);
  await assert.rejects(manager.remoteSend(first), /settings_changed/);
  const second = await prepare();
  writeFileSync(file, serialize(config("Elsewhere")));
  await assert.rejects(manager.remoteSend(second), /settings_changed/);
  writeFileSync(file, serialize(config("Local")));
  const third = await prepare();
  assert.equal(writes.length, 0);
  assert.deepEqual(await manager.remoteSend(third), { head: after });
  assert.equal(writes.length, 3);
  await assert.rejects(manager.remoteSend(third), /settings_changed/);
  const same = await manager.remoteReview({ expected });
  assert(!same.conflict && !same.confirmationId);
  assert.deepEqual(same.sections, []);
});

test("unrelated local and remote edits require loading a draft and a separate local approval", async t => {
  const { manager, writes, file } = fixture(t, digest("unknown"));
  const expected = (await manager.describe()).hash;
  const remote = await manager.remoteReview({ expected });
  assert(remote.conflict);
  assert(!remote.confirmationId);
  assert.equal(readFileSync(file, "utf8"), serialize(config("Local")));
  const draft = await manager.review({ expected, text: serialize(remote.value) });
  const saved = await manager.save({ expected, approved: true, confirmationId: draft.confirmationId });
  assert.equal(saved.value.seo.siteTitle, "Remote");
  assert.equal(saved.history[0].hash, expected);
  const next = await manager.review({ expected: saved.hash, text: serialize(config("Resolved")) });
  const local = await manager.save({ expected: saved.hash, approved: true, confirmationId: next.confirmationId });
  const ready = await manager.remoteReview({ expected: local.hash });
  assert(!ready.conflict && ready.confirmationId);
  assert.equal(writes.length, 0);
});
