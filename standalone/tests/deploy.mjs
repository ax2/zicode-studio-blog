import { strict as assert } from "node:assert";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bytes, digest, directory, writeNew } from "../files.mjs";
import { listen } from "../http.mjs";
import { localCertificate } from "../origin.mjs";
import { seedSite, starterSites } from "../sites.mjs";
import { workspace } from "../workspace.mjs";
import { git } from "../sync.mjs";
import { inspectArticles, pageProtection } from "../deploy/articles.mjs";
import { inspectSource, sourceGuard } from "../deploy/source-guard.mjs";
import { configuration } from "../deploy/config.mjs";
import { releaseSnapshot, scanOutput, validateManifest } from "../deploy/manifest.mjs";
import { fixture } from "../deploy/fixture.mjs";
import { githubFixture } from "../deploy/github-fixture.mjs";
import { acceptanceTarget, verifyRelay } from "../deploy/acceptance.mjs";
import { command, envelope, remoteStatus, validity } from "../deploy/protocol.mjs";
import { publisher } from "../deploy/publisher.mjs";
import { receiver } from "../deploy/receiver.mjs";
import { probePaths } from "../deploy/probe.mjs";
import { httpsBase } from "../deploy/storage.mjs";

const scratch = mkdtempSync(join(tmpdir(), "blog-channel-"));
let tls;
before(() => { tls = localCertificate(scratch); });
after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }));

function siteFixture(root) {
  const dir = directory(join(root, "source"));
  const output = directory(join(dir, "dist"));
  writeNew(output, "index.html", "home v1");
  writeNew(output, "blog/二/index.html", "two");
  writeNew(output, "logo.png", "logo");
  const list = { framework: "astro", collection: "src/content/blog", paths: ["secret.md", "draft.md"],
    catalog: { "secret.md": { tags: ["私密"], urlSlug: "locked", heroImage: "/heroes/old.jpg" },
      "draft.md": { draft: true } } };
  const usage = { used: { "public/images/other.png": ["src/content/blog/secret.md:6"] }, unused: ["public/uploads/old.png"] };
  const worker = { call: async message => message.action === "list" ? list : usage };
  return { ...list, worker, dir, output };
}

async function setup(t, createRelay = fixture) {
  const root = mkdtempSync(join(scratch, "scenario-"));
  const site = siteFixture(root);
  const relay = await createRelay(root, tls);
  t.after(() => relay.close());
  const writers = relay.authors.map(author => publisher(site, author));
  const server = await receiver(relay.server);
  t.after(() => server.close());
  return { ...relay, writer: writers[0], other: writers[1], site, origin: server, root };
}

async function wait(writer, phase) {
  const stop = Date.now() + 30000;
  while (Date.now() < stop) {
    const result = writer.progress();
    if (!["uploading", "scanning", "submitting"].includes(result.phase)) {
      assert.equal(result.phase, phase, JSON.stringify(result).slice(0, 400));
      return result;
    }
    await delay(5);
  }
  assert.fail("job did not finish");
}
async function submit(writer, options = { external: true }) {
  writer.prepare(options);
  const review = await wait(writer, "review");
  writer.confirm({ ...review, approved: true });
  await wait(writer, "submitted");
  return review;
}

