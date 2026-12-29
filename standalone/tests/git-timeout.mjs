import { strict as assert } from "node:assert";
import childProcess from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

// Observe the actual execFile deadlines without slowing CI down by 30 seconds.
// Restore the built-in binding immediately after the Git module captures it.
test("only fresh site imports and clean build checkouts get the longer Git deadline", async t => {
  const root = mkdtempSync(join(tmpdir(), "blog-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(root, "source"), replica = join(root, "replica");
  const original = childProcess.execFile, run = promisify(original);
  const calls = [];
  const observed = (...args) => original(...args);
  observed[promisify.custom] = (command, args, options) => {
    if (command === "git") {
      const verb = args.find(arg => !arg.startsWith("-") && !arg.includes("="));
      if (verb === "clone") {
        assert.ok(args.includes("--local"));
        assert.ok(args.includes("--no-hardlinks"));
      }
      calls.push([verb, options.timeout]);
      assert.equal(options.env.GIT_ALLOW_PROTOCOL, "file");
    }
    return run(command, args, options);
  };
  childProcess.execFile = observed;
  syncBuiltinESMExports();
  const { git, initializeGit } = await import("../sync.mjs").finally(() => {
    childProcess.execFile = original;
    syncBuiltinESMExports();
  });
  const { autoFixture } = await import("../deploy/auto-fixture.mjs");
  const { directory } = await import("../files.mjs");
  writeFileSync(join(directory(source), "article.md"), "test");
  await initializeGit(source, replica);
  const head = await git(source, ["rev-parse", "HEAD"]);
  assert.equal(await git(replica, ["rev-parse", "HEAD"]), head);
  const job = autoFixture(root, replica, { behavior: {} }, async dir => {
    assert.equal(await git(dir, ["status", "--porcelain"]), "");
    assert.equal(await git(dir, ["remote"]), "");
    assert.equal(await git(dir, ["rev-parse", "HEAD"]), head);
    throw Error("stop before delivery");
  });
  await assert.rejects(job.tick(), /stop before delivery/);
  assert.deepEqual(calls.filter(([, ms]) => ms !== 30000), [
    ["add", 300000], ["commit", 300000], ["fetch", 300000],
    ["clone", 300000], ["checkout", 300000],
  ]);
  assert.ok(calls.some(([verb, ms]) => verb === "status" && ms === 30000));
});
