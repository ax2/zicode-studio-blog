import { strict as assert } from "node:assert";
import { brotliCompressSync } from "node:zlib";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { digest, directory, jsonFile, writeNew } from "../files.mjs";
import { listen } from "../http.mjs";
import { localCertificate } from "../origin.mjs";
import { initialReceiver } from "../deploy/initial.mjs";
import { configuration } from "../deploy/config.mjs";
import { envelope, verifiedReceipt, validity } from "../deploy/protocol.mjs";
import { receiver } from "../deploy/receiver.mjs";

const temp = mkdtempSync(join(tmpdir(), "studio-initial-"));
let tls;
before(() => { tls = localCertificate(temp); });
after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));

async function fixture(t, mutate = {}) {
  const dir = mkdtempSync(join(temp, "case-"));
  const root = directory(join(dir, "live"));
  const author = generateKeyPairSync("ed25519"), origin = generateKeyPairSync("ed25519");
  function save(name, value) {
    const path = join(dir, name);
    writeFileSync(path, value, { mode: 0o600, flag: "wx" });
    return path;
  }
  const channel = "new-blog", block = "3".repeat(40);
  const data = Buffer.from("First site");
  const files = [{ path: "index.html", bytes: data.length, sha256: digest(data) }];
  const manifest = { format: 1, source: "external", channel, files };
  const version = digest(JSON.stringify(manifest));
  const issued = Date.now();
  const release = envelope(author.privateKey, "release", channel, {
    sequence: 1, parent: null, before: null, operation: "publish", version, issued, expires: issued + validity,
  });
  const id = digest(release), stage = directory(root + ".install-" + id);
  writeNew(stage, "channel.json", mutate.instruction || release);
  writeNew(stage, "version-" + version + ".json", JSON.stringify({
    format: mutate.compressed ? 2 : 1, manifest,
    parts: [[[block, mutate.offset || 0, data.length, ...(mutate.compressed ? [data.length] : [])]]],
  }));
  writeNew(stage, "block-" + block, mutate.bytes || (mutate.compressed ? brotliCompressSync(data) : data));
  let server;
  const web = await listen(createServer(tls, async (_, res) => {
    const reply = await fetch(server.url);
    res.setHeader("x-blog-version", reply.headers.get("x-blog-version"));
    res.end(mutate.page || Buffer.from(await reply.arrayBuffer()));
  }), 0, "https");
  t.after(() => web.close());
  const spki = pair => pair.publicKey.export({ format: "pem", type: "spki" });
  const config = { role: "receiver", root, repository: "sample/delivery", repositoryId: 1234, channel,
    port: 8218, publicUrl: web.url, probeCA: save("trust.pem", tls.cert), protectArticles: true,
    credentials: join(dir, "never-provided.json"), receiver: save("receiver.pub", spki(origin)),
    publishers: [save("author.pub", spki(author))],
    signingKey: save("receiver.pem", origin.privateKey.export({ format: "pem", type: "pkcs8" })) };
  const path = save("config.json", JSON.stringify(config));
  const start = async (job = id, predecessor) => {
    const install = initialReceiver(path, job, predecessor);
    install.config.port = 0;
    server = await receiver(install.config);
    const active = server;
    t.after(() => active.close());
    return { ...install, server, poll: () => install.poll(active, AbortSignal.timeout(10000)) };
  };
  function candidate(parent = id) {
    const next = Buffer.from("Validated second site");
    const manifest = { format: 1, source: "external", channel,
      files: [{ path: "index.html", bytes: next.length, sha256: digest(next) }] };
    const target = digest(JSON.stringify(manifest));
    const body = envelope(author.privateKey, "release", channel, {
      sequence: 2, parent, before: version, operation: "publish", version: target, issued, expires: issued + validity,
    });
    const job = digest(body), stage = directory(root + ".install-" + job);
    writeNew(stage, "channel.json", body);
    writeNew(stage, "version-" + target + ".json", JSON.stringify({
      format: 1, manifest, parts: [[[block, 0, next.length]]],
    }));
    writeNew(stage, "block-" + block, next);
    return job;
  }
  return { root, stage, path, id, version, start, candidate };
}

test("an installation correction needs both the operator pin and the signed predecessor", async t => {
  const { root, id, version, start, candidate } = await fixture(t);
  const next = candidate();
  await assert.rejects((await start(next, id)).poll(), /blog_deploy_invalid/);
  assert.equal((await (await start()).poll()).state, "verified");
  assert.equal((await (await start(next)).poll()).state, "awaiting_enrollment");
  assert.equal((await (await start(next, "0".repeat(64))).poll()).state, "awaiting_enrollment");
  await assert.rejects((await start(candidate("0".repeat(64)), id)).poll(), /blog_deploy_invalid/);
  assert.equal(jsonFile(root, "state.json").current, version);
  const active = await start(next, id);
  const ack = await active.poll();
  assert.equal(ack.state, "verified");
  assert.equal(ack.previous, version);
  assert.equal(ack.sequence, 2);
  assert.equal(await (await fetch(active.server.url)).text(), "Validated second site");
  assert.equal((await (await start(next, id)).poll()).state, "awaiting_enrollment");
  assert.equal(jsonFile(root, "state.json").sequence, 2);
});