test("article inventory is local, flags duplicate routes and recognizes custom, flat and non-public output", async () => {
  const site = siteFixture(mkdtempSync(join(scratch, "articles-")));
  const append = (path, entry) => { site.paths.push(path); site.catalog[path] = entry; };
  append("two.md", { title: "Two", urlSlug: "二" });
  append("guide.md", { title: "Guide", customUrl: "/guides/one/" });
  append("not-built.md", { title: "Missing" });
  append("unsafe.md", { title: "Unexpected", customUrl: "https://example.org" });
  append("later.md", { title: "Later", pubDate: "2999-12-31" });
  append("archived.md", { title: "Archived", offline: true });
  writeNew(site.output, "guides/one/index.html", "guide");
  writeNew(site.output, "blog/later.html", "not public");
  const result = await releaseSnapshot(site, { external: true }, { channel: "articles" });
  assert.deepEqual(result.articles.counts, { included: 2, hidden: 4, missing: 1, review: 1 });
  assert.equal(result.articles.rows.find(row => row.path === "unsafe.md").reason, "route");
  assert.doesNotMatch(result.raw.toString(), /secret|draft|Missing|Unexpected|archived|later|\.md"/);
  append("also.md", { urlSlug: "二" });
  const conflict = await releaseSnapshot(site, { external: true }, { channel: "articles" });
  assert.equal(conflict.articles.rows.filter(row => row.reason === "collision").length, 2);
  const hugo = { framework: "hugo", collection: "content/posts", paths: ["page/index.md", "page2.md", "hidden.md"],
    catalog: { "page/index.md": {}, "page2.md": { customUrl: "/docs/guide.html" }, "hidden.md": { tags: ["私密"] } } };
  const { articles } = await inspectArticles({}, hugo, [{ path: "posts/page.html" }, { path: "docs/guide.html" }]);
  assert.deepEqual(articles.counts, { included: 2, hidden: 1, missing: 0, review: 0 });
});

test("preflight detects stale external pages and binds approval to article bodies without sending them", async t => {
  const { site, writer, calls } = await setup(t);
  const source = join(site.dir, site.collection, "two.md");
  writeNew(site.dir, site.collection + "/two.md", "First text");
  const list = await site.worker.call({ action: "list" });
  list.collectionGuard = true;
  list.paths.push("two.md");
  list.catalog["two.md"] = { title: "Two", urlSlug: "二" };
  utimesSync(source, 1990000000, 1990000000);
  const stale = await releaseSnapshot(site, { external: true }, { channel: "articles" });
  assert.equal(stale.articles.rows.at(-1).reason, "stale");
  const protectedClient = publisher(site, { protectArticles: true, channel: "articles" });
  protectedClient.prepare({ external: true });
  assert.equal((await wait(protectedClient, "review")).coverageBlocked, true);
  utimesSync(source, 100, 100);
  writer.prepare({ external: true });
  const review = await wait(writer, "review");
  assert.equal(review.articles.counts.included, 1);
  writeFileSync(source, "Other text");
  utimesSync(source, 100, 100);
  writer.confirm({ ...review, approved: true });
  assert.equal((await wait(writer, "error")).error, "blog_publish_changed");
  assert.equal(calls.some(call => call.method === "PUT"), false);
});

test("source review reads a parent checkout without fetching or trusting cached refs for a release", async t => {
  const { site, authors, calls, root } = await setup(t);
  const list = await site.worker.call({ action: "list" });
  for (const name of list.paths) writeNew(site.dir, site.collection + "/" + name, "draft content");
  writeFileSync(join(root, ".gitignore"), "source/dist/\nlive/\n");
  await git(root, ["init", "--initial-branch=main"]);
  const commit = async text => {
    await git(root, ["add", ".gitignore", "source"]);
    await git(root, ["commit", "-m", text]);
    return git(root, ["rev-parse", "HEAD"]);
  };
  const head = await commit("source");
  await git(root, ["update-ref", "refs/remotes/origin/main", head]);
  const guard = sourceGuard({ root, branch: "main" }, site.dir, true);
  const cached = await inspectSource(site, list.paths.map(path => ({ path })), guard);
  assert.equal(cached.state, "cached");
  assert.equal(cached.blocked, true);
  if (process.platform === "win32") {
    // Git resolves the real spelling even when Windows passes an 8.3 path or
    // an upper-case temporary directory to the editor.
    const alternate = root.toUpperCase();
    const alias = sourceGuard({ root: alternate, branch: "main" }, join(alternate, "source"), true);
    const check = await inspectSource({ ...site, dir: join(alternate, "source") }, [], alias);
    assert.equal(check.state, "cached");
    assert.equal(check.head, head);
    assert.equal(check.blocked, true);
  }
  const nested = sourceGuard({ root: site.dir, branch: "main" }, site.dir, true);
  assert.equal((await inspectSource(site, [], nested)).state, "unreadable");
  const article = "source/" + site.collection + "/" + list.paths[0];
  await git(root, ["update-index", "--assume-unchanged", article]);
  assert.equal((await inspectSource(site, [], guard)).state, "unreadable");
  await git(root, ["update-index", "--no-assume-unchanged", article]);
  assert.throws(() => sourceGuard({ root: scratch, branch: "main" }, site.dir, true), /deploy_config/);
  for (const branch of ["../main", "a..b", "x/.hidden", "main.lock", "main?"]) {
    assert.throws(() => sourceGuard({ root, branch }, site.dir, true), /deploy_config/);
  }
  assert.throws(() => sourceGuard({ root, branch: "main", credentials: "foreign" }, site.dir, true), /deploy_config/);
  const online = { ...guard, upstream: async () => head };
  const client = publisher(site, { ...authors[0], sourceGuard: online });
  client.prepare({ external: true });
  const initial = await wait(client, "review");
  assert.equal(initial.sourceCheck.state, "synced");
  assert.equal(initial.blocked, false);
  writeNew(site.dir, "public/images/changed.png", "image");
  writeFileSync(join(site.dir, site.collection, list.paths[0]), "changed article");
  client.confirm({ ...initial, approved: true });
  assert.equal((await wait(client, "error")).error, "blog_publish_changed");
  client.prepare({ external: true });
  const dirty = await wait(client, "review");
  assert.equal(dirty.blocked, true);
  assert.deepEqual(dirty.sourceCheck.changes, { articles: 1, assets: 1, site: 0, other: 0 });
  assert.throws(() => client.confirm({ ...dirty, approved: true }), /publish_changed/);
  const newHead = await commit("next");
  client.prepare({ external: true });
  assert.equal((await wait(client, "review")).sourceCheck.state, "diverged");
  online.upstream = async () => newHead;
  client.prepare({ external: true });
  const repeat = await wait(client, "review");
  assert.equal(repeat.blocked, false);
  online.upstream = async () => { throw Error("not available"); };
  client.confirm({ ...repeat, approved: true });
  assert.equal((await wait(client, "error")).error, "blog_publish_changed");
  assert.equal(calls.some(call => call.method === "PUT"), false);
  assert.equal(await git(root, ["rev-parse", "refs/remotes/origin/main"]), head);
  let checks = 0;
  online.upstream = async () => ++checks === 3 ? head : newHead;
  client.prepare({ external: true });
  const approved = await wait(client, "review");
  client.confirm({ ...approved, approved: true });
  assert.equal((await wait(client, "error")).error, "blog_publish_changed");
  assert.equal(checks, 3);
  assert.equal((await client.status()).state, "empty");
  assert.ok(calls.some(call => call.method === "PUT" && call.key.startsWith("blobs/")));
  assert.equal(calls.some(call => call.method === "PUT" && call.key === "channel.json"), false);
});

test("source comparison pins the repository identity and branch using read-only API requests", async t => {
  const { site, root, metadata, source, calls, behavior } = await setup(t, githubFixture);
  const guard = sourceGuard({ root, branch: "main", repository: metadata.full_name, repositoryId: metadata.id },
    site.dir, false, source.read, source.transport);
  assert.equal(await guard.upstream(), "1".repeat(40));
  assert.deepEqual(calls.filter(c => c.role === "source").map(c => c.path), ["", "/git/ref/heads/main"]);
  metadata.id++;
  await assert.rejects(guard.upstream(), /deploy_config/);
  metadata.id--;
  behavior.missingDefault = true;
  await assert.rejects(guard.upstream());
  assert.ok(calls.every(c => c.method === "GET"));
});

test("protected paths survive old clients, normal releases and a separately approved rollback", async t => {
  const { site, server, origin, writer, authors } = await setup(t);
  server.protectArticles = ["blog/"];
  const guarded = publisher(site, { ...authors[1], protectArticles: server.protectArticles });
  const initial = await submit(guarded);
  assert.equal((await origin.poll()).current, initial.target);
  writeNew(site.output, "blog/third/index.html", "third");
  const second = await submit(guarded);
  assert.equal((await origin.poll()).current, second.target);
  rmSync(join(site.output, "blog/third/index.html"));
  guarded.prepare({ external: true });
  const blocked = await wait(guarded, "review");
  assert.deepEqual(blocked.protectedPages, ["blog/third/index.html"]);
  assert.throws(() => guarded.confirm({ ...blocked, approved: true }), /publish_changed/);
  await submit(writer);
  const denied = await origin.poll();
  assert.equal(denied.error, "blog_deploy_articles");
  assert.equal(denied.current, second.target);
  assert.equal(await (await fetch(origin.url + "blog/third/")).text(), "third");
  await submit(guarded, { rollbackId: initial.target });
  assert.equal((await origin.poll()).current, initial.target);
  for (const invalid of [[], "blog/", ["../bad/"], ["blog"], ["/posts/"], [""]])
    assert.throws(() => pageProtection(invalid), /deploy_config/);
});

test("offline scope excludes private variants, non-static files, reserved folders and aliases before hashing", async () => {
  const site = siteFixture(mkdtempSync(join(scratch, "scope-")));
  for (const path of [
    "blog/draft/index.html", "blog/locked/index.html", "private/index.html", "novels/hidden.png",
    "images/other.png", "heroes/featured/old-960.webp", "heroes/old.webp", "uploads/old.png",
    "apps/kept/index.html", "readme.md", "source.js.map", "package.json",
  ]) writeNew(site.output, path, "private");
  writeFileSync(join(site.output, ".env"), "omitted");
  const options = { channel: "offline", exclude: ["apps/"] };
  const first = await releaseSnapshot(site, { external: true }, options);
  assert.deepEqual(first.manifest.files.map(file => file.path), ["blog/二/index.html", "index.html", "logo.png"]);
  const offline = publisher(site, options);
  offline.prepare({ external: true });
  const review = await wait(offline, "review");
  assert.equal(first.id, review.target);
  assert.throws(() => offline.confirm({ ...review, approved: true }), /publish_changed/);
  const base = first.manifest.files[1];
  for (const path of ["index.HTML", "../bad.html", "apps/file.txt", "private/index.html", "a%2Fb.txt", "test?#.txt",
    "x\\.html", ".ssh/id.html", "con.html", "index.html/child.html"]) {
    assert.throws(() => validateManifest({ ...first.manifest, files: [base, { ...base, path }] }, "offline", ["apps/"]));
  }
  const foreign = join(site.dir, "unrelated");
  writeFileSync(foreign, "foreign");
  linkSync(foreign, join(site.output, "bad.css"));
  await assert.rejects(releaseSnapshot(site, { external: true }, options), /invalid_path|ENOENT/);
  const publicRoot = directory(join(site.dir, "public"));
  linkSync(foreign, join(publicRoot, "bad.css"));
  const allowed = await releaseSnapshot(site, { external: true }, options);
  assert.ok(allowed.manifest.files.some(file => file.path === "bad.css"));
  assert.throws(() => bytes(site.output, "bad.css"), /invalid_path/);
});

test("both authors can disconnect after handoff, receiver verifies once, next update uploads one file and rollback needs no author source", async t => {
  const { site, writer, other, origin, calls, objects, server } = await setup(t);
  assert.equal((await fetch(origin.url)).status, 503);
  const release = await submit(writer);
  assert.equal((await other.status()).state, "pending");
  await writer.close();
  const result = await origin.poll();
  assert.equal(result.state, "verified");
  assert.equal(result.current, release.target);
  assert.equal((await origin.poll()).state, "unchanged");
  assert.equal(await (await fetch(origin.url)).text(), "home v1");
  assert.equal(await (await fetch(origin.url + "blog/二/")).text(), "two");
  assert.equal((await fetch(origin.url + "__studio/blog")).status, 404);
  assert.equal((await fetch(origin.url, { method: "POST" })).status, 403);
  assert.equal((await other.status()).current, release.target);
  calls.length = 0;
  writeFileSync(join(site.output, "index.html"), "home v2");
  const update = await submit(other);
  assert.equal(update.uploadBytes, 7);
  assert.equal((await origin.poll()).current, update.target);
  assert.equal(await (await fetch(origin.url)).text(), "home v2");
  assert.equal(calls.filter(call => call.key.startsWith("blobs/") && call.method === "PUT").length, 1);
  assert.equal(calls.filter(call => call.key.startsWith("blobs/") && call.method === "GET").length, 1);
  assert.ok(calls.every(call => call.method !== "PUT" || (call.who === "receiver") === call.key.startsWith("receipts/")));
  await origin.close();
  const restarted = await receiver(server);
  t.after(() => restarted.close());
  assert.equal(await (await fetch(restarted.url)).text(), "home v2");
  const oldJob = objects.get("channel.json");
  rmSync(site.output, { recursive: true });
  const back = await submit(other, { rollbackId: release.target });
  assert.equal(back.uploadBytes, 0);
  assert.equal((await restarted.poll()).current, release.target);
  assert.equal(await (await fetch(restarted.url)).text(), "home v1");
  objects.set("channel.json", oldJob);
  await assert.rejects(restarted.poll(), /deploy_invalid/);
  assert.equal(await (await fetch(restarted.url)).text(), "home v1");
});

test("single-use review, changed output, cancellation, concurrent authors and ambiguous object commit", async t => {
  const { site, writer, other, origin, behavior, objects, calls } = await setup(t);
  writer.prepare({ external: true });
  const first = await wait(writer, "review");
  assert.throws(() => writer.confirm(first), /publish_changed/);
  writeFileSync(join(site.output, "index.html"), "changed");
  writer.confirm({ ...first, approved: true });
  assert.equal((await wait(writer, "error")).error, "blog_publish_changed");
  assert.throws(() => writer.confirm({ ...first, approved: true }), /publish_changed/);
  writer.prepare({ external: true });
  writer.cancel();
  assert.equal((await wait(writer, "error")).error, "blog_deploy_cancelled");
  assert.equal(objects.size, 0);
  writer.prepare({ external: true });
  const stale = await wait(writer, "review");
  behavior.disconnect = key => key === "channel.json";
  const winner = await submit(other);
  assert.equal(calls.filter(call => call.method === "PUT" && call.key === "channel.json").length, 1);
  writer.confirm({ ...stale, approved: true });
  assert.equal((await wait(writer, "error")).error, "blog_publish_changed");
  assert.equal((await origin.poll()).current, winner.target);
  assert.equal((await writer.status()).state, "verified");
});

test("network interruption, damaged blobs and bad readback leave the prior site available; receipt retry is idempotent", async t => {
  const { site, writer, origin, objects, behavior, server } = await setup(t);
  const original = await submit(writer);
  await origin.poll();
  writeFileSync(join(site.output, "index.html"), "changed");
  const update = await submit(writer);
  writeNew(server.root, "incoming-" + writer.progress().id + "/partial.txt", "interrupted");
  behavior.failRead = key => key.startsWith("blobs/");
  await assert.rejects(origin.poll(), /deploy_network/);
  assert.equal((await writer.status()).state, "pending");
  assert.equal(await (await fetch(origin.url)).text(), "home v1");
  assert.ok(readdirSync(server.root).every(name => !name.startsWith("incoming-")));
  behavior.failRead = null;
  const object = "blobs/" + digest("changed");
  objects.set(object, Buffer.from("tamper!"));
  assert.equal((await origin.poll()).error, "blog_pull_mismatch");
  assert.equal((await writer.status()).state, "rejected");
  assert.equal((await writer.status()).current, original.target);
  assert.ok(!existsSync(join(server.root, update.target)));
  objects.set(object, Buffer.from("changed"));
  await submit(writer);
  const probe = await listen(createServer(tls, (req, res) => res.end("unexpected")), 0, "https");
  t.after(() => probe.close());
  server.publicUrl = new URL(probe.url);
  server.probeCA = tls.cert;
  assert.equal((await origin.poll()).error, "blog_deploy_readback");
  assert.equal(await (await fetch(origin.url)).text(), "home v1");
  delete server.publicUrl;
  await submit(writer);
  behavior.failWrite = key => key.startsWith("receipts/");
  await assert.rejects(origin.poll(), /deploy_network/);
  assert.equal(await (await fetch(origin.url)).text(), "changed");
  const before = readFileSync(join(server.root, "state.json"));
  behavior.failWrite = null;
  assert.equal((await origin.poll()).state, "unchanged");
  assert.deepEqual(readFileSync(join(server.root, "state.json")), before);
  assert.equal((await writer.status()).state, "verified");
});

test("untrusted instructions, expired reviews, unauthorized receipts, cross-site replay and redirects are refused", async t => {
  const { writer, origin, objects, authors, behavior, server } = await setup(t);
  for (const value of ["http://foo/", "https://a:b@invalid/", "https://invalid/?a=b", "https://invalid/#abc"])
    assert.throws(() => httpsBase(value));
  const config = authors[0];
  const release = await submit(writer);
  const raw = objects.get("channel.json");
  const data = { sequence: 1, parent: null, before: null, version: release.target, operation: "publish",
    issued: Date.now() - validity - 1000, expires: Date.now() - 1000 };
  for (const body of [
    Buffer.from("{}"),
    envelope(config.signingKey, "release", "another-site", data),
    envelope(generateKeyPairSync("ed25519").privateKey, "release", config.channel, data),
  ]) {
    objects.set("channel.json", body);
    await assert.rejects(origin.poll(), /deploy_invalid/);
  }
  objects.set("channel.json", envelope(config.signingKey, "release", config.channel, data));
  assert.equal((await origin.poll()).error, "blog_deploy_expired");
  const { id } = await command(config);
  objects.set("receipts/" + id, raw);
  await assert.rejects(remoteStatus(config), /deploy_invalid/);
  await assert.rejects(config.store.write("receipts/" + id, raw), /deploy_config/);
  await assert.rejects(server.store.write("channel.json", raw), /deploy_config/);
  behavior.redirect = true;
  await assert.rejects(writer.status(), /deploy_network/);
  assert.equal((await fetch(origin.url)).status, 503);
});

test("two workstations at the same revision race at the channel write, including the initial publish", async t => {
  const { writer, other, origin, site, behavior } = await setup(t);
  for (const text of ["release 1", "release 2"]) {
    writeFileSync(join(site.output, "index.html"), text);
    const both = [writer, other];
    const barrier = Promise.withResolvers();
    let count = 0;
    behavior.beforeCommit = async () => {
      if (++count === 2) barrier.resolve();
      await barrier.promise;
    };
    const reviews = await Promise.all(both.map(async client => {
      client.prepare({ external: true });
      return wait(client, "review");
    }));
    both.forEach((client, i) => client.confirm({ ...reviews[i], approved: true }));
    for (let n = 0; n < 200 && count !== 2; n++) await delay(10);
    barrier.resolve();
    assert.equal(count, 2);
    for (let n = 0; n < 200 && both.some(client => client.progress().phase === "submitting"); n++) await delay(10);
    assert.deepEqual(both.map(client => client.progress().phase).sort(), ["error", "submitted"]);
    assert.equal(both.find(client => client.progress().phase === "error").progress().error, "blog_publish_changed");
    assert.equal((await origin.poll()).state, "verified");
    assert.equal(await (await fetch(origin.url)).text(), text);
    assert.equal((await writer.status()).current, (await other.status()).current);
  }
});

test("unsupported conditional writes are detected before sending any site bytes", async t => {
  const { writer, behavior, objects, calls } = await setup(t);
  for (const feature of ["ignoreCreate", "ignoreMatch"]) {
    behavior[feature] = true;
    writer.prepare({ external: true });
    const review = await wait(writer, "review");
    writer.confirm({ ...review, approved: true });
    assert.equal((await wait(writer, "error")).error, "blog_deploy_conditions");
    assert.deepEqual([...objects.keys()], ["conditions-v1"]);
    assert.ok(calls.every(call => call.method !== "PUT" || call.key === "conditions-v1"));
    delete behavior[feature];
  }
});

test("approval pins the catalog, and interruption during a transfer leaves no instruction", async t => {
  const { site, writer, behavior, objects } = await setup(t);
  writer.prepare({ external: true });
  const review = await wait(writer, "review");
  site.catalog["draft.md"].title = "Content changed without rebuilding";
  writer.confirm({ ...review, approved: true });
  assert.equal((await wait(writer, "error")).error, "blog_publish_changed");
  assert.ok(!objects.has("channel.json"));
  let cancelled = false;
  behavior.failWrite = key => {
    if (!key.startsWith("blobs/")) return false;
    if (!cancelled) { cancelled = true; writer.cancel(); }
    return true;
  };
  writer.prepare({ external: true });
  writer.confirm({ ...await wait(writer, "review"), approved: true });
  assert.equal((await wait(writer, "error")).error, "blog_deploy_cancelled");
  assert.ok(!objects.has("channel.json"));
  delete behavior.failWrite;
  await submit(writer);
  assert.ok(objects.has("channel.json"));
});

test("signed receipts cannot go backwards after a restart or disappear after verification", async t => {
  const { site, authors, origin, objects, root } = await setup(t);
  const desktop = { ...site, data: directory(join(root, "profile")) };
  const client = publisher(desktop, authors[0]);
  await submit(client);
  await origin.poll();
  const first = objects.get("channel.json");
  const done = await client.status();
  const key = "receipts/" + done.id;
  const receipt = objects.get(key);
  objects.delete(key);
  await assert.rejects(publisher(desktop, authors[0]).status(), /deploy_invalid/);
  objects.set(key, receipt);
  writeFileSync(join(site.output, "index.html"), "another");
  await submit(client);
  await origin.poll();
  assert.equal((await client.status()).sequence, 2);
  objects.set("channel.json", first);
  await assert.rejects(publisher(desktop, authors[0]).status(), /deploy_invalid/);
  const saved = readdirSync(desktop.data).find(name => name.startsWith("delivery-"));
  writeFileSync(join(desktop.data, saved), "{");
  const reopened = publisher(desktop, authors[0]);
  assert.ok(reopened.info.online);
  await assert.rejects(reopened.status(), /deploy_invalid/);
});

test("only a launched folder can publish, switching workspaces revokes a previous approval", async t => {
  const root = mkdtempSync(join(scratch, "workspace-"));
  const sources = ["one", "two"].map(name => {
    const dir = realpathSync(directory(join(root, name)));
    seedSite(dir, starterSites[0]);
    writeNew(dir, "dist/index.html", "synthetic " + name);
    return dir;
  });
  const relay = await fixture(root, tls);
  t.after(() => relay.close());
  const deploy = { ...relay.authors[0], sourceDir: sources[0] };
  const home = join(root, "profile");
  await assert.rejects(workspace({ home, sites: [sources[1]], deploy }), /deploy_config/);
  const app = await workspace({ home, sites: sources, deploy });
  t.after(() => app.close());
  const { sites: [a, b] } = await app.invoke({ action: "sites" });
  const run = (site, action, rest) => app.invoke({ site: site.id, action, ...rest });
  const info = (await run(a, "liveStatus")).deployment;
  assert.deepEqual(Object.keys(info).sort(), ["channel", "host", "online"]);
  assert.ok(info.online);
  let review = await run(a, "prepareDeployment", { external: true });
  for (let n = 0; n < 400 && review.phase === "scanning"; n++) {
    await delay(10);
    review = await run(a, "deploymentProgress");
  }
  assert.equal(review.phase, "review");
  await run(b, "choose");
  assert.equal((await run(b, "liveStatus")).deployment.online, false);
  const confirm = () => run(a, "confirmDeployment", { confirmationId: review.confirmationId, approved: true });
  await assert.rejects(confirm(), /site_changed/);
  await run(a, "choose");
  await assert.rejects(confirm(), /publish_changed/);
  assert.equal(relay.objects.size, 0);
});

test("configuration is role-specific, outside source trees, and a receiver will not adopt old website files", async t => {
  const { site, server, root } = await setup(t);
  const file = join(root, "publisher.json");
  const profile = { role: "publisher", sourceDir: site.dir, channel: "test-site", offline: true };
  writeFileSync(file, JSON.stringify(profile));
  assert.equal(configuration(file, "publisher").store, undefined);
  assert.throws(() => configuration(file, "receiver"), /deploy_config/);
  const leaked = join(site.dir, "inside.json");
  writeFileSync(leaked, JSON.stringify(profile));
  assert.throws(() => configuration(leaked, "publisher"), /deploy_config/);
  const guarded = { ...profile, protectArticles: true, sourceGuard: { root, branch: "main" } };
  const external = join(mkdtempSync(join(scratch, "other-")), "guarded.json");
  writeFileSync(external, JSON.stringify(guarded));
  const config = configuration(external, "publisher");
  assert.equal(config.sourceGuard.root, realpathSync.native(root));
  assert.equal(config.protectArticles, true);
  for (const patch of [guarded, { channel: "../channel" }, { exclude: ["../secrets"] }, { sourceDir: "relative" }]) {
    writeFileSync(file, JSON.stringify({ ...profile, ...patch }));
    assert.throws(() => configuration(file, "publisher"), /deploy_config/);
  }
  await assert.rejects(receiver({ ...server, root: site.output }), /deploy_config/);
  assert.equal(readFileSync(join(site.output, "index.html"), "utf8"), "home v1");
});

test("a stale feed, index or public page containing a hidden route blocks the entire transfer", async t => {
  const { site, writer, calls } = await setup(t);
  writeNew(site.output, "search-index.json", '{"url":"\\/blog\\/locked\\/"}');
  writeNew(site.output, "rss.xml", "<link>https://blog.example/blog/draft</link>");
  writeNew(site.output, "listing.html", " ".repeat(65532) + '<a href="/blog/secret/">draft</a>');
  writeNew(site.output, "safe.html", '<a href="/blog/locked-other/">safe</a>');
  writer.prepare({ external: true });
  const review = await wait(writer, "review");
  assert.deepEqual(review.flagged.sort(), ["listing.html", "rss.xml", "search-index.json"]);
  assert.throws(() => writer.confirm({ ...review, approved: true }), /publish_changed/);
  assert.equal(calls.filter(item => item.method === "PUT").length, 0);
});

test("receipts survive a process exit before acknowledgement and a modified state cannot activate another directory", async t => {
  const { site, writer, origin, server, behavior } = await setup(t);
  const first = await submit(writer);
  await origin.poll();
  writeFileSync(join(site.output, "index.html"), "replacement");
  const second = await submit(writer);
  behavior.failWrite = key => key.startsWith("receipts/");
  await assert.rejects(origin.poll(), /deploy_network/);
  await origin.close();
  assert.equal((await writer.status()).state, "pending");
  delete behavior.failWrite;
  const restarted = await receiver(server);
  try {
    assert.equal((await restarted.poll()).state, "unchanged");
    assert.equal((await writer.status()).current, second.target);
  } finally { await restarted.close(); }
  const filename = join(server.root, "state.json");
  const state = JSON.parse(readFileSync(filename));
  writeFileSync(filename, JSON.stringify({ ...state, current: first.target }));
  await assert.rejects(receiver(server), /deploy_invalid/);
  writeFileSync(filename, JSON.stringify(state));
  writeFileSync(join(server.root, second.target, "index.html"), "corrupted at rest");
  await assert.rejects(receiver(server), /pull_mismatch/);
});

test("parallel scans keep manifest ordering, detect late private links and drain on cancellation", async () => {
  const site = siteFixture(mkdtempSync(join(scratch, "large-")));
  for (let i = 0; i < 36; i++) writeNew(site.output, "album/" + i + "/item.png", "data" + i);
  const link = '<a href="/blog/locked/">hidden</a>';
  writeNew(site.output, "archive.html", " ".repeat(256 * 1024 - 13) + link);
  const config = { channel: "sample" };
  const first = await releaseSnapshot(site, { external: true }, config);
  assert.deepEqual(first.flagged, ["archive.html"]);
  const again = await releaseSnapshot(site, { external: true }, config);
  assert.equal(again.id, first.id);
  const stop = new AbortController();
  const reason = Error("cancel scan");
  await assert.rejects(scanOutput(site.output, path => {
    if (path.endsWith("item.png")) stop.abort(reason);
  }, stop.signal), reason);
  const files = await scanOutput(site.output);
  assert.deepEqual(files, first.manifest.files);
});

test("the bounded scanner verifies empty files and rejects size changes after stat", async () => {
  const root = mkdtempSync(join(scratch, "scan-"));
  const file = join(root, "empty.txt");
  writeFileSync(file, "");
  assert.deepEqual(await scanOutput(root), [{ path: "empty.txt", bytes: 0, sha256: digest("") }]);
  for (const value of ["longer", ""]) {
    writeFileSync(file, "start");
    await assert.rejects(scanOutput(root, undefined, undefined, undefined, {
      check() { writeFileSync(file, value); },
    }), /blog_publish_changed/);
  }
});

test("a lost acknowledgement still prunes obsolete files and retries only the signed receipt", async t => {
  const { site, writer, origin, server, behavior } = await setup(t);
  const first = await submit(writer);
  await origin.poll();
  writeFileSync(join(site.output, "index.html"), "second");
  const second = await submit(writer);
  await origin.poll();
  writeFileSync(join(site.output, "index.html"), "third");
  const third = await submit(writer);
  let observed;
  behavior.failWrite = key => {
    if (!key.startsWith("receipts/")) return false;
    observed = existsSync(join(server.root, first.target));
    return true;
  };
  await assert.rejects(origin.poll());
  assert.equal(observed, true);
  assert.equal(existsSync(join(server.root, first.target)), false);
  assert.equal(existsSync(join(server.root, second.target)), true);
  assert.equal(await (await fetch(origin.url)).text(), "third");
  behavior.failWrite = undefined;
  assert.equal((await origin.poll()).state, "unchanged");
  assert.equal((await writer.status()).current, third.target);
});

test("the receiver retains just the two verified versions across cleanup and rollback", async t => {
  const { site, writer, origin, server } = await setup(t);
  const ids = [];
  for (let i = 1; i <= 4; i++) {
    writeFileSync(join(site.output, "index.html"), "page " + i);
    ids.push((await submit(writer)).target);
    assert.equal((await origin.poll()).state, "verified");
    const installed = readdirSync(server.root).filter(name => /^[a-f0-9]{64}$/.test(name));
    assert.deepEqual(installed.sort(), ids.slice(-2).sort());
  }
  await submit(writer, { rollbackId: ids[2] });
  assert.equal((await origin.poll()).previous, ids[3]);
  assert.equal(await (await fetch(origin.url)).text(), "page 3");
});

for (const starter of starterSites) {
  test(starter.framework + " workspace build is delivered through the real host with a separate read-only origin", async t => {
    const { host } = await import("../host.mjs");
    const root = mkdtempSync(join(scratch, "built-"));
    const sourceDir = realpathSync(directory(join(root, "sample")));
    seedSite(sourceDir, starter);
    const relay = await fixture(root, tls);
    t.after(() => relay.close());
    const app = await host({ home: join(root, "profile"), sites: [sourceDir], port: 0,
      deploy: { ...relay.authors[0], sourceDir } });
    t.after(() => app.close());
    let site;
    async function call(action, input) {
      const result = await fetch(app.url + "__studio/blog", {
        method: "POST", headers: { origin: new URL(app.url).origin, "content-type": "application/json" },
        body: JSON.stringify({ site, action, ...input }),
      });
      const { data, error } = await result.json();
      assert.equal(error, undefined);
      return data;
    }
    async function finish() {
      for (let i = 0; i < 600; i++) {
        const job = await call("deploymentProgress");
        if (!["scanning", "uploading", "submitting"].includes(job.phase)) return job;
        await delay(25);
      }
      assert.fail("delivery timeout");
    }
    site = (await call("sites")).selected;
    const engine = starter.framework === "astro" ? "Astro" : "Hugo";
    const approval = await call("prepare" + engine + "Build");
    let build = await call("start" + engine + "Build", { confirmationId: approval.id });
    for (let n = 0; n < 500 && build.state === "running"; n++) {
      await delay(25);
      build = await call(starter.framework + "BuildStatus");
    }
    assert.equal(build.state, "completed", build.error);
    await call("prepareDeployment", { buildId: build.buildId });
    const review = await finish();
    assert.equal(review.phase, "review", review.error);
    assert.equal(review.source, build.revision);
    assert.ok(!review.files.some(file => file.path.includes("field-kit")));
    assert.deepEqual(review.flagged, []);
    await call("confirmDeployment", { confirmationId: review.confirmationId, approved: true });
    const sent = await finish();
    assert.equal(sent.phase, "submitted", sent.error);
    assert.equal((await call("deploymentStatus")).state, "pending");
    const endpoint = await receiver(relay.server);
    t.after(() => endpoint.close());
    assert.equal((await endpoint.poll()).current, review.target);
    assert.equal((await call("deploymentStatus")).state, "verified");
    const page = await fetch(endpoint.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), starter.framework === "astro" ? /winter-ferry/ : /posts\/coast/);
  });
}

