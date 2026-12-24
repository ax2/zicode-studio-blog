import { strict as assert } from "node:assert";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { directory } from "../files.mjs";
import { seedSite } from "../sites.mjs";
import { fileWorker, pinWorker, project } from "../worker.mjs";

test("the Windows launcher leaves the compiler output replaceable while a site is open", {
  skip: process.platform !== "win32",
}, async t => {
  const temp = mkdtempSync(join(tmpdir(), "blog-worker-"));
  const target = process.env.CARGO_TARGET_DIR;
  const exe = "studio-blog-dev.exe";
  const compiled = join(target || join(project, "native/target"), "debug", exe);
  const copy = join(directory(join(temp, "debug")), exe);
  let worker;
  t.after(async () => {
    if (target === undefined) delete process.env.CARGO_TARGET_DIR;
    else process.env.CARGO_TARGET_DIR = target;
    await worker?.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 4 });
  });
  const dir = directory(join(temp, "site"));
  seedSite(dir, { name: "Journal", framework: "astro" });
  copyFileSync(compiled, copy);
  process.env.CARGO_TARGET_DIR = temp;
  pinWorker();
  worker = fileWorker(dir);
  assert.equal((await worker.call({ action: "list" })).framework, "astro");
  // Only the throwaway copy is replaced here, never the actual compiler output.
  copyFileSync(compiled, copy);
  assert.deepEqual((await worker.call({ action: "list" })).paths, []);
});
