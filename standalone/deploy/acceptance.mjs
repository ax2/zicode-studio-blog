// This path cannot read any local site, editor profile, or production signing key.
// Both authors and the receiver are temporary. Only synthetic pages enter GitHub.
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { directory, fail, writeNew } from "../files.mjs";
import { githubStorage } from "./github.mjs";
import { githubRepository } from "./github-api.mjs";
import { publisher } from "./publisher.mjs";
import { receiver } from "./receiver.mjs";

export function acceptanceTarget({ repository, repositoryId, channel, confirm }) {
  githubRepository(repository);
  if (!Number.isSafeInteger(repositoryId) || repositoryId < 1 ||
      typeof channel !== "string" || !/^accept-[a-z0-9][a-z0-9-]{5,49}$/.test(channel))
    fail("blog_deploy_config");
  const target = repository + "@" + repositoryId + "/" + channel;
  if (confirm !== undefined && target !== confirm) fail("blog_deploy_config");
  return { repository, repositoryId, channel, readOnly: !confirm };
}

export function participants(target, credentials) {
  const site = generateKeyPairSync("ed25519");
  const authors = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")];
  const side = (role, key) => ({
    channel: target.channel, endpoint: "https://github.com/" + target.repository + "/",
    signingKey: key.privateKey, receiver: site.publicKey, publishers: authors.map(k => k.publicKey),
    store: githubStorage({ ...target, credentials: credentials[role], role }),
  });
  return { authors: authors.map(k => side("publisher", k)), server: side("receiver", site) };
}

function ensure(value) {
  if (!value) fail("blog_deploy_acceptance");
}
function sample(root, name, title) {
  const dir = directory(join(root, name));
  const output = directory(join(dir, "dist"));
  writeNew(output, "index.html", "<h1>Studio test</h1>");
  writeNew(output, "blog/sample/index.html", title);
  writeNew(output, "assets/label.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>');
  writeNew(output, "private/excluded.html", "test excluded");
  const list = { framework: "astro", collection: "src/content/blog", paths: [], catalog: {} };
  return { dir, ...list, worker: { call: async m => m.action === "list" ? list : { used: {}, unused: [] } } };
}

async function result(writer, phase) {
  const deadline = Date.now() + 120000;
  do {
    const job = writer.progress();
    if (job.phase === phase) return job;
    if (job.phase === "error") fail(job.error);
    await delay(50);
  } while (Date.now() < deadline);
  fail("blog_deploy_timeout");
}

async function prepare(writer, rollbackId) {
  writer.prepare(rollbackId ? { rollbackId } : { external: true });
  const job = await result(writer, "review");
  ensure(job.files.length === 3 && !job.flagged?.length && !job.files.some(f => f.path.includes("excluded")));
  return job;
}

async function commit(writer, review) {
  writer.confirm({ confirmationId: review.confirmationId, approved: true });
  const submitted = await result(writer, "submitted");
  ensure(submitted.target === review.target);
}

export async function verifyRelay(options, actors, log = () => {}) {
  const target = acceptanceTarget(options);
  const { authors, server } = actors;
  const clients = [authors[0], server];
  const limit = AbortSignal.timeout(60000);
  for (const client of clients) {
    ensure(client.channel === target.channel);
    const access = await client.store.readiness(limit);
    ensure(access.repositoryId === target.repositoryId && access.contentsReadable && access.deploymentsReadable);
    if (await client.store.read("channel.json", 8192, limit)) fail("blog_deploy_channel_used");
  }
  if (target.readOnly) return { readOnly: true, private: true, bothRolesReadable: true, channel: target.channel };
  const root = mkdtempSync(join(tmpdir(), "studio-accept-"));
  const writers = [];
  let origin;
  try {
    const firstText = "Synthetic article A";
    const secondText = "Updated synthetic article B";
    const a = sample(root, "author-a", firstText);
    const b = sample(root, "author-b", secondText);
    const writer = publisher(a, authors[0]);
    const other = publisher(b, authors[1]);
    writers.push(writer, other);
    const initial = await prepare(writer);
    const stale = await prepare(other);
    await commit(writer, initial);
    await writer.close();
    log({ phase: "submitted", sequence: 1, authorClosed: true });
    ensure((await other.status()).state === "pending");
    other.confirm({ confirmationId: stale.confirmationId, approved: true });
    ensure((await result(other, "error")).error === "blog_publish_changed");
    const config = { ...server, root: directory(join(root, "receiver")), port: 0,
      probePaths: ["blog/sample/", "assets/label.svg"] };
    const outcomes = [];
    async function receive(reader, review, expected, sequence) {
      origin = await receiver(config);
      const activation = await origin.poll(AbortSignal.timeout(90000));
      if (activation.state === "rejected") fail(activation.error);
      ensure(activation.state === "verified" && activation.current === review.target && activation.checks === 3);
      const article = await fetch(origin.url + "blog/sample/", { redirect: "error", signal: AbortSignal.timeout(10000) });
      ensure(article.headers.get("x-blog-version") === review.target && await article.text() === expected);
      ensure((await fetch(origin.url + "private/excluded.html", { method: "HEAD", redirect: "error" })).status === 404);
      await origin.close();
      origin = null;
      // Hosted deployments and statuses can be visible a little after the write.
      for (let attempt = 0; attempt < 10; attempt++) {
        const ack = await reader.status();
        if (ack.state === "verified" && ack.sequence === sequence && ack.current === review.target && ack.checks === 3) {
          const summary = { sequence, state: ack.state, version: ack.current.slice(0, 12), checks: ack.checks,
            operation: ack.operation, uploadBytes: review.uploadBytes, probe: ack.probe };
          log(summary);
          outcomes.push(summary);
          return;
        }
        await delay(1500);
      }
      fail("blog_deploy_timeout");
    }
    await receive(other, initial, firstText, 1);
    const update = await prepare(other);
    ensure(update.current === initial.target && update.uploadBytes === Buffer.byteLength(secondText));
    await commit(other, update);
    await other.close();
    const resumed = publisher(a, authors[0]);
    writers.push(resumed);
    await receive(resumed, update, secondText, 2);
    const back = await prepare(resumed, initial.target);
    ensure(back.current === update.target && back.target === initial.target && back.uploadBytes === 0);
    await commit(resumed, back);
    await receive(resumed, back, firstText, 3);
    return { readOnly: false, channel: target.channel, staleReviewRejected: true, outcomes };
  } finally {
    await Promise.allSettled([...writers.map(writer => writer.close()), origin?.close()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