test("readback paths are relative, bounded and cannot leave the configured HTTPS prefix", () => {
  assert.deepEqual(probePaths(["blog/二/", "logo.png"]).map(item => item.route), ["", "blog/%E4%BA%8C/", "logo.png"]);
  for (const path of ["", "/", "/other", "https://example.org/", "//host/", "page?key", "a/%2e%2e/b", "a/#x",
    "a/../b", "a//b", "a\\b", "index.html", "a/.file", "c:/files"]) assert.throws(() => probePaths([path]));
  for (const values of [null, true, {}, ["a/", "a/index.html"], new Array(13).fill("a")])
    assert.throws(() => probePaths(values));
});

test("server verifies home, article and asset over a prefixed HTTPS route, rejects a stale asset and restores", async t => {
  const { writer, server, origin, site } = await setup(t);
  let stale = false, redirect = false;
  const requests = [];
  const web = await listen(createServer(tls, async (req, res) => {
    requests.push(req.url);
    if (!req.url.startsWith("/check/")) return res.writeHead(404).end();
    if (redirect && req.url.includes("/blog/")) return res.writeHead(302, { location: "/unexpected" }).end();
    const reply = await fetch(origin.url + req.url.slice("/check/".length));
    res.setHeader("x-blog-version", reply.headers.get("x-blog-version"));
    res.end(stale && req.url.endsWith("logo.png") ? "oops" : Buffer.from(await reply.arrayBuffer()));
  }), 0, "https");
  t.after(() => web.close());
  server.publicUrl = new URL("check/", web.url);
  server.probeCA = tls.cert;
  server.probePaths = ["blog/二/", "logo.png"];
  const first = await submit(writer);
  const ok = await origin.poll();
  assert.equal(ok.probe, "https");
  assert.equal((await writer.status()).checks, 3);
  assert.deepEqual(requests, ["/check/", "/check/blog/%E4%BA%8C/", "/check/logo.png"]);
  writeFileSync(join(site.output, "index.html"), "home v2");
  stale = true;
  await submit(writer);
  assert.equal((await origin.poll()).state, "rejected");
  const bad = await writer.status();
  assert.equal(bad.failedCheck, 3);
  assert.equal(bad.current, first.target);
  assert.equal(await (await fetch(origin.url)).text(), "home v1");
  stale = false;
  redirect = true;
  await submit(writer);
  assert.equal((await origin.poll()).failedCheck, 2);
  assert.equal(requests.includes("/unexpected"), false);
  server.probePaths = ["not-built/"];
  const previousLength = requests.length;
  await submit(writer);
  assert.equal((await origin.poll()).error, "blog_deploy_probe_missing");
  assert.equal(requests.length, previousLength);
  assert.equal((await writer.status()).current, first.target);
  server.probePaths = ["blog/二/", "logo.png"];
  redirect = false;
  await submit(writer);
  assert.equal((await origin.poll()).state, "verified");
  assert.equal(await (await fetch(origin.url)).text(), "home v2");
  await origin.close();
  const restarted = await receiver(server);
  t.after(() => restarted.close());
  assert.equal(await (await fetch(restarted.url)).text(), "home v2");
});

