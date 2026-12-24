import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { directory, fail } from "./files.mjs";
import { localCertificate, openOrigin } from "./origin.mjs";

function receiver(root, site, port) {
  const child = fork(new URL("./site-server.mjs", import.meta.url), [root, site, String(port)], {
    cwd: root, execArgv: [], windowsHide: true, serialization: "advanced",
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    env: { SystemRoot: process.env.SystemRoot, TEMP: root, TMP: root, BLOG_DEBUG: process.env.BLOG_DEBUG },
  });
  let closed = false;
  const waiting = new Map();
  function stop() {
    closed = true;
    for (const { reject } of waiting.values()) reject(Error("blog_pull_unavailable"));
    waiting.clear();
  }
  child.on("error", stop).on("exit", stop).on("message", result => {
    const job = waiting.get(result.key);
    waiting.delete(result.key);
    if (result.error) job?.reject(Error(result.error));
    else job?.resolve(result.data);
  });
  return {
    request(message) {
      return new Promise((resolve, reject) => {
        if (closed || !child.connected) return reject(Error("blog_pull_unavailable"));
        const key = randomUUID();
        waiting.set(key, { resolve, reject });
        child.send({ ...message, key });
      });
    },
    async close() {
      if (closed) return;
      const done = new Promise(resolve => child.once("exit", resolve));
      if (child.connected) child.disconnect();
      await done;
    },
  };
}

export async function delivery({ data, id, sitePort = 0, builds }) {
  const server = receiver(directory(join(data, "live")), id, sitePort);
  const status = () => server.request({ action: "status" });
  await status();
  const reviews = new Map();

  async function prepare({ buildId, rollbackId, external }) {
    const { current, history, url } = await status();
    if (rollbackId) {
      if (rollbackId === current || !history.some(record => record.id === rollbackId)) fail("blog_publish_changed");
    } else if (!buildId && !external) fail("blog_build_review_changed");
    const snapshot = rollbackId ? null : await builds.snapshot(buildId);
    const key = randomUUID();
    const target = rollbackId ?? snapshot.id;
    const entry = { current, target, buildId, rollbackId, expires: Date.now() + 900000 };
    if (reviews.size >= 8) reviews.delete(reviews.keys().next().value);
    reviews.set(key, entry);
    return {
      confirmationId: key, current, target, url, rollback: Boolean(rollbackId),
      files: snapshot?.files ?? [], posts: snapshot?.posts ?? [],
      totalBytes: snapshot?.files.reduce((sum, file) => sum + file.bytes, 0) ?? 0,
      revision: snapshot ? JSON.parse(snapshot.manifest).revision : history.find(item => item.id === target).revision,
    };
  }

  async function confirm(key) {
    const review = reviews.get(key);
    reviews.delete(key);
    if (!review || review.expires < Date.now()) fail("blog_publish_changed");
    const { current, target, buildId, rollbackId } = review;
    if (rollbackId) return server.request({ action: "rollback", id: rollbackId, current });
    const snapshot = await builds.snapshot(buildId);
    if (snapshot.id !== target) fail("blog_publish_changed");
    // Only the approved bytes are served, over a fresh TLS origin, for this pull.
    const tls = localCertificate(directory(join(data, "scratch")));
    const origin = await openOrigin(tls, snapshot);
    try {
      return await server.request({
        action: "pull", current, id: target, origin: origin.url,
        cert: tls.cert, revision: JSON.parse(snapshot.manifest).revision,
      });
    } finally { await origin.close(); }
  }

  return {
    status, prepare, confirm, cancel: key => reviews.delete(key),
    verify: () => server.request({ action: "verify" }), close: () => server.close(),
  };
}
