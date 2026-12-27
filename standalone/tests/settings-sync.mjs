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

function fakeGithub({ repo, mode, advance, conflict, mismatch, aliases, aliasMode, source } = {}) {
  let current = before;
  const writes = [], urls = [];
  const input = serialize(config("Remote"));
  const info = { id: 105, full_name: repository, private: true, default_branch: "main", ...repo };
  async function api(url, signal, { method = "GET", data, raw } = {}) {
    urls.push(url);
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
    if (source && url === "/git/trees/" + oid(51)) {
      if (source.offline) throw Error("Unavailable");
      return { sha: oid(51), truncated: false, tree: [{ path: "blog", type: "tree", mode: "040000", sha: oid(52) }] };
    }
    if (source && url === "/git/trees/" + oid(52) + "?recursive=1")
      return { sha: oid(52), truncated: false, ...source };
    const names = path.split("/");
    const first = current === before ? 1 : 10;
    for (const [index, name] of names.entries()) {
      const num = first + index;
      if (url === "/git/trees/" + oid(num)) {
        const file = index + 1 === names.length;
        const tree = [{ path: name, size: 420, type: file ? "blob" : "tree",
          mode: file ? (mode || "100644") : "040000", sha: oid(num + 1) }];
        if (name === "data" && source) tree.push({ path: "content", type: "tree", mode: "040000", sha: oid(51) });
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
  return { urls, writes, request: query => settingsRequest(spec, true, query, api), info };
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

function fixture(t, base, remote = fakeGithub(), now) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "settings-sync-")));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const dir = directory(join(root, "site"));
  const file = join(directory(join(dir, "src/data")), "studio-site.json");
  writeFileSync(file, serialize(config("Local")));
  const list = { framework: "astro", collection: "src/content/blog", paths: [], catalog: {} };
  const site = {
    ...list, dir, data: directory(join(root, "data")), worker: { call: async () => list },
    settingsRemote: { ...remote, base: async () => base, repository, id: 105, path },
  };
  return { file, dir, list, manager: siteManager(site, now), writes: remote.writes };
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

// Git's blob ID for "hello\n", from git hash-object --stdin.
const hello = "ce013625030ba8dba906f756967f9e9ca394464a";
const item = (fields = {}) => ({ path: "nested/entry.mdx", type: "blob", mode: "100644", sha: hello, ...fields });

async function linked(t, source, configure, now) {
  const remote = fakeGithub({ source });
  const state = fixture(t, digest(serialize(config("Remote"))), remote, now);
  const { dir, file, list, manager } = state;
  const folder = directory(join(dir, list.collection, "nested"));
  const article = join(folder, "entry.mdx");
  writeFileSync(article, "hello\r\n");
  writeFileSync(join(folder, "local.md"), "unrelated local changes");
  writeFileSync(join(dir, "astro.config.mjs"), " site: 'https://journal.example',");
  list.paths = ["nested/entry.mdx", "nested/local.md"];
  list.catalog = {
    [list.paths[0]]: { title: "Post", description: "Selected", urlSlug: "entry", column: "Notes" },
    [list.paths[1]]: { title: "Other", description: "Unselected", urlSlug: "local" },
  };
  const value = config("Local");
  if (configure) configure(value);
  else value.placements.pinned = ["entry"];
  writeFileSync(file, serialize(value));
  const { hash: expected, health } = await manager.describe();
  assert.deepEqual(health.errors, []);
  const review = () => manager.remoteReview({ expected });
  const send = ({ confirmationId }) => manager.remoteSend({ expected, approved: true, confirmationId });
  return { ...state, article, review, send, urls: remote.urls };
}

test("checks selected versions, accepts Windows line endings and never sends local paths or data", async t => {
  const { review, send, writes, urls } = await linked(t, { tree: [item(), item({ path: "unrelated.md", sha: oid(333) })] });
  const verified = await review();
  assert.deepEqual(verified.articleCheck, { matched: 1, total: 1 });
  assert(verified.confirmationId);
  assert.equal(writes.length, 0);
  assert.deepEqual(await send(verified), { head: after });
  assert.equal(urls.filter(url => url.endsWith("?recursive=1")).length, 2);
  assert(!urls.includes("/git/blobs/" + hello));
  assert.equal(writes.length, 3);
  assert.deepEqual(writes[0].data.tree.map(x => x.path), [path]);
  assert.doesNotMatch(JSON.stringify([urls, writes]), /hello|nested|local\.md|ce013625|unrelated/);
  assert(!JSON.stringify(verified).includes(hello));
  assert(!JSON.stringify(verified).includes("nested/entry.mdx"));
  assert(!JSON.stringify(verified).includes("unrelated.md"));
});

test("deduplicates articles and locates each affected section without blocking local save or remote read", async t => {
  const { review, send, manager, writes } = await linked(t, { tree: [] }, value => {
    value.placements.archive = ["entry"];
    value.placements.promotion = { label: "Card", title: "Title", description: "", href: "/blog/entry/", name: "More", hidden: false };
    value.topics = [{ title: "Topic", description: "", slug: "topic", href: "", posts: ["entry"], featured: false, hidden: false }];
    value.columns = [{ name: "Notes", menu: true, home: true, description: "", posts: ["entry"] }];
    const term = { name: "Example", sources: [], posts: ["entry"], featured: false, hidden: false, description: "" };
    value.categories = [term];
    value.tags = [term];
    value.menu.header = [{ label: "More", href: "https://journal.example/blog/entry/?ref=menu", hidden: false }];
    value.menu.footer = [{ label: "Other", href: "https://external.example/blog/local/", hidden: false }];
    value.pages = [{ slug: "links", title: "Links", description: "", hidden: false, noindex: false, body: "[Entry](/blog/entry#more)" }];
    value.seo.rules = [{ path: "/blog/%65ntry", title: "", description: "", canonical: "", noindex: false }];
  });
  const check = await review();
  assert(!check.confirmationId);
  assert.equal(check.value.seo.siteTitle, "Remote");
  assert.deepEqual(check.articleCheck, { total: 1, matched: 0 });
  assert.deepEqual(check.health.errors.map(e => e.section).sort(),
    ["categories", "columns", "menu", "pages", "placements", "seo", "tags", "topics"]);
  assert(check.health.errors.every(row => row.code === "sourceMissing" && row.target === "/blog/entry/"));
  await assert.rejects(send(check), /settings_changed/);
  const { hash: expected } = await manager.describe();
  const local = await manager.review({ expected, text: serialize(check.value) });
  assert(local.confirmationId);
  const saved = await manager.save({ expected, approved: true, confirmationId: local.confirmationId });
  assert.equal(saved.value.seo.siteTitle, "Remote");
  assert.equal(writes.length, 0);
});

test("an incomplete, inaccessible or ambiguous tree cannot authorize a write", async t => {
  for (const [source, code] of [
    [{ tree: [item({ sha: oid(99) })] }, "sourceChanged"],
    [{ tree: [item({ path: "nested/Entry.mdx" })] }, "sourceMissing"],
    [{ tree: [item({ mode: "120000" })] }, "sourceUnavailable"],
    [{ tree: [item()], truncated: true }, "sourceUnavailable"],
    [{ tree: [item()], sha: oid(123) }, "sourceUnavailable"],
    [{ tree: [item(), item()] }, "sourceUnavailable"],
    [{ offline: true }, "sourceUnavailable"],
  ]) {
    const { review, writes } = await linked(t, source);
    const check = await review();
    assert.equal(check.health.errors[0].code, code);
    assert(!check.confirmationId);
    assert.equal(writes.length, 0);
  }
});

test("rechecks the selected body, remote tree and expiry before creating any remote object", async t => {
  let now = 100;
  const source = { tree: [item()] };
  const { review, send, article, writes } = await linked(t, source, null, () => now);
  const first = await review();
  writeFileSync(article, "body-only edit\r\n");
  await assert.rejects(send(first), /settings_changed/);
  assert.equal((await review()).health.errors[0].code, "sourceChanged");
  writeFileSync(article, "hello\n");
  const expired = await review();
  now += 600000;
  await assert.rejects(send(expired), /settings_changed/);
  const last = await review();
  source.tree = [];
  await assert.rejects(send(last), /settings_changed/);
  assert.equal(writes.length, 0);
});

test("links only in hidden content, text or a foreign site do not select a local article", async t => {
  const { review, urls } = await linked(t, { tree: [] }, value => {
    value.menu.header = [{ label: "Unlisted", href: "/blog/entry/", hidden: true }];
    value.pages = [{ slug: "links", title: "Links", description: "", hidden: false, noindex: false,
      body: "Plain /blog/entry/ or [remote](https://other.example/blog/local/)." }];
  });
  const check = await review();
  assert(check.confirmationId);
  assert.equal(check.articleCheck, undefined);
  assert(!urls.includes("/git/trees/" + oid(51)));
});