test("hosted verification is opt-in, tests both read scopes and never reuses a channel", async t => {
  const root = mkdtempSync(join(scratch, "hosted-"));
  const options = { channel: "accept-123456", repository: "studio-test/relay", repositoryId: 42 };
  const confirm = "studio-test/relay@42/accept-123456";
  const relay = await githubFixture(root, tls, options.channel);
  t.after(() => relay.close());
  for (const patch of [{ channel: "production" }, { channel: "accept-x" }, { repositoryId: 0 },
    { confirm: "yes" }, { repository: "other/repo", confirm }, { repositoryId: 43, confirm }])
    assert.throws(() => acceptanceTarget({ ...options, ...patch }), /blog_deploy_config/);
  relay.behavior.missingDefault = true;
  await assert.rejects(verifyRelay(options, relay), /blog_deploy_default/);
  relay.behavior.missingDefault = false;
  relay.behavior.denyReceipts = true;
  await assert.rejects(verifyRelay(options, relay), /blog_deploy_denied/);
  relay.behavior.denyReceipts = false;
  const read = await verifyRelay(options, relay);
  assert.equal(read.readOnly, true);
  assert.equal(read.bothRolesReadable, true);
  assert.ok(relay.calls.every(call => call.method === "GET"));
  const outcome = await verifyRelay({ ...options, confirm }, relay);
  assert.equal(outcome.staleReviewRejected, true);
  assert.deepEqual(outcome.outcomes.map(x => x.operation), ["publish", "publish", "rollback"]);
  assert.equal(outcome.outcomes[0].version, outcome.outcomes[2].version);
  assert.equal(outcome.outcomes[2].uploadBytes, 0);
  assert.equal(relay.deployments.length, 3);
  await assert.rejects(verifyRelay({ ...options, confirm }, relay), /blog_deploy_channel_used/);
  assert.equal(relay.deployments.length, 3);
});

