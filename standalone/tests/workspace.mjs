import { strict as assert } from "node:assert";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { linkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

test("built-in preview skips unrelated public assets and missing images cannot enter a release", async t => {
  const host = await fixture(t)();
  const list = await host.invoke({ action: "list" });
  const call = (action, args) => host.invoke({ action, site: list.root, ...args });
  const root = list.folder;
  const path = "missing.md";
  const missing = "public/images/not-yet.png";
  const text = "---\ntitle: Missing\nslug: missing\npubDate: 2026-01-02\n---\n![alt text](/images/not-yet.png)";
  writeNew(root, "public/unused.png", "not an input");
  linkSync(join(root, "public/unused.png"), join(root, "public/duplicate.png"));
  await call("save", { path, text });
  const review = await call("prepareAstroBuild");
  assert.deepEqual(review.missingImages, [missing]);
  assert.ok(!review.files.includes("public/unused.png"));
  await call("discardAstroBuild", { confirmationId: review.id });
  const state = await build(call, "astro");
  assert.deepEqual(state.missingImages, [missing]);
  assert.equal(state.previewOnly, true);
  assert.equal(state.buildId, null);
  const buildId = state.previewBuildId;
  assert.ok(buildId);
  const url = await call("openBlogSitePreview", { buildId });
  const html = await (await fetch(url + "blog/missing/")).text();
  assert.match(html, /alt text/);
  assert.doesNotMatch(html, /not-yet.png/);
  assert.equal((await fetch(url + "unused.png")).status, 404);
  await assert.rejects(call("preparePull", { buildId }), /blog_build_review_changed/);
  await assert.rejects(call("prepareLocalPublish", { buildId }), /blog_build_review_changed/);
  writeNew(root, missing, "now present");
  assert.equal((await call("astroBuildStatus")).stale, true);
  const updated = await call("prepareAstroBuild");
  assert.ok(updated.files.includes(missing));
  writeFileSync(join(root, missing), "changed");
  await assert.rejects(call("startAstroBuild", { confirmationId: updated.id }), /blog_build_review_changed/);
  const ready = await build(call, "astro");
  assert.ok(ready.buildId && !ready.previewOnly);
  linkSync(join(root, missing), join(root, "public/another.png"));
  await assert.rejects(call("prepareAstroBuild"), /blog_invalid_path/);
});

test("the Astro archive, routes and image review exclude private and future posts", async t => {
  const host = await fixture(t)();
  const list = await host.invoke({ action: "list" });
  const call = (action, args) => host.invoke({ action, site: list.root, ...args });
  for (const [slug, fields] of [["private", "tags: [私密]\npubDate: 2024-01-01"], ["later", "pubDate: 2999-01-01"]]) {
    const text = `---\ntitle: Restricted ${slug}\nslug: ${slug}\n${fields}\n---\n![image](/images/restricted.png)`;
    await call("save", { path: slug + ".md", text });
  }
  writeNew(list.folder, "public/images/restricted.png", "hidden");
  const review = await call("prepareAstroBuild");
  assert.ok(!review.files.includes("public/images/restricted.png"));
  await call("discardAstroBuild", { confirmationId: review.id });
  const state = await build(call, "astro");
  const url = await call("openBlogSitePreview", { buildId: state.buildId });
  assert.doesNotMatch(await (await fetch(url)).text(), /Restricted/);
  assert.ok(!state.posts.some(post => post.title.startsWith("Restricted")));
  for (const path of ["blog/private/", "blog/later/", "images/restricted.png"])
    assert.equal((await fetch(url + path)).status, 404);
});

test("prebuilt preview ignores non-web files without relaxing export validation", async t => {
  const host = await fixture(t)();
  const list = await host.invoke({ action: "list" });
  const call = (action, args) => host.invoke({ action, site: list.root, ...args });
  writeNew(list.folder, "dist/index.html", "old template");
  writeNew(list.folder, "dist/private.md", "do not serve");
  writeNew(list.folder, "dist/blog/hidden/index.html", "old article");
  await call("save", { path: "old.md", text: "---\ntitle: Old\nslug: hidden\ntags: [私密]\n---\nNote" });
  const url = await call("openBlogSitePreview");
  assert.equal(await (await fetch(url)).text(), "old template");
  assert.equal((await fetch(url + "private.md")).status, 404);
  assert.equal((await fetch(url + "blog/hidden/")).status, 404);
  await assert.rejects(call("prepareLocalPublish"), /blog_invalid_manifest/);
});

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
