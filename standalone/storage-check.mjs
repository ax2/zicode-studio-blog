// Opt-in test with a local RustFS executable. Never reads a developer's S3
// credentials or a real site's files. Only synthetic content crosses loopback.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as httpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { AwsV4Signer } from "aws4fetch";
import { configuration } from "./deploy/config.mjs";
import { publisher } from "./deploy/publisher.mjs";
import { exchange, storage } from "./deploy/storage.mjs";
import { digest, directory, writeNew } from "./files.mjs";
import { listen } from "./http.mjs";
import { localCertificate } from "./origin.mjs";

async function freePort() {
  const server = await listen(createServer());
  const number = Number(new URL(server.url).port);
  await server.close();
  return number;
}

// Preserve the signed Host on the S3 route. Use the origin's loopback Host on the web route.
async function proxy(tls, port, signed = false) {
  return listen(httpsServer(tls, (inbound, res) => {
    const headers = { ...inbound.headers };
    if (!signed) headers.host = "127.0.0.1:" + port;
    const upstream = request({ host: "127.0.0.1", port, method: inbound.method, path: inbound.url, headers }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    inbound.pipe(upstream);
  }), 0, "https");
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, "exit");
  child.kill();
  await done;
}

function write(root, name, body) {
  const path = join(root, name);
  writeFileSync(path, typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body), { mode: 0o600 });
  return path;
}

function identity(root, name) {
  const pair = generateKeyPairSync("ed25519");
  return {
    signingKey: write(root, name + ".pem", pair.privateKey.export({ format: "pem", type: "pkcs8" })),
    publicKey: write(root, name + ".pub", pair.publicKey.export({ format: "pem", type: "spki" })),
  };
}

async function commit(client, options = { external: true }) {
  async function wait(phase) {
    for (let i = 0; i < 300; i++) {
      const result = client.progress();
      if (result.phase === "error") assert.fail(result.error);
      if (result.phase === phase) return result;
      await delay(100);
    }
    assert.fail("Publisher timeout");
  }
  try {
    client.prepare(options);
    const review = await wait("review");
    client.confirm({ approved: true, confirmationId: review.confirmationId });
    await wait("submitted");
    return review;
  } finally { await client.close(); }
}