test("GitHub private relay packs small files, splits large ones, resumes receipts and reuses data on rollback", async t => {
  const { writer, other, origin, site, calls, behavior, deployments, server, authors } = await setup(t, githubFixture);
  writeNew(site.output, "docs/large.pdf", Buffer.alloc(12 * 1024 * 1024 + 73, 42));
  for (let i = 0; i < 120; i++) writeNew(site.output, "item/" + i + ".txt", "file " + i);
  writeNew(site.output, "empty.txt", "");
  writeNew(site.output, "duplicate.txt", "file 2");
  const first = await submit(writer);
  assert.equal(first.files.length, 126);
  assert.equal(calls.filter(call => call.method === "POST" && call.path === "/git/blobs").length, 2);
  assert.deepEqual(calls.find(call => call.path === "/git/trees").inline, ["version-" + first.target + ".json", "channel.json"]);
  assert.equal((await other.status()).state, "pending");
  await writer.close();
  behavior.denyStatus = true;
  await assert.rejects(origin.poll(), /deploy_denied/);
  assert.equal((await other.status()).state, "pending");
  assert.equal(deployments.length, 1);
  behavior.denyStatus = false;
  assert.equal((await origin.poll()).state, "unchanged");
  assert.equal(deployments.length, 1);
  assert.equal((await other.status()).state, "verified");
  assert.equal(await (await fetch(origin.url + "duplicate.txt")).text(), "file 2");
  assert.equal((await fetch(origin.url + "empty.txt")).status, 200);
  assert.equal((await (await fetch(origin.url + "docs/large.pdf")).arrayBuffer()).byteLength, 12 * 1024 * 1024 + 73);
  assert.ok(calls.every(call => call.method === "GET" || (call.role === "receiver") === call.path.startsWith("/deployments")));
  await assert.rejects(server.store.write("channel.json", Buffer.from("")), /deploy_config/);
  await assert.rejects(authors[0].store.write("receipts/" + first.target, Buffer.from("")), /deploy_config/);
  calls.length = 0;
  writeFileSync(join(site.output, "index.html"), "modified");
  const second = await submit(other);
  assert.equal(second.uploadBytes, 8);
  assert.equal(calls.filter(call => call.method === "POST" && call.path === "/git/blobs").length, 1);
  assert.deepEqual(calls.find(call => call.path === "/git/trees").inline, ["version-" + second.target + ".json", "channel.json"]);
  assert.equal((await origin.poll()).current, second.target);
  assert.equal(await (await fetch(origin.url)).text(), "modified");
  calls.length = 0;
  await submit(other, { rollbackId: first.target });
  assert.equal(calls.filter(call => call.method === "POST" && call.path === "/git/blobs").length, 0);
  assert.deepEqual(calls.find(call => call.path === "/git/trees").inline, ["channel.json"]);
  assert.equal((await origin.poll()).current, first.target);
  assert.equal(await (await fetch(origin.url)).text(), "home v1");
  assert.equal(deployments.length, 3);
});

