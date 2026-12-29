import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { autoFixture } from "../deploy/auto-fixture.mjs";
import { pushIdentity, stageArtifact, waitForReceipt } from "../deploy/auto-delivery.mjs";
import { githubFixture } from "../deploy/github-fixture.mjs";
import { receiver } from "../deploy/receiver.mjs";
import { workspace } from "../workspace.mjs";

test("automatic signing requires an opt-in profile and exact push identity", () => {
  const config = { automation: { repository: "studio-test/site", repositoryId: 41 },
    sourceGuard: { branch: "main", upstream: async () => {} }, protectArticles: true, store: {} };
  const event = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: "1".repeat(40), GITHUB_REPOSITORY: "studio-test/site", GITHUB_REPOSITORY_ID: "41" };
  assert.notEqual(pushIdentity(config, event), pushIdentity(config, { ...event, GITHUB_SHA: "2".repeat(40) }));
  for (const key of Object.keys(event)) assert.throws(() => pushIdentity(config, { ...event, [key]: "wrong" }), /deploy_config/);
  for (const key of Object.keys(config)) assert.throws(() => pushIdentity({ ...config, [key]: undefined }, event), /deploy_config/);
});

test("a stale artifact or existing dist cannot be used to sign the latest commit", t => {
  const root = mkdtempSync(join(tmpdir(), "auto-stage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifact = join(root, "artifact");
  mkdirSync(join(artifact, "dist"), { recursive: true });
  writeFileSync(join(artifact, "commit.txt"), "1".repeat(40));
  assert.throws(() => stageArtifact(root, artifact, "2".repeat(40)), /publish_changed/);
  mkdirSync(join(root, "dist"));
  assert.throws(() => stageArtifact(root, artifact, "1".repeat(40)), /publish_changed/);
});

async function scenario(t) {
  const root = mkdtempSync(join(tmpdir(), "auto-delivery-"));
  const home = join(root, "editor");
  let app, relay, origin;
  t.after(async () => {
    await app?.close();
    await origin?.close();
    await relay?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  app = await workspace({ home });
  const { root: site, collection } = await app.invoke({ action: "list" });
  const call = (action, input) => app.invoke({ action, site, collection, ...input });
  const edit = async (path, change) => {
    const expected = await call("read", { path });
    await call("save", { path, text: change(expected), expected });
  };
  const push = async path => {
    const owners = [path];
    const { reviewId, paths, deletions } = await call("preview", { paths: owners });
    assert.deepEqual(deletions, []);
    await call("push", { paths, owners, deletions, confirmationId: reviewId });
    return paths;
  };
  relay = await githubFixture(root);
  const server = { ...relay.server, protectArticles: true, probePaths: ["blog/winter-ferry/", "images/winter-ferry/river.svg"] };
  origin = await receiver(server);
  const visitor = path => fetch(new URL(path, origin.url));
  const runner = build => autoFixture(root, join(home, site, "replica"), relay, build);
  const job = runner();
  const receipt = submitted => waitForReceipt(relay.authors[0], job.data, submitted, AbortSignal.timeout(10000), 50);
  return { relay, server, origin, runner, job, receipt, visitor, edit, push, call };
}

test("one reviewed article reaches a polling visitor, with its image but without other local edits", async t => {
  const { job, relay, runner, origin, edit, push, visitor, receipt, call } = await scenario(t);
  const first = await job.tick();
  assert.equal(first.state, "pending");
  assert.equal((await origin.poll()).checks, 3);
  assert.equal((await receipt(first)).current, first.version);
  const page = async () => (await visitor("blog/winter-ferry/")).text();
  const baseline = await page();
  await edit("bookshop.md", text => text + "\nprivate local change");
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const url = await call("importImage", { text: "data:image/png;base64," + image.toString("base64") });
  await edit("winter-ferry.md", text => text + "\n\nUpdated article\n\n![New](" + url + ")\n");
  assert.equal((await job.tick()).state, "unchanged");
  assert.equal(await page(), baseline);
  assert.deepEqual((await push("winter-ferry.md")).sort(), ["@asset/public" + url, "winter-ferry.md"]);
  const next = await job.tick();
  assert.notEqual(next.commit, first.commit);
  assert.equal(await page(), baseline);
  const writes = () => relay.calls.filter(c => c.method !== "GET" && c.role === "publisher").length;
  const submitted = writes();
  assert.equal((await runner().tick()).id, next.id);
  assert.equal(writes(), submitted);
  assert.equal((await origin.poll()).state, "verified");
  const ack = await receipt(next);
  assert.equal(ack.state, "verified");
  assert.equal(ack.current, next.version);
  assert.equal(ack.sequence, 2);
  assert.match(await page(), /Updated article/);
  assert.deepEqual(Buffer.from(await (await visitor(url)).arrayBuffer()), image);
  assert.doesNotMatch(await (await visitor("blog/bookshop/")).text(), /private local change/);
  assert.equal((await visitor("blog/coast/")).status, 404);
  assert.equal((await origin.poll()).state, "unchanged");
  assert.equal((await runner().tick()).state, "verified");
  assert.equal(writes(), submitted);
  await assert.rejects(receipt(first), /publish_changed/);
});

test("a failed build, superseded commit or rejected probe leaves the previous release live", async t => {
  const { job, origin, server, relay, runner, edit, push, visitor, receipt } = await scenario(t);
  const first = await job.tick();
  await origin.poll();
  const before = await (await visitor("")).text();
  const offset = relay.calls.length;
  await edit("winter-ferry.md", text => text + "\n\n![broken](/images/absent.png)\n");
  await push("winter-ferry.md");
  await assert.rejects(job.tick(), /blog_asset_missing/);
  await edit("winter-ferry.md", text => text.replace("![broken](/images/absent.png)", "fixed post"));
  await push("winter-ferry.md");
  const stale = runner(async () => {
    await edit("winter-ferry.md", text => text + "\nnewer post");
    await push("winter-ferry.md");
  });
  await assert.rejects(stale.tick(), /publish_changed/);
  assert.ok(relay.calls.slice(offset).every(c => c.method === "GET"));
  assert.equal((await origin.poll()).current, first.version);
  const next = await job.tick();
  server.probePaths = ["blog/not-present/"];
  assert.equal((await origin.poll()).state, "rejected");
  assert.equal((await receipt(next)).state, "rejected");
  assert.equal((await runner().tick()).state, "rejected");
  assert.equal(await (await visitor("")).text(), before);
  assert.equal((await origin.poll()).current, first.version);
});