test("RustFS SigV4, concurrent writes and an independent receiver package", async () => {
  if (process.argv.length !== 3) assert.fail("Pass the path to a local RustFS executable.");
  const executable = realpathSync(process.argv[2]);
  const root = mkdtempSync(join(tmpdir(), "studio-s3-"));
  const env = { SYSTEMROOT: process.env.SystemRoot, WINDIR: process.env.windir,
    TEMP: root, TMP: root, USERPROFILE: root, HOME: root };
  const options = { windowsHide: true, cwd: root, env, stdio: "ignore" };
  const cleanup = [];
  try {
    const tls = localCertificate(root);
    const port = await freePort();
    const address = "127.0.0.1:" + port;
    const credentials = { accessKeyId: randomBytes(10).toString("hex"), secretAccessKey: randomBytes(20).toString("hex") };
    const backend = spawn(executable, ["server", "--address", address, directory(join(root, "objects"))], {
      ...options, env: { ...env, RUSTFS_CONSOLE_ENABLE: "false", RUSTFS_CONSOLE_ADDRESS: "127.0.0.1:" + await freePort(),
        RUSTFS_ACCESS_KEY: credentials.accessKeyId, RUSTFS_SECRET_KEY: credentials.secretAccessKey,
        RUSTFS_OBS_LOG_DIRECTORY: directory(join(root, "logs")), RUSTFS_UPDATE_CHECK: "off" },
    });
    cleanup.push(() => stop(backend));
    for (let i = 0; ; i++) {
      if (i === 150 || backend.exitCode !== null) assert.fail("Local storage did not start");
      try {
        const up = await fetch("http://" + address + "/health", { redirect: "error", signal: AbortSignal.timeout(500) });
        await up.arrayBuffer();
        break;
      } catch { await delay(200); }
    }
    const relay = await proxy(tls, port, true);
    cleanup.push(relay.close);
    const bucket = new URL("studio-lab", relay.url);
    const endpoint = bucket.href + "/";
    const region = "us-east-1";
    const signer = new AwsV4Signer({ ...credentials, region, service: "s3", url: bucket, method: "PUT",
      headers: { "x-amz-content-sha256": digest("") } });
    const { headers } = await signer.sign();
    const response = await exchange(bucket, { method: "PUT", headers: Object.fromEntries(headers),
      ca: tls.cert, max: 65536, body: Buffer.alloc(0) });
    assert.equal(response.status, 200);

    const probe = { channel: "probe", role: "publisher", endpoint, region, ca: tls.cert, credentials };
    const denied = storage({ ...probe, credentials: { ...credentials, secretAccessKey: randomBytes(20).toString("hex") } });
    await assert.rejects(denied.read("channel.json", 8192), /blog_deploy_denied/);
    const store = storage(probe);
    await store.checkConditions();
    for (const match of [undefined, "update"]) {
      const etag = match && (await store.read("channel.json", 128)).etag;
      const results = await Promise.all(["a", "b"].map(value =>
        store.write("channel.json", Buffer.from(value + (match ?? "")), undefined, etag)));
      assert.equal(results.filter(Boolean).length, 1);
      if (etag) assert.equal(await store.write("channel.json", Buffer.from("late"), undefined, etag), null);
    }

    const originPort = await freePort();
    const web = await proxy(tls, originPort);
    cleanup.push(web.close);
    const writers = [identity(root, "one"), identity(root, "two")];
    const server = identity(root, "origin");
    const ca = write(root, "ca.crt", tls.cert);
    const profile = { provider: "s3", channel: "laboratory", endpoint, region, ca, credentials: write(root, "storage.json", credentials),
      receiver: server.publicKey, publishers: writers.map(item => item.publicKey) };
    const sourceDir = directory(join(root, "source"));
    const output = join(sourceDir, "dist");
    writeNew(output, "index.html", "<h1>v1</h1>");
    writeNew(output, "blog/二/index.html", "中文");
    writeNew(output, "private/data.txt", "private");
    writeNew(output, "images.jpg", Buffer.alloc(1 << 20, 7));
    const list = { framework: "astro", collection: "src/content/blog", paths: [], catalog: {} };
    const site = { dir: sourceDir, ...list, worker: { call: async m => m.action === "list" ? list : { unused: [], used: {} } } };
    const authors = writers.map(({ signingKey }, i) =>
      configuration(write(root, i + ".json", { ...profile, signingKey, sourceDir, role: "publisher" }), "publisher"));
    const receiverFile = write(root, "agent.json", { ...profile, signingKey: server.signingKey,
      root: directory(join(root, "live")), role: "receiver", publicUrl: web.url, probeCA: ca,
      probePaths: ["blog/二/", "images.jpg"], port: originPort });
    const local = "http://127.0.0.1:" + originPort + "/";
    const installed = join(root, "receiver");
    cpSync(resolve(".cache/blog-receiver"), installed, { recursive: true });
    const agent = join(installed, "standalone/deploy/agent.mjs");
    async function check(role, file, state) {
      const { stdout } = await promisify(execFile)(process.execPath, [agent, "--check", role, file],
        { windowsHide: true, cwd: root, env, timeout: 15000 });
      const result = JSON.parse(stdout);
      assert.equal(result.readOnly, true);
      assert.equal(result.state, state);
    }
    await check("publisher", join(root, "0.json"), "empty");

    async function activate(target) {
      const child = spawn(process.execPath, [agent, receiverFile], options);
      try {
        const reader = publisher(site, authors[1]);
        for (let i = 0; i < 200 && child.exitCode === null; i++) {
          // A previous --once may have already written the signed receipt.
          // Wait for this process to load the verified state before checking it.
          const live = await fetch(local, { method: "HEAD", signal: AbortSignal.timeout(1000) }).catch(() => null);
          if (live?.headers.get("x-blog-version") !== target) { await delay(100); continue; }
          const status = await reader.status();
          if (status.state === "rejected") assert.fail(status.error);
          if (status.state === "verified") {
            assert.equal(status.current, target);
            assert.equal(status.probe, "https");
            assert.equal(status.checks, 3);
            assert.equal(status.files, 3);
            assert.equal((await fetch(local + "private/data.txt")).status, 404);
            assert.equal((await fetch(local)).headers.get("x-blog-version"), target);
            assert.equal(await (await fetch(local + "blog/二/")).text(), "中文");
            return await (await fetch(local)).text();
          }
          await delay(100);
        }
        assert.fail("Missing receipt");
      } finally { await stop(child); }
    }
    const first = await commit(publisher(site, authors[0]));
    await check("receiver", receiverFile, "pending");
    assert.equal((await publisher(site, authors[1]).status()).state, "pending");
    assert.equal(await activate(first.target), "<h1>v1</h1>");
    await check("publisher", join(root, "1.json"), "verified");
    writeFileSync(join(output, "index.html"), "version 2");
    const second = await commit(publisher(site, authors[1]));
    assert.equal(second.uploadBytes, 9);
    const { stdout } = await promisify(execFile)(process.execPath, [agent, "--once", receiverFile],
      { windowsHide: true, cwd: root, env, timeout: 15000 });
    const oneShot = JSON.parse(stdout.trim().split("\n").at(-1));
    assert.equal(oneShot.state, "verified");
    assert.equal(oneShot.checks, 3);
    assert.equal(oneShot.current, second.target);
    assert.equal(await activate(second.target), "version 2");
    const back = await commit(publisher(site, authors[0]), { rollbackId: first.target });
    assert.equal(back.uploadBytes, 0);
    assert.equal(await activate(back.target), "<h1>v1</h1>");
  } finally {
    try { for (const release of cleanup.reverse()) await release(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
});