test("compressed GitHub deltas share one download, preserve old files and roll back", async t => {
  const { writer, origin, site, calls } = await setup(t, (root, cert) => githubFixture(root, cert, "demo", true));
  const first = await submit(writer);
  assert.equal((await origin.poll()).current, first.target);
  calls.length = 0;
  const body = "<p>正文 + article</p>".repeat(8192);
  writeFileSync(join(site.output, "index.html"), body);
  writeNew(site.output, "post.html", body + "end");
  const second = await submit(writer);
  const uploads = calls.filter(call => call.method === "POST" && call.path === "/git/blobs");
  assert.equal(uploads.length, 1);
  assert.ok(uploads[0].bytes < 4096);
  calls.length = 0;
  assert.equal((await origin.poll()).current, second.target);
  // Signed command, version index, and one shared compressed block.
  assert.equal(calls.filter(call => call.path.startsWith("/git/blobs/")).length, 3);
  assert.equal(await (await fetch(origin.url + "post.html")).text(), body + "end");
  writeFileSync(join(site.output, "logo.png"), "updated");
  const third = await submit(writer);
  assert.equal((await origin.poll()).current, third.target);
  await submit(writer, { rollbackId: second.target });
  assert.equal((await origin.poll()).current, second.target);
  assert.equal(await (await fetch(origin.url)).text(), body);
  assert.equal(await (await fetch(origin.url + "logo.png")).text(), "logo");
});

