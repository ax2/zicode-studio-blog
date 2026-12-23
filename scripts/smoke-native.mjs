import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, isFileServingAllowed } from "vite";
// This probe only exercises the HTTP bridge. Avoid closing Vite in the middle
// of an unrelated client dependency scan on a cold cache.
const server = await createServer({
  mode: "native", optimizeDeps: { noDiscovery: true, include: [] },
});
try {
  // Vite treats port 0 as the default dev port. Ask the OS for a free port directly.
  const listening = once(server.httpServer, "listening");
  server.httpServer.listen(0, "127.0.0.1");
  await listening;
  const origin = "http://127.0.0.1:" + server.httpServer.address().port;
  for (const name of [".studio-blog/workspace.json", ".cache/standalone/client/index.html", ".env.local"]) {
    assert.equal(isFileServingAllowed("/@fs/" + server.config.root + "/" + name, server), false);
  }
  async function call(action, args = {}, from = origin) {
    const res = await fetch(origin + "/__studio/blog", {
      method: "POST", headers: { origin: from, "content-type": "application/json" },
      body: JSON.stringify({ site: "debug-site", action, ...args }),
      signal: AbortSignal.timeout(20000),
    });
    if (from !== origin || res.status === 413) return res.status;
    assert.equal(res.status, 200);
    return res.json();
  }
  assert.equal(await call("list", {}, "https://example.invalid"), 403);
  const path = "welcome.md";
  assert.deepEqual((await call("list")).data.paths, [path]);
  const expected = (await call("read", { path })).data;
  assert.match(expected, /Welcome to Studio Blog/);
  const text = expected + "\nSaved from a native test.";
  assert.equal((await call("save", { path, expected, text })).data, text);
  assert.equal((await call("save", { path, expected, text })).error, "blog_file_changed");
  assert.equal((await call("read", { path })).data, text);
  assert.ok((await call("read", { path: "../escape.md" })).error);
  assert.ok((await call("push")).error);

  // A conditional save carries the old and new Markdown, including JSON escapes.
  const limit = 8 * 1024 * 1024;
  const header = '---\r\ntitle: "中文"\r\npubDate: 2026-01-01\r\n---\r\n';
  const full = header + "a".repeat(limit - Buffer.byteLength(header));
  const edited = full.slice(0, -1) + "b";
  const large = { path: "large.md", collection: "src/content/blog" };
  assert.ok((await call("save", { ...large, expected: null, text: full })).data === full, "create 8 MiB");
  assert.ok((await call("save", { ...large, expected: full, text: edited })).data === edited, "edit 8 MiB");
  assert.equal((await call("save", { ...large, expected: full, text: "stale" })).error, "blog_file_changed");
  assert.ok((await call("save", { ...large, expected: edited, text: edited + "字" })) === 413, "reject over 8 MiB");
  assert.ok((await call("save", { ...large, expected: edited + "字", text: "small" })) === 413, "reject oversized baseline");
  assert.equal(await call("list", { extra: "x".repeat(4 * 1024 * 1024) }), 413);
  assert.ok((await call("read", large)).data === edited, "failed saves must leave the article intact");
  console.log("Native debug site verified through Vite and Rust");
} finally {
  await server.close();
}
