// Linux package check. No user profiles, production remotes, system configuration or public ports.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { fixture } from "./deploy/fixture.mjs";
import { publisher } from "./deploy/publisher.mjs";
import { exchange } from "./deploy/storage.mjs";
import { directory, writeNew } from "./files.mjs";
import { listen } from "./http.mjs";
import { localCertificate } from "./origin.mjs";

async function until(work) {
  for (let i = 0; i < 200; i++) {
    const result = await work();
    if (result) return result;
    await delay(50);
  }
  assert.fail("Timed out waiting for a local service");
}

async function launch(file, args, cwd) {
  const child = spawn(file, args, { cwd, stdio: ["ignore", "ignore", "inherit"], env: { PATH: process.env.PATH } });
  await once(child, "spawn");
  return async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, "exit");
    child.kill("SIGTERM");
    await exit;
  };
}

test("portable Linux agent switches and restores behind a real HTTPS staging route", { timeout: 90000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "studio-nginx-"));
  const cleanup = [];
  const write = (name, data) => {
    const file = join(root, name);
    writeFileSync(file, data, { flag: "wx", mode: 0o600 });
    return file;
  };
  try {
    const installed = join(root, "receiver");
    cpSync(".cache/blog-receiver", installed, { recursive: true });
    const agent = join(installed, "standalone/deploy/agent.mjs");
    const tls = localCertificate(root);
    const relay = await fixture(root, tls);
    cleanup.push(relay.close);
    const { server, authors } = relay;
    const ports = await Promise.all([listen(createServer()), listen(createServer())]);
    const [port, webPort] = ports.map(p => Number(new URL(p.url).port));
    await Promise.all(ports.map(p => p.close()));
    const origin = "https://127.0.0.1:" + webPort + "/";
    const publicUrl = origin + "studio-blog-check/";
    const snippet = readFileSync(join(installed, "examples/staging.nginx.conf"), "utf8")
      .replaceAll("127.0.0.1:8217", "127.0.0.1:" + port);
    const ca = write("site.crt", tls.cert);
    const key = write("site.pem", tls.key);
    const nginx = write("nginx.conf", [
      "daemon off; worker_processes 1; pid nginx.pid; error_log stderr warn;",
      "events {} http { access_log off; client_body_temp_path body; proxy_temp_path proxy;",
      "fastcgi_temp_path fcgi; uwsgi_temp_path uwsgi; scgi_temp_path scgi;",
      "server { listen 127.0.0.1:" + webPort + " ssl;",
      "ssl_certificate " + ca + "; ssl_certificate_key " + key + ";",
      "location = / { return 200 'untouched'; } location / { return 404; }",
      snippet, "} }",
    ].join("\n"));
    cleanup.push(await launch("nginx", ["-p", root + "/", "-e", "stderr", "-c", nginx], root));
    const get = url => exchange(url, { ca: tls.cert, max: 8192, signal: AbortSignal.timeout(3000) });
    const home = await until(() => get(origin).catch(() => null));
    assert.equal(home.bytes.toString(), "untouched");
    const pem = { type: "spki", format: "pem" };
    const config = write("receiver.json", JSON.stringify({
      channel: server.channel, role: "receiver", provider: "s3", port, publicUrl, probeCA: ca,
      probePaths: ["blog/sample/", "assets/logo.svg"], root: directory(server.root),
      endpoint: server.endpoint, region: server.region, ca,
      credentials: write("storage.json", JSON.stringify({ accessKeyId: "receiver", secretAccessKey: randomUUID() })),
      signingKey: write("identity.pem", server.signingKey.export({ type: "pkcs8", format: "pem" })),
      publishers: server.publishers.map((pub, id) => write("author-" + id + ".pub", pub.export(pem))),
      receiver: write("receiver.pub", server.receiver.export(pem)),
    }));
    const run = async args => {
      const { stdout } = await promisify(execFile)(process.execPath, [agent, ...args, config],
        { cwd: root, env: {}, timeout: 15000 });
      return JSON.parse(stdout.trim().split("\n").at(-1));
    };
    const dir = directory(join(root, "sample"));
    const output = directory(join(dir, "dist"));
    const list = { framework: "astro", collection: "src/content/blog", catalog: {}, paths: [] };
    const worker = { call: async ({ action }) => action === "list" ? list : { used: {}, unused: [] } };
    writeNew(output, "blog/sample/index.html", "story");
    writeNew(output, "assets/logo.svg", "<svg/>");
    writeNew(output, "private/hidden.html", "no");
    async function submit(index, rollbackId) {
      const client = publisher({ ...list, dir, worker }, authors[index]);
      try {
        const wait = phase => until(() => {
          const job = client.progress();
          if (job.phase === "error") assert.fail(job.error);
          return job.phase === phase && job;
        });
        client.prepare(rollbackId ? { rollbackId } : { external: true });
        const review = await wait("review");
        client.confirm({ confirmationId: review.confirmationId, approved: true });
        return (await wait("submitted")).target;
      } finally { await client.close(); }
    }
    assert.equal((await run(["--check", "receiver"])).state, "empty");
    writeNew(output, "index.html", "one");
    const first = await submit(0);
    assert.equal((await run(["--check", "receiver"])).state, "pending");
    const activated = await run(["--once"]);
    assert.equal(activated.current, first);
    assert.equal(activated.checks, 3);
    assert.equal(activated.probe, "https");
    writeFileSync(join(output, "index.html"), "two");
    const second = await submit(1);
    assert.notEqual(second, first);
    assert.equal((await run(["--once"])).current, second);
    await submit(0, first);
    cleanup.push(await launch(process.execPath, [agent, config], root));
    // Probe the proxy only after the restarted upstream is listening.
    await until(() => fetch("http://127.0.0.1:" + port + "/", { method: "HEAD" })
      .then(reply => reply.ok).catch(() => false));
    const page = await until(async () => {
      const reply = await get(publicUrl);
      return reply.status === 200 && reply.headers["x-blog-version"] === first && reply;
    });
    assert.equal(page.bytes.toString(), "one");
    assert.match(page.headers["x-robots-tag"], /noindex/);
    assert.equal((await get(publicUrl + "blog/sample/")).bytes.toString(), "story");
    assert.equal((await get(publicUrl + "private/hidden.html")).status, 404);
    assert.equal((await get(origin)).bytes.toString(), "untouched");
    const reader = publisher({ ...list, dir, worker }, authors[1]);
    const ack = await until(async () => {
      const status = await reader.status();
      return status.state === "verified" && status;
    });
    assert.equal(ack.current, first);
    assert.equal(ack.previous, second);
    assert.equal(ack.checks, 3);
    assert.equal(ack.sequence, 3);
    await reader.close();
  } finally {
    try { for (const close of cleanup.reverse()) await close(); }
    finally { rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
  }
});