test("GitHub retains the separate upload for a large version index", async t => {
  const { authors, calls } = await setup(t, githubFixture);
  const body = Buffer.from("one");
  const file = { path: "index.html", bytes: body.length, sha256: digest(body) };
  const files = [file, ...Array.from({ length: 1400 }, (_, i) =>
    ({ ...file, path: ("p".repeat(90) + "/").repeat(8) + String(i).padStart(4, "0") + ".html" }))];
  const manifest = { format: 1, channel: "demo", source: "external", files };
  validateManifest(manifest, "demo");
  const target = digest(JSON.stringify(manifest));
  const entries = await authors[0].store.stage({
    base: {}, target, manifest, pending: [file], load: async () => body, completed() {},
  }, new AbortController().signal);
  assert.match(entries.get("version-" + target + ".json"), /^[a-f0-9]{40}$/);
  assert.ok(calls.some(call => call.path === "/git/blobs" && call.bytes > 1024 * 1024));
});

test("GitHub rejects public repositories, renamed or replaced targets, redirects, and invalid deploy reports", async t => {
  const { writer, origin, metadata, behavior, deployments, calls } = await setup(t, githubFixture);
  const original = { ...metadata };
  for (const patch of [{ private: false }, { visibility: "public" }, { full_name: "another/name" },
    { id: 8 }, { archived: true }, { fork: true }, { default_branch: "studio-blog-demo" }]) {
    Object.assign(metadata, patch);
    await assert.rejects(writer.status(), /deploy_private/);
    Object.assign(metadata, original);
  }
  behavior.redirect = true;
  await assert.rejects(writer.status(), /deploy_network/);
  behavior.redirect = false;
  behavior.limited = true;
  await assert.rejects(writer.status(), /deploy_rate/);
  behavior.limited = false;
  assert.ok(calls.every(call => call.method === "GET"));
  await submit(writer);
  await origin.poll();
  deployments[0].payload.receipt = "{}";
  await assert.rejects(writer.status(), /deploy_invalid/);
});

test("GitHub enforces a single fast-forward winner and keeps serving the last verified tree after corruption", async t => {
  const { writer, other, origin, behavior, site, deployments } = await setup(t, githubFixture);
  const winner = await submit(writer);
  await origin.poll();
  const clients = [writer, other];
  writeFileSync(join(site.output, "index.html"), "new home");
  const approvals = await Promise.all(clients.map(async client => {
    client.prepare({ external: true });
    return wait(client, "review");
  }));
  let count = 0;
  const gate = Promise.withResolvers();
  behavior.beforeCommit = async () => {
    if (++count === 2) gate.resolve();
    await gate.promise;
  };
  clients.forEach((client, i) => client.confirm({ ...approvals[i], approved: true }));
  for (let i = 0; i < 1000 && count < 2; i++) await delay(20);
  gate.resolve();
  assert.equal(count, 2);
  for (let i = 0; i < 500 && clients.some(client => client.progress().phase === "submitting"); i++) await delay(20);
  assert.deepEqual(clients.map(client => client.progress().phase).sort(), ["error", "submitted"]);
  assert.equal(clients.find(client => client.progress().phase === "error").progress().error, "blog_publish_changed");
  behavior.corrupt = (_, size) => size === 8;
  const failure = await origin.poll();
  assert.equal(failure.error, "blog_pull_mismatch");
  assert.equal(deployments.at(-1).statuses[0].state, "failure");
  assert.equal((await other.status()).current, winner.target);
  assert.equal(await (await fetch(origin.url)).text(), "home v1");
});

test("GitHub interrupted final push is reconciled through the channel without publishing twice", async t => {
  const { writer, origin, behavior, deployments, calls } = await setup(t, githubFixture);
  behavior.disconnect = true;
  const review = await submit(writer);
  const offset = calls.findIndex(call => call.path === "/git/refs");
  assert.ok(offset >= 0 && calls.length > offset + 1);
  assert.ok(calls.slice(offset + 1).every(call => call.method === "GET"));
  const status = await writer.status();
  assert.equal(status.id, writer.progress().id);
  assert.equal(status.state, "pending");
  assert.throws(() => writer.confirm({ ...review, approved: true }), /publish_changed/);
  writer.prepare({ external: true });
  assert.equal((await wait(writer, "error")).error, "blog_deploy_pending");
  assert.equal((await origin.poll()).current, review.target);
  assert.equal((await origin.poll()).state, "unchanged");
  assert.equal(deployments.length, 1);
});

test("automated delivery scans twice and rejects a changed tree before signing", async t => {
  const { site, root, authors, calls, behavior, writer } = await setup(t);
  assert.throws(() => writer.publishPush("1".repeat(40), null), /deploy_config/);
  const list = await site.worker.call({ action: "list" });
  list.paths.push("two.md");
  list.catalog["two.md"] = { urlSlug: "二" };
  for (const name of list.paths) writeNew(site.dir, site.collection + "/" + name, "body");
  writeFileSync(join(root, ".gitignore"), "source/dist/\nlive/\n");
  await git(root, ["init", "--initial-branch=main"]);
  await git(root, ["add", ".gitignore", "source"]);
  await git(root, ["commit", "-m", "source"]);
  const head = await git(root, ["rev-parse", "HEAD"]);
  const guard = sourceGuard({ root, branch: "main" }, site.dir, true);
  const source = { ...guard, upstream: async () => head };
  const call = site.worker.call;
  let scans = 0;
  site.worker.call = async message => {
    if (message.action === "imageUsage") scans++;
    return call(message);
  };
  const client = publisher({ ...site, pushSource: digest("push") },
    { ...authors[0], sourceGuard: source, protectArticles: true, automation: {} });
  client.publishPush("1".repeat(40), null);
  assert.equal((await client.settled()).error, "blog_auto_review");
  assert.equal(calls.some(c => c.method === "PUT"), false);
  scans = 0;
  behavior.failWrite = key => {
    if (key.startsWith("manifests/")) writeFileSync(join(site.output, "logo.png"), "edit");
    return false;
  };
  client.publishPush(head, null);
  assert.equal((await client.settled()).error, "blog_publish_changed");
  assert.equal(scans, 2);
  assert.equal(calls.some(c => c.method === "PUT" && c.key === "channel.json"), false);
  behavior.failWrite = undefined;
  scans = 0;
  client.publishPush(head, null);
  assert.equal((await client.settled()).phase, "submitted");
  assert.equal(scans, 2);
});

