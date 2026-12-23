import { strict as assert } from "node:assert";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { installDirectory, writeNew } from "../files.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { workspace } from "../workspace.mjs";

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "blog-workspace-"));
  let current;
  t.after(async () => {
    await current?.close();
    rmSync(home, { recursive: true, force: true });
  });
  return async () => {
    await current?.close();
    current = await workspace({ home });
    return current;
  };
}

export async function build(call, framework, input = {}) {
  const engine = framework === "astro" ? "Astro" : "Hugo";
  const review = await call("prepare" + engine + "Build", input);
  assert.ok(review.files.includes(review.configName));
  let state = await call("start" + engine + "Build", { confirmationId: review.id });
  for (let i = 0; i < 250 && state.state === "running"; ++i) {
    await delay(30);
    state = await call(framework + "BuildStatus");
  }
  assert.equal(state.state, "completed", JSON.stringify(state));
  return state;
}

for (const framework of ["astro", "hugo"]) {
  test(framework + " saves to disk, separates preview, publishes only a reviewed version, restores after restart", async t => {
    const restart = fixture(t);
    let host = await restart();
    const sites = await host.invoke({ action: "sites" });
    const site = sites.sites.find(item => item.framework === framework).id;
    const call = (action, args) => host.invoke({ action, site, ...args });
    const list = await call("choose");
    assert.equal(list.framework, framework);
    assert.equal(list.homepagePicks, framework === "astro");
    assert.ok(list.catalog["field-kit.md"].draft);
    assert.ok(list.catalog["field-kit.md"].pubDate);
    assert.ok(list.catalog["field-kit.md"].description);
    const original = await call("read", { path: "field-kit.md" });
    const previewText = original.replace("draft: true", "draft: false") + "\nprivate draft";
    const draft = await build(call, framework, {
      previewDraft: true, path: "field-kit.md", expected: original, text: previewText,
    });
    assert.ok(draft.previewBuildId);
    const preview = await call("openBlogSitePreview", { buildId: draft.previewBuildId });
    assert.match(await (await fetch(preview + (framework === "astro" ? "blog/" : "posts/") + "field-kit/")).text(), /private draft/);
    assert.equal(await call("read", { path: "field-kit.md" }), original);
    await assert.rejects(call("preparePull", { buildId: draft.previewBuildId }), /blog_build_review_changed/);
    await assert.rejects(call("prepareLocalPublish", { buildId: draft.previewBuildId }), /blog_build_review_changed/);
    await call("closeBlogSitePreview", { text: preview });
    const first = await build(call, framework);
    assert.equal(first.posts.length, framework === "astro" ? 5 : 3);
    assert.ok(!first.posts.find(post => post.path === "field-kit.md"));
    const review = await call("preparePull", { buildId: first.buildId });
    assert.ok(!review.files.some(file => /field-kit|\.git|\.md$/.test(file.path)));
    if (framework === "astro") assert.ok(!review.files.some(file => file.path.includes("coast")));
    assert.equal((await fetch(review.url)).status, 404);
    const receipt = await call("confirmPull", review);
    assert.equal(receipt.id, review.target);
    assert.equal((await call("verifyLive")).id, receipt.id);
    await assert.rejects(call("confirmPull", review), /blog_publish_changed/);
    const live = await call("liveStatus");
    assert.equal(live.current, review.target);
    assert.equal(live.history.length, 1);
    const url = live.url + (framework === "astro" ? "blog/" : "posts/") + "field-kit/";
    assert.equal((await fetch(url)).status, 404);
    const stale = await call("preparePull", { buildId: first.buildId });
    const path = "field-kit.md";
    await call("save", { path, text: previewText, expected: original });
    await assert.rejects(call("confirmPull", stale), /blog_build_review_changed/);
    assert.equal((await call(framework + "BuildStatus")).stale, true);
    assert.equal((await fetch(url)).status, 404);
    const second = await build(call, framework);
    const next = await call("preparePull", { buildId: second.buildId });
    await call("confirmPull", next);
    assert.match(await (await fetch(url)).text(), /private draft/);
    assert.notEqual(next.target, receipt.id);
    const rollback = await call("preparePull", { rollbackId: receipt.id });
    await call("confirmPull", rollback);
    assert.equal((await fetch(url)).status, 404);
    host = await restart();
    assert.equal((await host.invoke({ action: "sites" })).selected, site);
    assert.equal((await call("verifyLive")).id, receipt.id);
    assert.equal(await call("read", { path }), previewText);
    assert.equal((await call(framework + "BuildStatus")).buildId, second.buildId);
  });
}

test("verified directory export, relocated baseline, re-publication, changed output and empty new site", async t => {
  const restart = fixture(t);
  const host = await restart();
  const site = (await host.invoke({ action: "sites" })).selected;
  const call = (action, args) => host.invoke({ action, site, ...args });
  const { buildId } = await build(call, "astro");
  const review = await call("prepareLocalPublish", { buildId });
  const receipt = await call("confirmLocalPublish", review);
  assert.ok(receipt.verified);
  const [published] = await call("listLocalPublications");
  const publicationId = published.id;
  assert.equal((await call("reviewLocalPublication", { publicationId })).complete, true);
  const copy = await call("prepareHistoricalPublish", { publicationId });
  const other = await call("confirmLocalPublish", copy);
  assert.ok(other.verified);
  assert.notEqual(other.destination, receipt.destination);
  writeFileSync(join(receipt.destination, "index.html"), "changed");
  writeFileSync(join(receipt.destination, "new.txt"), "added");
  const recheck = await call("reviewLocalPublication", { publicationId });
  assert.equal(recheck.complete, true);
  assert.equal(recheck.changes["index.html"], "changed");
  assert.equal(recheck.changes["new.txt"], "added");
  await assert.rejects(call("prepareHistoricalPublish", { publicationId }), /blog_publish_historical_artifact_unavailable/);
  // Also exercise importing externally built output and relocating its verified folder.
  const { folder } = await call("list");
  writeNew(folder, "dist/index.html", "<h1>Imported site</h1>");
  const external = await call("confirmLocalPublish", await call("prepareLocalPublish"));
  const [imported] = await call("listLocalPublications");
  const moved = external.destination + "-moved";
  await installDirectory(external.destination, moved);
  assert.equal((await call("reviewLocalPublication", { publicationId: imported.id })).status, "targetUnavailable");
  assert.equal((await call("locateLocalPublication", { publicationId: imported.id })).destination, moved);
  const created = await call("createSite", { name: "Notes", framework: "hugo" });
  const empty = await host.invoke({ action: "choose", site: created.id });
  assert.deepEqual(empty.paths, []);
  const sample = await call("createSite", { name: "Template preview", framework: "astro", starter: true });
  const sampleSite = await host.invoke({ action: "choose", site: sample.id });
  assert.equal(sampleSite.paths.length, 7);
  assert.equal(sampleSite.catalog["winter-ferry.md"].pubDate, "2026-12-18");
  assert.deepEqual((await host.invoke({ action: "list", site: created.id })).paths, []);
  await assert.rejects(call("read", { site: "../", path: "key.md" }), /blog_site_changed/);
  await assert.rejects(call("save", { path: "test.md", collection: "content/posts", text: "bad" }), /blog_site_changed/);
  await assert.rejects(call("save", { path: "../escape.md", text: "bad" }), /blog_invalid_path/);
  await call("configureSchedule", { text: JSON.stringify({ mode: "pull", minutes: 15 }) });
  assert.equal((await call("listSchedules"))[0].mode, "pull");
});
