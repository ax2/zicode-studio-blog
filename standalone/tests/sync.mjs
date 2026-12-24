import { strict as assert } from "node:assert";
import { test } from "node:test";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directory, writeNew } from "../files.mjs";
import { git, initializeGit, localGit } from "../sync.mjs";
import { seedSite } from "../sites.mjs";
import { fileWorker } from "../worker.mjs";

async function fixture(t, framework = "astro") {
  const temp = mkdtempSync(join(tmpdir(), "blog-sync-"));
  const dir = directory(join(temp, "working copy"));
  const replica = join(temp, "replica");
  seedSite(dir, { name: "Local", framework, starter: true });
  const worker = fileWorker(dir);
  t.after(async () => {
    await worker.close();
    rmSync(temp, { recursive: true, force: true });
  });
  await initializeGit(dir, replica);
  const sync = localGit({ dir, replica, worker, id: "local" });
  return { dir, replica, worker, sync, collection: framework === "astro" ? "src/content/blog" : "content/posts" };
}
const confirm = (owners, review) => ({ owners, paths: review.paths, deletions: review.deletions, confirmationId: review.reviewId });

test("review binds new files, approval, selected deletions, staged changes and article images", async t => {
  const { dir, replica, sync, collection } = await fixture(t);
  const name = "新文章.md", path = collection + "/" + name;
  writeNew(dir, path, "![a](/images/a.svg)");
  writeNew(dir, "public/images/a.svg", '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeNew(dir, "public/images/b.svg", "<svg/>");
  const owners = [name];
  const review = await sync.review(collection, owners);
  assert.deepEqual(review.paths.sort(), ["@asset/public/images/a.svg", name]);
  const message = confirm(owners, review);
  writeFileSync(join(dir, path), "new text\n![a](/images/a.svg)");
  await assert.rejects(sync.sync(collection, message), /blog_git_refresh/);
  const approved = confirm(owners, await sync.review(collection, owners));
  await git(dir, ["add", "--", "public/images/b.svg"]);
  await assert.rejects(sync.sync(collection, approved), /blog_git_index_busy/);
  assert.equal(await git(dir, ["diff", "--cached", "--name-only"]), "public/images/b.svg");
  await git(dir, ["restore", "--staged", "--", "public/images/b.svg"]);
  await sync.sync(collection, approved);
  assert.equal(await git(replica, ["show", "HEAD:" + path]), "new text\n![a](/images/a.svg)");
  assert.deepEqual((await sync.describe(collection)).changedPaths, ["@asset/public/images/b.svg"]);
  const removed = collection + "/bookshop.md";
  unlinkSync(join(dir, removed));
  const deletion = confirm(["bookshop.md"], await sync.review(collection, ["bookshop.md"]));
  await assert.rejects(sync.sync(collection, { ...deletion, deletions: [] }), /blog_git_refresh/);
  await sync.sync(collection, deletion);
  assert.equal(await git(replica, ["ls-tree", "--name-only", "HEAD", "--", removed]), "");
  assert.equal(await git(dir, ["remote"]), "");
  assert.equal(await git(replica, ["remote"]), "");
});

test("a failed receiver update is retried using only the prior commit, even after an edit and restart", async t => {
  const { dir, replica, worker, sync, collection } = await fixture(t, "hugo");
  const name = "again.md", path = collection + "/" + name;
  writeNew(dir, path, "approved");
  const approved = confirm([name], await sync.review(collection, [name]));
  const lock = join(replica, "refs/heads/main.lock");
  writeFileSync(lock, "", { flag: "wx" });
  await assert.rejects(sync.sync(collection, approved), /blog_local_sync_pending/);
  unlinkSync(lock);
  const head = await git(dir, ["rev-parse", "HEAD"]);
  const restarted = localGit({ dir, replica, worker, id: "local" });
  const pending = await restarted.describe(collection);
  assert.equal((await restarted.check()).state, "ahead");
  assert.equal(pending.pendingReview.commit, head);
  writeFileSync(join(dir, path), "later edit");
  const retry = { confirmationId: pending.pendingReview.reviewId, owners: [], paths: [], deletions: [] };
  await git(dir, ["add", "--", path]);
  await assert.rejects(restarted.sync(collection, retry), /blog_git_index_busy/);
  await git(dir, ["restore", "--staged", "--", path]);
  await restarted.sync(collection, retry);
  assert.equal(await git(replica, ["rev-parse", "HEAD"]), head);
  assert.equal(await git(dir, ["rev-list", "--count", "HEAD"]), "2");
  assert.equal(await git(replica, ["show", "HEAD:" + path]), "approved");
  assert.deepEqual((await restarted.describe(collection)).changedPaths, [name]);
  await assert.rejects(restarted.sync(collection, retry), /blog_git_no_selection/);
  await assert.rejects(restarted.pull(), /blog_git_dirty/);
});

test("fast-forward only after a clean working tree and a local replica change", async t => {
  const { dir, replica, sync, collection } = await fixture(t);
  const head = await git(replica, ["rev-parse", "HEAD"]);
  const tree = await git(replica, ["rev-parse", "HEAD^{tree}"]);
  const next = await git(replica, ["commit-tree", tree, "-p", head, "-m", "local server"]);
  await git(replica, ["update-ref", "refs/heads/main", next, head]);
  assert.equal((await sync.describe(collection)).direction, "behind");
  assert.deepEqual(await sync.check(), {
    local: head, remote: next, branch: "main", state: "behind", pending: false, clean: true,
    added: 0, modified: 0, deleted: 0,
  });
  await sync.pull();
  assert.equal((await sync.check()).state, "current");
  assert.equal(await git(dir, ["rev-parse", "HEAD"]), next);
  assert.equal((await sync.receipt()).commit, next);
});

test("manual commits are never mistaken for a retry and diverged articles stay untouched", async t => {
  const { dir, replica, sync, collection } = await fixture(t);
  const base = await git(dir, ["rev-parse", "HEAD"]);
  const path = collection + "/bookshop.md";
  const index = join(dir, ".git/alternate-index");
  await git(dir, ["read-tree", "HEAD"], { index });
  writeFileSync(join(dir, path), "copy at the receiver");
  await git(dir, ["add", "--", path], { index });
  const tree = await git(dir, ["write-tree"], { index });
  const right = await git(dir, ["commit-tree", tree, "-p", base, "-m", "receiver"]);
  writeFileSync(join(dir, path), "manual edit");
  await git(dir, ["add", "--", path]);
  await git(dir, ["commit", "-m", "outside the editor"]);
  const left = await git(dir, ["rev-parse", "HEAD"]);
  const state = await sync.describe(collection);
  assert.equal(state.direction, "ahead");
  assert.equal(state.pendingReview, null);
  assert.equal(state.pendingPush, false);
  await assert.rejects(sync.sync(collection, { paths: [], owners: [], deletions: [] }), /blog_git_unpublished/);
  assert.equal(await git(replica, ["rev-parse", "HEAD"]), base);
  await git(replica, ["fetch", "--no-tags", "--no-write-fetch-head", dir, right]);
  await git(replica, ["update-ref", "refs/heads/main", right, base]);
  const checked = await sync.check();
  assert.equal(checked.state, "diverged");
  assert.equal(checked.modified, 1);
  await assert.rejects(sync.pull(), error => {
    assert.deepEqual(JSON.parse(error.message.slice("blog_git_diverged:".length)), { paths: [path], truncated: false });
    return true;
  });
  assert.equal(await git(dir, ["rev-parse", "HEAD"]), left);
  assert.equal(await git(dir, ["show", "HEAD:" + path]), "manual edit");
  assert.equal(await git(replica, ["rev-parse", "HEAD"]), right);
});
