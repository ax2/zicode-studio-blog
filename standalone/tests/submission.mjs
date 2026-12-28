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

function expireOnCommit(t, behavior, expireRead = false) {
  const upload = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", ms => {
    if (ms === 30 * 60 * 1000) return upload.signal;
    if (expireRead && ms === 30000) return AbortSignal.abort(new DOMException("read deadline", "TimeoutError"));
    return timeout(ms);
  });
  behavior.disconnect = key => {
    if (key !== "channel.json") return false;
    upload.abort(new DOMException("upload deadline", "TimeoutError"));
    return true;
  };
  return upload.signal;
}

test("the submission deadline cannot consume the independent readback budget", async t => {
  const { writer, calls, behavior, origin } = await setup(t);
  const approved = await review(writer);
  const upload = expireOnCommit(t, behavior);
  writer.confirm(approved);
  const job = await writer.settled();
  t.mock.restoreAll();
  assert.equal(upload.aborted, true);
  assert.equal(job.phase, "submitted", job.error);
  assert.deepEqual(calls.filter(c => c.key === "channel.json").map(c => c.method), ["GET", "GET", "PUT", "GET"]);
  assert.equal((await writer.status()).state, "pending");
  assert.equal((await origin.poll()).state, "verified");
});

test("a timed-out upload and verification keep the command ID for a read-only refresh", async t => {
  const { writer, calls, behavior } = await setup(t);
  const approved = await review(writer);
  expireOnCommit(t, behavior, true);
  writer.confirm(approved);
  const job = await writer.settled();
  assert.equal(job.error, "blog_deploy_uncertain");
  assert.match(job.id, /^[a-f0-9]{64}$/);
  t.mock.restoreAll();
  assert.throws(() => writer.confirm(approved), /blog_publish_changed/);
  assert.equal((await writer.status()).id, job.id);
  assert.equal(writer.progress().phase, "submitted");
  assert.equal(calls.filter(c => c.method === "PUT" && c.key === "channel.json").length, 1);
});

test("an incomplete success response for the branch is resolved only by reading the signed command", async t => {
  const { writer, calls, behavior } = await setup(t, githubFixture);
  behavior.incomplete = true;
  writer.confirm(await review(writer));
  const job = await writer.settled();
  assert.equal(job.phase, "submitted", job.error);
  const final = calls.findIndex(c => c.path === "/git/refs");
  assert.ok(final > 0 && final < calls.length - 1);
  assert.ok(calls.slice(final + 1).every(c => c.method === "GET"));
  assert.equal((await writer.status()).id, job.id);
});

test("a nonstandard success from object storage also needs a signed readback", async t => {
  const { writer, behavior, calls } = await setup(t);
  behavior.channelResponse = 204;
  writer.confirm(await review(writer));
  const job = await writer.settled();
  assert.equal(job.phase, "submitted", job.error);
  assert.deepEqual(calls.filter(c => c.key === "channel.json").map(c => c.method), ["GET", "GET", "PUT", "GET"]);
  assert.equal((await writer.status()).id, job.id);
});

test("untrusted readback cannot confirm a command or discard the ID needed to check later", async t => {
  const { writer, behavior, objects, calls } = await setup(t);
  let original;
  behavior.disconnect = key => {
    if (key !== "channel.json") return false;
    original = objects.get(key);
    objects.set(key, Buffer.from("{}"));
    return true;
  };
  writer.confirm(await review(writer));
  const job = await writer.settled();
  assert.equal(job.error, "blog_deploy_uncertain");
  await assert.rejects(writer.status(), /blog_deploy_invalid/);
  assert.equal(writer.progress().phase, "error");
  objects.set("channel.json", original);
  assert.equal((await writer.status()).id, job.id);
  assert.equal(writer.progress().phase, "submitted");
  assert.equal(calls.filter(c => c.method === "PUT" && c.key === "channel.json").length, 1);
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
  const conflict = await writer.settled();
  assert.equal(conflict.error, "blog_publish_changed");
  assert.match(conflict.id, /^[a-f0-9]{64}$/);
  assert.notEqual(conflict.id, other.progress().id);
  assert.throws(() => writer.confirm(mine), /blog_publish_changed/);
  assert.equal((await origin.poll()).current, theirs.target);
  assert.equal((await writer.status()).id, other.progress().id);
  assert.equal(writer.progress().phase, "error");
});

test("an early receipt cannot be downgraded while the final response is recovering", async t => {
  const { writer, authors, origin } = await setup(t);
  const store = authors[0].store;
  const write = store.write;
  let receipt;
  store.write = async (key, ...args) => {
    const result = await write(key, ...args);
    if (key !== "channel.json") return result;
    await origin.poll();
    receipt = await writer.status();
    throw Error("blog_deploy_uncertain");
  };
  writer.confirm(await review(writer));
  const result = await writer.settled();
  assert.equal(result.phase, "submitted", result.error);
  assert.equal(receipt.state, "verified");
  assert.equal(receipt.id, result.id);
  assert.equal((await writer.status()).state, "verified");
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
