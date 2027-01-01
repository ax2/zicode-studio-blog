import { strict as assert } from "node:assert";
import { mkdtempSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { writeNew } from "../files.mjs";
import { git } from "../sync.mjs";
import { workspace } from "../workspace.mjs";

// Two independent working trees on one machine, sharing only the synthetic bare replica.
// The application's Git wrapper permits local file transport only.
async function fixture(t, framework) {
  const home = mkdtempSync(join(tmpdir(), "blog-readback-"));
  let app;
  t.after(async () => {
    await app?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  app = await workspace({ home });
  const { id } = await app.invoke({ action: "createSite", name: "River", framework, starter: true });
  const call = (action, args) => app.invoke({ action, site: id, ...args });
  const { collection } = await call("choose");
  const replica = join(home, id, "replica");
  const source = join(home, id, "source");
  const second = join(home, "second checkout");
  await git(home, ["clone", "--no-local", "--no-tags", replica, second]);
  const restart = async () => {
    await app.close();
    app = await workspace({ home });
    assert.equal((await app.invoke({ action: "list" })).root, id);
  };
  return { call, collection, replica, source, second, restart };
}

for (const framework of ["astro", "hugo"]) {
  test(framework + " continues a reviewed article across two local checkouts without replaying a pending push", async t => {
    const { call, collection, replica, source, second, restart } = await fixture(t, framework);
    const path = "journey.md", file = collection + "/" + path;
    const folder = framework === "astro" ? "public" : "static";
    const asset = folder + "/images/river.svg";
    const text = "---\ntitle: Journey\npubDate: 2027-01-01\ndate: 2027-01-01\ndraft: true\n---\nFirst\n![Map](/images/river.svg)\n";
    await call("save", { path, expected: null, collection, text });
    writeNew(source, asset, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const owners = [path];
    const review = await call("preview", { paths: owners });
    assert.deepEqual(review.paths.slice().sort(), ["@asset/" + asset, path]);
    const approval = { owners, paths: review.paths, deletions: [], confirmationId: review.reviewId };
    const lock = join(replica, "refs/heads/main.lock");
    writeFileSync(lock, "", { flag: "wx" });
    await assert.rejects(call("push", approval), /blog_local_sync_pending/);
    unlinkSync(lock);
    await restart();
    const { pendingPush, pendingReview } = await call("list");
    assert.equal(pendingPush, true);
    await assert.rejects(call("push", approval), /blog_git_refresh/);
    const pushed = await call("push", { owners: [], paths: [], deletions: [], confirmationId: pendingReview.reviewId });
    assert.equal(pushed.pendingPush, false);
    assert.equal((await call("releaseReview")).commit, pendingReview.commit);
    assert.equal(await git(replica, ["rev-list", "--count", "HEAD"]), "2");

    await git(second, ["pull", "--ff-only", "origin", "main"]);
    assert.equal(await git(second, ["rev-parse", "HEAD"]), pendingReview.commit);
    assert.equal(await git(second, ["show", "HEAD:" + asset]), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const incoming = text + "Second\n";
    writeFileSync(join(second, file), incoming);
    await git(second, ["commit", "-m", "Continue the draft", "--", file]);
    await git(second, ["push", "origin", "HEAD:refs/heads/main"]);
    const next = await git(second, ["rev-parse", "HEAD"]);
    assert.equal((await call("checkRemote")).state, "behind");
    assert.equal((await call("pull")).head, next);
    assert.equal(await call("read", { path, collection }), incoming);
    const continued = incoming + "Third\n";
    await assert.rejects(call("save", { path, collection, expected: text, text: continued }), /blog_file_changed/);
    await call("save", { path, collection, expected: incoming, text: continued });
    const pending = await call("preview", { paths: owners });
    writeFileSync(join(second, file), incoming + "Concurrent\n");
    await git(second, ["commit", "-m", "Concurrent edit", "--", file]);
    await git(second, ["push", "origin", "HEAD:refs/heads/main"]);
    await assert.rejects(call("push", { owners, paths: pending.paths, deletions: [],
      confirmationId: pending.reviewId }), /blog_git_unpublished/);
    await assert.rejects(call("pull"), /blog_git_dirty/);
    await restart();
    assert.equal(await call("read", { path, collection }), continued);
    assert.equal(await git(source, ["rev-parse", "HEAD"]), next);
    assert.equal(await git(replica, ["show", "HEAD:" + file]), incoming + "Concurrent");
  });
}

test("a successful fast-forward that moves the collection reports a local refresh failure", async t => {
  const { call, collection, source, second } = await fixture(t, "hugo");
  await git(second, ["mv", collection, "content/blog"]);
  await git(second, ["commit", "-m", "Move the collection"]);
  await git(second, ["push", "origin", "HEAD:refs/heads/main"]);
  await assert.rejects(call("scheduledPull"), /^Error: blog_git_pulled_refresh$/);
  assert.equal(await git(source, ["rev-parse", "HEAD"]), await git(second, ["rev-parse", "HEAD"]));
  await assert.rejects(call("list"), /blog_site_changed/);
});

test("a completed retry remains one commit when the local article directory becomes unreadable", async t => {
  const { call, collection, source, replica } = await fixture(t, "hugo");
  const path = "ferry.md";
  const text = "---\ntitle: Ferry\ndate: 2027-01-01\ndraft: true\n---\nFrom shore\n";
  await call("save", { path, collection, expected: null, text });
  const review = await call("preview", { paths: [path] });
  const lock = join(replica, "refs/heads/main.lock");
  writeFileSync(lock, "", { flag: "wx" });
  await assert.rejects(call("push", { owners: [path], paths: review.paths, deletions: [],
    confirmationId: review.reviewId }), /blog_local_sync_pending/);
  unlinkSync(lock);
  const { pendingReview } = await call("list");
  const original = join(source, collection), moved = join(source, "content/blog");
  renameSync(original, moved);
  await assert.rejects(call("push", { owners: [], paths: [], deletions: [],
    confirmationId: pendingReview.reviewId }), /^Error: blog_git_pushed_refresh$/);
  assert.equal(await git(replica, ["rev-parse", "HEAD"]), pendingReview.commit);
  renameSync(moved, original);
  const refreshed = await call("list");
  assert.equal(refreshed.pendingPush, false);
  assert.equal(refreshed.head, refreshed.replicaHead);
  assert.equal((await call("releaseReview")).commit, pendingReview.commit);
  assert.equal(await git(replica, ["rev-list", "--count", "HEAD"]), "2");
});
