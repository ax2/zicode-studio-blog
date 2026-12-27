import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { directory, writeNew } from "../files.mjs";
import { fixture } from "../deploy/fixture.mjs";
import { githubFixture } from "../deploy/github-fixture.mjs";
import { publisher } from "../deploy/publisher.mjs";
import { receiver } from "../deploy/receiver.mjs";

async function setup(t, factory = fixture) {
  const root = mkdtempSync(join(tmpdir(), "blog-submit-"));
  const relay = await factory(root);
  const origin = await receiver(relay.server);
  t.after(async () => {
    await origin.close();
    await relay.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const dir = directory(join(root, "site"));
  writeNew(dir, "dist/index.html", "first");
  const list = { framework: "astro", collection: "src/content/blog", paths: [], catalog: {} };
  const worker = { call: async m => m.action === "list" ? list : { used: {}, unused: [] } };
  const [writer, other] = relay.authors.map(config => publisher({ dir, worker, ...list }, config));
  return { ...relay, origin, writer, other, dir };
}

async function review(client, rollbackId) {
  client.prepare(rollbackId ? { rollbackId } : { external: true });
  const result = await client.settled();
  assert.equal(result.phase, "review", result.error);
  return { ...result, approved: true };
}

test("lost GitHub responses on creation, fast-forward and rollback never replay a mutation", async t => {
  const { writer, other, calls, behavior, origin, deployments, dir } = await setup(t, githubFixture);
  behavior.disconnect = true;
  let first;
  for (const [index, text] of ["first", "second", "first"].entries()) {
    if (index === 1) writeFileSync(join(dir, "dist/index.html"), text);
    const approved = await review(writer, index === 2 ? first : undefined);
    first ??= approved.target;
    const offset = calls.length;
    writer.confirm(approved);
    const result = await writer.settled();
    assert.equal(result.phase, "submitted", result.error);
    const submit = calls.slice(offset);
    const updates = submit.filter(call => call.path.startsWith("/git/refs"));
    assert.deepEqual(updates.map(c => c.method), [index === 0 ? "POST" : "PATCH"]);
    assert.ok(submit.slice(submit.indexOf(updates[0]) + 1).every(c => c.method === "GET"));
    const status = await other.status();
    assert.equal(status.operation, index === 2 ? "rollback" : "publish");
    assert.equal(status.state, "pending");
    assert.equal(status.id, result.id);
    assert.equal(status.sequence, index + 1);
    assert.equal((await origin.poll()).current, approved.target);
    assert.equal((await origin.poll()).state, "unchanged");
    assert.equal(deployments.length, index + 1);
    assert.equal((await writer.status()).state, "verified");
    assert.equal(await (await fetch(origin.url)).text(), text);
  }
});

test("a different author's signed command for identical output cannot settle a lost response", async t => {
  const { writer, other, authors, origin } = await setup(t);
  const mine = await review(writer);
  const theirs = await review(other);
  assert.equal(mine.target, theirs.target);
  const store = authors[0].store;
  const write = store.write;
  store.write = async (key, ...args) => {
    if (key !== "channel.json") return write(key, ...args);
    other.confirm(theirs);
    assert.equal((await other.settled()).phase, "submitted");
    throw Error("blog_deploy_uncertain");
  };
  writer.confirm(mine);
  assert.equal((await writer.settled()).error, "blog_publish_changed");
  assert.throws(() => writer.confirm(mine), /blog_publish_changed/);
  assert.equal((await origin.poll()).current, theirs.target);
  assert.equal((await writer.status()).id, other.progress().id);
  assert.equal(writer.progress().phase, "error");
});

test("a later refresh can resolve the command without a second PUT or another approval", async t => {
  const { writer, behavior, calls, origin } = await setup(t);
  const approved = await review(writer);
  behavior.disconnect = key => {
    if (key !== "channel.json") return false;
    behavior.failRead = name => name === key;
    return true;
  };
  writer.confirm(approved);
  const job = await writer.settled();
  assert.equal(job.error, "blog_deploy_uncertain");
  assert.throws(() => writer.confirm(approved), /blog_publish_changed/);
  delete behavior.failRead;
  assert.equal((await origin.poll()).state, "verified");
  const status = await writer.status();
  assert.equal(status.state, "verified");
  assert.equal(status.id, job.id);
  assert.deepEqual(writer.progress(), { phase: "submitted", target: approved.target, id: status.id });
  assert.equal(calls.filter(c => c.method === "PUT" && c.key === "channel.json").length, 1);
});

test("an unchanged channel after a submission failure requires fresh approval", async t => {
  const { writer, calls, behavior } = await setup(t);
  const approved = await review(writer);
  behavior.failWrite = key => key === "channel.json";
  writer.confirm(approved);
  const job = await writer.settled();
  assert.equal(job.error, "blog_deploy_uncertain");
  assert.equal((await writer.status()).state, "empty");
  assert.equal(writer.progress().phase, "error");
  assert.throws(() => writer.confirm(approved), /blog_publish_changed/);
  assert.equal(calls.filter(c => c.method === "PUT" && c.key === "channel.json").length, 1);
  delete behavior.failWrite;
  const fresh = await review(writer);
  assert.notEqual(fresh.confirmationId, approved.confirmationId);
  writer.confirm(fresh);
  assert.equal((await writer.settled()).phase, "submitted");
});
