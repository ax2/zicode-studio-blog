// The integration test and local demo expose a small subset of the GitHub API
// over loopback TLS. Git itself stores the data and enforces the branch update.
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer } from "node:https";
import { join } from "node:path";
import { directory, MiB } from "../files.mjs";
import { listen, localHost } from "../http.mjs";
import { localCertificate } from "../origin.mjs";
import { githubStorage } from "./github.mjs";

export async function githubFixture(root, tls = localCertificate(root), channel = "demo", compressBlocks = false) {
  const gitRoot = directory(join(root, "relay.git"));
  const env = {
    PATH: process.env.PATH, SYSTEMROOT: process.env.SystemRoot, HOME: root, TMP: root, TEMP: root,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "empty.gitconfig"), GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Studio Test", GIT_AUTHOR_EMAIL: "demo@example.invalid",
    GIT_COMMITTER_NAME: "Studio Test", GIT_COMMITTER_EMAIL: "demo@example.invalid",
  };
  const git = (args, input, optional) => {
    const result = spawnSync("git", ["-c", "core.hooksPath=" + join(root, "no-hooks"), ...args],
      { env, input, cwd: gitRoot, maxBuffer: 26 * MiB, windowsHide: true });
    if (result.status === 0) return result.stdout;
    if (optional) return null;
    throw Error("Test Git operation failed: " + args[0]);
  };
  const sha = (args, input) => git(args, input).toString().trim();
  git(["init", "--bare", "--initial-branch=main", "--object-format=sha1"]);
  const repository = "studio-test/relay";
  const prefix = "/repos/" + repository;
  const ref = "refs/heads/studio-blog-" + channel;
  const head = () => git(["rev-parse", "--verify", ref], undefined, true)?.toString().trim();
  const reference = id => ({ ref, object: { type: "commit", sha: id } });
  const metadata = { id: 42, full_name: repository, private: true, visibility: "private", default_branch: "main",
    fork: false, archived: false, disabled: false };
  const deployments = [], calls = [], behavior = {};
  const identities = new Map();
  const api = await listen(createServer(tls, async (req, res) => {
    const finish = (status, data = {}) => res.writeHead(status).end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
    try {
      const role = identities.get(req.headers.authorization);
      const url = new URL(req.url, "https://127.0.0.1");
      if (!role || !localHost(req)) return finish(403);
      if (behavior.sourceHead && role === "source" && req.method === "GET") {
        if (url.pathname === "/repos/studio-test/site") return finish(200, { id: 41, full_name: "studio-test/site" });
        if (url.pathname === "/repos/studio-test/site/git/ref/heads/main") {
          return finish(200, { ref: "refs/heads/main", object: { type: "commit", sha: await behavior.sourceHead() } });
        }
      }
      if (!url.pathname.startsWith(prefix)) return finish(403);
      const path = url.pathname.slice(prefix.length);
      const method = req.method;
      const write = method !== "GET";
      const chunks = [];
      for await (const part of req) chunks.push(part);
      const data = write && JSON.parse(Buffer.concat(chunks));
      calls.push({ role, path, method });
      if (behavior.redirect) return res.writeHead(302, { location: "https://unreachable.invalid/" }).end();
      if (behavior.limited) return finish(429);
      if (write && (role === "source" || (role === "receiver") !== path.startsWith("/deployments"))) return finish(403);
      if (path === "" && !write) return finish(200, metadata);
      if (path === "/git/ref/heads/main" && !write) {
        if (behavior.missingDefault) return finish(404);
        return finish(200, { ref: "refs/heads/main", object: { type: "commit", sha: "1".repeat(40) } });
      }
      if (path === "/git/ref/" + ref.slice(5) && !write) {
        const id = head();
        return id ? finish(200, reference(id)) : finish(404);
      }
      if (path === "/git/blobs" && method === "POST") {
        if (data.encoding !== "base64") return finish(422);
        const bytes = Buffer.from(data.content, "base64");
        calls.at(-1).bytes = bytes.length;
        return finish(201, { sha: sha(["hash-object", "-w", "--stdin"], bytes) });
      }
      const object = /^\/git\/(commits|trees|blobs)\/([0-9a-f]{40})$/.exec(path);
      if (!write && object) {
        const [, type, id] = object;
        if (type === "blobs") {
          if (req.headers.accept !== "application/vnd.github.raw+json") return finish(406);
          const bytes = git(["cat-file", "blob", id]);
          if (behavior.corrupt?.(id, bytes.length)) bytes[0] ^= 1;
          return finish(200, bytes);
        }
        if (type === "trees") {
          const tree = sha(["ls-tree", id]).split("\n").map(line => {
            const [mode, type, sha, path] = line.split(/[ \t]/);
            return { mode, type, sha, path };
          });
          return finish(200, { sha: id, tree, truncated: false });
        }
        return finish(200, { sha: id, tree: { sha: sha(["rev-parse", id + "^{tree}"]) } });
      }
      if (path === "/git/trees" && method === "POST") {
        const entries = data.tree.map(item => {
          if (("sha" in item) === ("content" in item)) throw Error("Expected a blob ID or inline text");
          const id = item.sha ?? sha(["hash-object", "-w", "--stdin"], Buffer.from(item.content));
          return item.mode + " " + item.type + " " + id + "\t" + item.path + "\n";
        });
        calls.at(-1).inline = data.tree.filter(item => "content" in item).map(item => item.path);
        return finish(201, { sha: sha(["mktree"], entries.join("")) });
      }
      if (path === "/git/commits" && method === "POST") {
        const args = ["commit-tree", data.tree, ...data.parents.flatMap(parent => ["-p", parent])];
        return finish(201, { sha: sha(args, data.message) });
      }
      if ((path === "/git/refs" && method === "POST" && data.ref === ref) ||
          (path === "/git/" + ref && method === "PATCH" && data.force === false)) {
        if (behavior.beforeCommit) await behavior.beforeCommit();
        const old = head();
        if (method === "POST" ? old : !old || !git(["merge-base", "--is-ancestor", old, data.sha], undefined, true))
          return finish(422);
        git(["update-ref", ref, data.sha, old || "0".repeat(40)]);
        if (behavior.disconnect) return res.destroy();
        if (behavior.incomplete) return finish(old ? 200 : 201, Buffer.from('{"ref":'));
        return finish(old ? 200 : 201, reference(data.sha));
      }
      if (path === "/deployments" && !write) {
        if (behavior.denyReceipts) return finish(403);
        return finish(200, deployments.filter(item =>
          ["task", "environment", "sha"].every(name => !url.searchParams.has(name) ||
            url.searchParams.get(name) === item[name])).slice(-5).reverse());
      }
      if (path === "/deployments" && method === "POST") {
        if (data.ref !== head() || data.auto_merge !== false || data.required_contexts.length) return finish(422);
        const deployment = { ...data, id: deployments.length + 1, sha: data.ref, statuses: [] };
        deployments.push(deployment);
        return finish(201, deployment);
      }
      const status = /^\/deployments\/(\d+)\/statuses$/.exec(path);
      if (status) {
        const item = deployments[Number(status[1]) - 1];
        if (!write) return finish(200, item.statuses);
        if (behavior.denyStatus) return finish(403);
        item.statuses.unshift(data);
        return finish(201, data);
      }
      return finish(404);
    } catch { finish(500); }
  }), 0, "https");
  const site = generateKeyPairSync("ed25519");
  const authors = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")];
  const client = (role, pair) => {
    const token = randomBytes(32).toString("hex");
    identities.set("Bearer " + token, role);
    const store = githubStorage({ compressBlocks: role === "publisher" && compressBlocks, repository, repositoryId: metadata.id, channel, role, credentials: { token } },
      { base: api.url.slice(0, -1), ca: tls.cert, interval: 0 });
    return { channel, endpoint: api.url + repository + "/", store, signingKey: pair.privateKey,
      receiver: site.publicKey, publishers: authors.map(item => item.publicKey) };
  };
  const sourceToken = randomBytes(32).toString("hex");
  identities.set("Bearer " + sourceToken, "source");
  return {
    gitRoot, close: api.close, calls, deployments, behavior, metadata,
    source: { read: () => ({ token: sourceToken }), transport: { base: api.url.slice(0, -1), ca: tls.cert } },
    authors: authors.map(pair => client("publisher", pair)),
    server: { ...client("receiver", site), root: join(root, "live"), port: 0 },
  };
}