test("one-time import verifies signed GitHub files and HTTPS, restarts without an archive or a token", async t => {
  const { root, stage, path, id, version, start } = await fixture(t);
  assert.throws(() => configuration(path, "receiver"), /blog_deploy_config/);
  assert.throws(() => initialReceiver(path, "../invalid"), /blog_deploy_invalid/);
  const install = await start();
  const result = await install.poll();
  assert.equal(result.current, version);
  assert.equal(result.probe, "https");
  const state = jsonFile(root, "state.json");
  const ack = verifiedReceipt(install.config, Buffer.from(state.receipt));
  assert.equal(ack.id, id);
  assert.equal(ack.state, "verified");
  assert.equal((await install.poll()).state, "awaiting_enrollment");
  renameSync(stage, stage + ".retired");
  const restored = await start();
  assert.equal(await (await fetch(restored.server.url)).text(), "First site");
  assert.equal((await restored.poll()).state, "awaiting_enrollment");
  assert.equal(jsonFile(root, "state.json").sequence, 1);
  writeFileSync(install.config.credentialPath, "{}");
  await assert.rejects(restored.poll(), /blog_deploy_config/);
  assert.equal((await fetch(restored.server.url)).status, 200);
});

test("initial installation rejects changed commands before reading any candidate", async t => {
  const { start } = await fixture(t, { instruction: "{}" });
  const initial = await start();
  await assert.rejects(initial.poll(), /blog_deploy_invalid/);
  assert.equal((await fetch(initial.server.url)).status, 503);
});

for (const [what, mutate] of [
  ["block", { bytes: "Other site" }], ["range", { offset: 1 }], ["public path", { page: "stale" }],
  ["compressed range", { compressed: true, offset: 1 }],
  ["compressed digest", { compressed: true, bytes: brotliCompressSync(Buffer.from("Other site")) }],
]) {
  test("failed initial " + what + " validation leaves the original web root in control", async t => {
    const { root, start } = await fixture(t, mutate);
    const initial = await start();
    const result = await initial.poll();
    assert.equal(result.state, "rejected");
    assert.equal(result.current, null);
    assert.equal(jsonFile(root, "state.json").current, null);
    assert.equal((await fetch(initial.server.url)).status, 503);
  });
}

test("receiver polling defaults to one minute and only accepts bounded whole seconds", async t => {
  const { path } = await fixture(t);
  const settings = jsonFile(dirname(path), "config.json");
  const read = () => configuration(path, "receiver", undefined, true).pollSeconds;
  assert.equal(read(), 60);
  for (const pollSeconds of [10, 30, 60, 9, 61, 10.5, "15", null]) {
    writeFileSync(path, JSON.stringify({ ...settings, pollSeconds }));
    if ([10, 30, 60].includes(pollSeconds)) assert.equal(read(), pollSeconds);
    else assert.throws(read, /blog_deploy_config/);
  }
});

test("receiver profile enables standby only for an explicit boolean", async t => {
  const { path } = await fixture(t);
  const profile = jsonFile(dirname(path), "config.json");
  const read = () => configuration(path, "receiver", undefined, true).reuseStaging;
  assert.equal(read(), false);
  writeFileSync(path, JSON.stringify({ ...profile, reuseStaging: true }));
  assert.equal(read(), true);
  writeFileSync(path, JSON.stringify({ ...profile, reuseStaging: "false" }));
  assert.throws(read, /blog_deploy_config/);
});

test("a pinned import reads compressed blocks and rejects excess expansion and trailing bytes", async t => {
  const good = await fixture(t, { compressed: true });
  const install = await good.start();
  assert.equal((await install.poll()).state, "verified");
  assert.equal(await (await fetch(install.server.url)).text(), "First site");
  const encoded = brotliCompressSync(Buffer.from("First site"));
  for (const bytes of [encoded.subarray(0, -1), Buffer.concat([encoded, Buffer.from("extra")]),
    brotliCompressSync(Buffer.from("First site!")), brotliCompressSync(Buffer.from("short"))]) {
    const bad = await fixture(t, { compressed: true, bytes });
    const result = await (await bad.start()).poll();
    assert.equal(result.state, "rejected");
    assert.equal(jsonFile(bad.root, "state.json").current, null);
  }
});
