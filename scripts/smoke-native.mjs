import assert from "node:assert/strict";
import { createServer } from "vite";
const server = await createServer({ mode: "native", server: { port: 0 } });
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0].replace(/\/$/, "");
  async function call(action, args = {}, from = origin) {
    const res = await fetch(origin + "/__studio/blog", {
      method: "POST", headers: { origin: from, "content-type": "application/json" },
      body: JSON.stringify({ site: "debug-site", action, ...args }),
      signal: AbortSignal.timeout(5000),
    });
    if (from !== origin) return res.status;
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
  console.log("Native debug site verified through Vite and Rust");
} finally {
  await server.close();
}
