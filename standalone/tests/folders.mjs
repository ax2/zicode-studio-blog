import { strict as assert } from "node:assert";
import { test } from "node:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { directory, inspect } from "../files.mjs";
import { windowsFolder } from "../folders.mjs";
import { seedSite } from "../sites.mjs";
import { workspace } from "../workspace.mjs";

test("Windows picker can initialize without displaying a dialog", { skip: process.platform !== "win32" }, async () => {
  assert.equal(await windowsFolder(true), null);
});

async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "blog-folders-")));
  const home = join(root, "work");
  let app;
  const results = [];
  const restart = async () => {
    await app?.close();
    app = await workspace({ home, pickFolder: async () => results.shift() ?? null });
  };
  t.after(async () => {
    await app?.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  await restart();
  const call = (action, fields) => app.invoke({ action, ...fields });
  const pick = (dir, fields) => {
    results.push(dir);
    return call("pickFolder", fields);
  };
  return { root, home, restart, call, pick };
}

test("linking an existing nested Astro site never seeds it, preserves edits on conflict and can be forgotten", async t => {
  const { root, restart, call, pick } = await fixture(t);
  const outer = join(root, "www.example.test 站点");
  const dir = directory(join(outer, "astro-site"));
  seedSite(dir, { name: "Original", framework: "astro", starter: true });
  const baseline = inspect(dir);
  const first = await call("sites");
  assert.ok(first.canPickFolder);
  assert.equal(await pick(null, { folder: dir }), null);
  await assert.rejects(call("confirmFolder", { folder: dir, name: "Bypass" }), /blog_folder_changed/);
  const cancelled = await pick(dir);
  await call("cancelFolder", cancelled);
  await assert.rejects(call("confirmFolder", cancelled), /blog_folder_changed/);
  const review = await pick(outer);
  assert.equal(review.folder, dir);
  assert.equal(review.collection, "src/content/blog");
  assert.equal(review.count, 7);
  const { id: site } = await call("confirmFolder", {
    ...review, folder: root, name: "Local journal", starter: true, framework: "hugo", github: true,
  });
  await assert.rejects(call("confirmFolder", review), /blog_folder_changed/);
  const info = await call("choose", { site });
  assert.equal(info.framework, "astro");
  assert.equal(info.folder, dir);
  assert.equal(info.gitAvailable, false);
  assert.equal(info.name, "Local journal");
  assert.deepEqual(inspect(dir), baseline);
  await assert.rejects(pick(outer), /blog_folder_duplicate/);
  await assert.rejects(call("forgetFolder", { site }), /blog_folder_active/);
  const path = "winter-ferry.md";
  const expected = await call("read", { site, path });
  const file = join(dir, info.collection, path);
  const text = expected + "\nLocal only";
  await call("save", { site, path, expected, text });
  assert.equal(readFileSync(file, "utf8"), text);
  writeFileSync(file, expected + "\nOther edit");
  await assert.rejects(call("save", { site, path, expected: text, text: expected }), /blog_file_changed/);
  await restart();
  assert.equal((await call("list")).root, site);
  assert.equal(await call("read", { site, path }), expected + "\nOther edit");
  const build = await call("prepareAstroBuild", { site });
  let state = await call("startAstroBuild", { site, confirmationId: build.id });
  for (let i = 0; i < 250 && state.state === "running"; i++) {
    await delay(40);
    state = await call("astroBuildStatus", { site });
  }
  assert.equal(state.state, "completed");
  const preview = await call("openBlogSitePreview", { site, buildId: state.buildId });
  assert.match(await (await fetch(preview + "blog/winter-ferry/")).text(), /Other edit/);
  await call("closeBlogSitePreview", { site, text: preview });
  assert.equal(existsSync(join(dir, "dist")), false);
  await call("choose", { site: first.selected });
  const remaining = await call("forgetFolder", { site });
  assert.ok(!remaining.sites.some(item => item.id === site));
  await assert.rejects(call("read", { site, path }), /blog_site_changed/);
  await restart();
  assert.equal((await call("sites")).sites.length, first.sites.length);
  assert.equal(readFileSync(file, "utf8"), expected + "\nOther edit");
  assert.equal(existsSync(join(dir, ".git")), false);
});

test("new sites require a still-empty directory, and a missing or replaced folder cannot be silently reused", async t => {
  const { root, home, restart, call, pick } = await fixture(t);
  const first = await call("sites");
  const dir = directory(join(root, "new empty directory"));
  await assert.rejects(pick(home), /blog_folder_invalid/);
  await assert.rejects(pick(root), /blog_folder_invalid/);
  const review = await pick(dir);
  assert.deepEqual(readdirSync(dir), []);
  writeFileSync(join(dir, "keep.txt"), "existing");
  await assert.rejects(call("confirmFolder", { ...review, framework: "hugo" }), /blog_folder_changed/);
  await assert.rejects(pick(dir), /blog_folder_invalid/);
  assert.deepEqual(readdirSync(dir), ["keep.txt"]);
  const target = directory(join(root, "Hugo"));
  const empty = await pick(target);
  assert.equal(empty.framework, undefined);
  const { id: site } = await call("confirmFolder", { ...empty, framework: "hugo" });
  const opened = await call("choose", { site });
  assert.equal(opened.collection, "content/posts");
  assert.deepEqual(opened.paths, []);
  assert.equal(existsSync(join(target, ".git")), false);
  await call("save", { site, path: "hello.md", text: "---\ntitle: Hello\n---\nNote" });
  assert.ok(existsSync(join(target, "content/posts/hello.md")));
  renameSync(target, target + "-moved");
  await assert.rejects(call("list", { site }), /blog_folder_changed/);
  await restart();
  assert.equal((await call("list")).root, first.selected);
  seedSite(directory(target), { framework: "hugo", name: "Different" });
  await assert.rejects(call("choose", { site }), /blog_folder_changed/);
  assert.ok((await call("sites")).sites.find(item => item.id === site).unavailable);
  await call("forgetFolder", { site });
  await restart();
  assert.equal((await call("list")).root, first.selected);
  const checked = await pick(target);
  assert.equal(checked.framework, "hugo");
  assert.equal(checked.count, 0);
  const other = await call("confirmFolder", checked);
  assert.notEqual(other.id, site);
  assert.ok(existsSync(join(target + "-moved", "content/posts/hello.md")));
});
