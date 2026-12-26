// Optional scale check for the GitHub transport, kept out of the normal CI path.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { githubFixture } from "./deploy/github-fixture.mjs";
import { publisher } from "./deploy/publisher.mjs";
import { receiver } from "./deploy/receiver.mjs";
import { directory } from "./files.mjs";

const root = mkdtempSync(join(tmpdir(), "studio-delivery-scale-"));
const count = 5200;
const size = 65536;
let repo, server;
try {
  const dir = directory(join(root, "source"));
  const dist = directory(join(dir, "dist"));
  const list = { framework: "astro", collection: "src/content/blog", paths: [], catalog: {} };
  const worker = { call: async message => message.action === "list" ? list : { used: {}, unused: [] } };
  for (let i = 0; i < count; i++) {
    const bytes = Buffer.alloc(size, i % 251);
    bytes.writeUInt32BE(i);
    writeFileSync(join(dist, i + ".png"), bytes);
  }
  repo = await githubFixture(root);
  server = await receiver(repo.server);
  let previous;
  for (const [i, author] of repo.authors.entries()) {
    const start = Date.now();
    const text = "<h1>Release " + (i + 1) + "</h1>";
    writeFileSync(join(dist, "index.html"), text);
    repo.calls.length = 0;
    const writer = publisher({ ...list, worker, dir }, author);
    async function wait(phase) {
      for (;;) {
        const job = writer.progress();
        if (job.phase === "error") assert.fail(job.error);
        if (job.phase === phase) return job;
        await delay(100);
      }
    }
    let prepared;
    try {
      writer.prepare({ external: true });
      const review = await wait("review");
      prepared = Date.now();
      assert.equal(review.files.length, count + 1);
      assert.equal(review.totalBytes, count * size + text.length);
      assert.equal(review.uploadBytes, previous ? text.length : review.totalBytes);
      writer.confirm({ confirmationId: review.confirmationId, approved: true });
      await wait("submitted");
    } finally { await writer.close(); }
    const sent = Date.now();
    const result = await server.poll();
    assert.equal(result.state, "verified");
    assert.equal(result.files, count + 1);
    assert.equal(result.previous, previous ?? null);
    assert.equal(await (await fetch(server.url)).text(), text);
    const last = await fetch(server.url + (count - 1) + ".png");
    assert.equal(Buffer.from(await last.arrayBuffer()).readUInt32BE(), count - 1);
    const writes = repo.calls.filter(call => call.role === "publisher" && call.method !== "GET");
    const blobWrites = writes.filter(call => call.path === "/git/blobs");
    assert.equal(blobWrites.length, previous ? 3 : Math.ceil((size * count + text.length) / (12 * 1024 * 1024)) + 2);
    console.log({ round: i + 1, files: result.files, siteBytes: count * size + text.length,
      changedBytes: i ? text.length : count * size + text.length, blobWrites: blobWrites.length,
      mutations: writes.length, reviewMs: prepared - start, submitMs: sent - prepared,
      receiveMs: Date.now() - sent, elapsedMs: Date.now() - start });
    previous = result.current;
  }
} finally {
  await server?.close();
  await repo?.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