test("reused files stay independent of the previous version and damaged copies are fetched again", async t => {
  const { site, writer, origin, server, calls } = await setup(t);
  const first = await submit(writer);
  assert.equal((await origin.poll()).state, "verified");
  const previous = join(server.root, first.target);
  writeFileSync(join(previous, "logo.png"), "oops");
  writeFileSync(join(site.output, "index.html"), "home v2");
  const second = await submit(writer);
  const offset = calls.length;
  assert.equal((await origin.poll()).current, second.target);
  const fetched = calls.slice(offset).filter(c => c.method === "GET").map(c => c.key);
  assert.ok(fetched.includes("blobs/" + digest("logo")));
  assert.ok(!fetched.includes("blobs/" + digest("two")));
  const current = join(server.root, second.target);
  assert.equal(readFileSync(join(current, "logo.png"), "utf8"), "logo");
  const article = "blog/二/index.html";
  writeFileSync(join(previous, article), "old");
  assert.equal(readFileSync(join(current, article), "utf8"), "two");
});

test("standby reuse rotates independent files and still verifies rollback after restart", async t => {
  const { server, writer, site, origin } = await setup(t);
  await origin.close();
  const settings = { ...server, reuseStaging: true };
  const versions = [];
  const file = id => join(server.root, id, "logo.png");
  const inode = path => statSync(path, { bigint: true }).ino;
  for (let n = 0; n < 4; n++) {
    const next = await receiver(settings);
    const old = versions.at(-1)?.id;
    const cached = old && inode(file("standby-" + old));
    writeFileSync(join(site.output, "index.html"), "page " + n);
    const { target } = await submit(writer);
    assert.equal((await next.poll()).current, target);
    assert.equal(await (await fetch(next.url)).text(), "page " + n);
    await next.close();
    if (old) {
      assert.equal(inode(file(target)), cached);
      assert.notEqual(inode(file(old)), cached);
    }
    if (versions.length >= 2) assert.equal(inode(file("standby-" + target)), versions.at(-2).inode);
    versions.push({ id: target, inode: inode(file(target)) });
  }
  const latest = await receiver(settings);
  t.after(() => latest.close());
  await submit(writer, { rollbackId: versions[2].id });
  assert.equal((await latest.poll()).current, versions[2].id);
  assert.equal(await (await fetch(latest.url)).text(), "page 2");
});

test("damaged and extra standby files are discarded, never promoted or served", async t => {
  const { server, writer, site, origin } = await setup(t);
  await origin.close();
  const settings = { ...server, reuseStaging: true };
  const first = await receiver(settings);
  const { target } = await submit(writer);
  assert.equal((await first.poll()).current, target);
  await first.close();
  const standby = join(server.root, "standby-" + target);
  writeFileSync(join(standby, "logo.png"), "oops");
  writeNew(standby, "unexpected.html", "hidden");
  const second = await receiver(settings);
  t.after(() => second.close());
  assert.equal(await (await fetch(second.url + "logo.png")).text(), "logo");
  writeFileSync(join(site.output, "index.html"), "page 2");
  const update = await submit(writer);
  assert.equal((await second.poll()).current, update.target);
  assert.equal(await (await fetch(second.url + "logo.png")).text(), "logo");
  assert.equal(existsSync(join(server.root, update.target, "unexpected.html")), false);
  writeFileSync(join(server.root, target, "logo.png"), "edit old");
  assert.equal(await (await fetch(second.url + "logo.png")).text(), "logo");
});

test("standby keeps valid files independent through removal, failed acknowledgement and retry", async t => {
  const { server, writer, site, origin, behavior } = await setup(t);
  await origin.close();
  const next = await receiver({ ...server, reuseStaging: true });
  t.after(() => next.close());
  writeNew(site.output, "obsolete.css", "obsolete");
  await submit(writer);
  await next.poll();
  rmSync(join(site.output, "obsolete.css"));
  writeFileSync(join(site.output, "index.html"), "updated");
  const { target } = await submit(writer);
  behavior.failWrite = key => key.startsWith("receipts/");
  await assert.rejects(next.poll(), /deploy_network/);
  delete behavior.failWrite;
  assert.equal((await next.poll()).state, "unchanged");
  assert.equal((await writer.status()).current, target);
  assert.equal((await fetch(next.url + "obsolete.css")).status, 404);
  writeFileSync(join(site.output, "index.html"), "third");
  const third = await submit(writer);
  assert.equal((await next.poll()).current, third.target);
  assert.equal(await (await fetch(next.url)).text(), "third");
});

test("a failed download never retries as a standby cache miss", async t => {
  const { server, writer, site, origin, objects, calls } = await setup(t);
  await origin.close();
  const next = await receiver({ ...server, reuseStaging: true });
  t.after(() => next.close());
  const first = await submit(writer);
  await next.poll();
  writeFileSync(join(site.output, "index.html"), "page v2");
  await submit(writer);
  const key = "blobs/" + digest("page v2");
  objects.set(key, Buffer.from("invalid"));
  const offset = calls.length;
  const result = await next.poll();
  assert.equal(result.state, "rejected");
  assert.equal(result.current, first.target);
  assert.equal(calls.slice(offset).filter(c => c.method === "GET" && c.key === key).length, 1);
  assert.equal(await (await fetch(next.url)).text(), "home v1");
});

test("only a signed, explicitly reviewed draft removal is accepted and republishing keeps later edits", async t => {
  const { site, authors, server, origin, objects, writer: legacy } = await setup(t);
  server.protectArticles = true;
  const writer = publisher(site, { ...authors[0], protectArticles: true });
  const path = "blog/story/index.html";
  site.paths.push("story.md");
  site.catalog["story.md"] = { title: "Story", draft: false };
  writeNew(site.output, path, "story");
  await submit(writer);
  assert.equal((await origin.poll()).state, "verified");
  site.catalog["story.md"].draft = true;
  writeFileSync(join(site.output, "blog/二/index.html"), "new edition");
  writer.prepare({ external: true });
  const blocked = await wait(writer, "review");
  assert.equal(blocked.candidate, path);
  assert.equal(blocked.blocked, true);
  writer.prepare({ external: true, unpublish: "blog/二/index.html" });
  assert.equal((await wait(writer, "error")).error, "blog_deploy_articles");
  site.catalog["alias.md"] = { draft: true, urlSlug: "story" };
  site.paths.push("alias.md");
  writer.prepare({ external: true, unpublish: path });
  assert.equal((await wait(writer, "error")).error, "blog_deploy_articles");
  site.paths.pop();
  delete site.catalog["alias.md"];
  const down = await submit(writer, { external: true, unpublish: path });
  assert.equal(down.unpublish, path);
  const job = await command(server);
  assert.equal(job.operation, "publish");
  assert.equal(job.unpublish, path);
  assert.equal((await origin.poll()).state, "verified");
  assert.equal((await fetch(origin.url + "blog/story/")).status, 404);
  assert.equal(await (await fetch(origin.url + "blog/二/")).text(), "new edition");
  site.catalog["story.md"].draft = false;
  await submit(writer);
  assert.equal((await origin.poll()).state, "verified");
  assert.equal(await (await fetch(origin.url + "blog/story/")).text(), "story");
  assert.equal(await (await fetch(origin.url + "blog/二/")).text(), "new edition");
  site.catalog["story.md"].draft = true;
  rmSync(join(site.output, "blog/二/index.html"));
  writer.prepare({ external: true, unpublish: path });
  assert.equal((await wait(writer, "error")).error, "blog_deploy_articles");
  // Even a signed command naming the right page must not remove a second one.
  await submit(legacy);
  const payload = JSON.parse(JSON.parse(objects.get("channel.json")).payload);
  objects.set("channel.json", envelope(authors[0].signingKey, "release", server.channel,
    { ...payload, unpublish: path }));
  assert.equal((await origin.poll()).error, "blog_deploy_articles");
  assert.equal(await (await fetch(origin.url + "blog/story/")).text(), "story");
  assert.equal(await (await fetch(origin.url + "blog/二/")).text(), "new edition");
});
