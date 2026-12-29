import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { host } from "../host.mjs";
import { directory, digest } from "../files.mjs";
import { workspace } from "../workspace.mjs";
import { git, initializeGit } from "../sync.mjs";
import { seedSite } from "../sites.mjs";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const png = "data:image/png;base64," + pixel;

test("editor binds writes to a known site and same origin, never stores secrets or accepts filesystem paths", async t => {
  const home = mkdtempSync(join(tmpdir(), "blog-http-"));
  const app = await host({ home, port: 0 });
  t.after(async () => { await app.close(); rmSync(home, { recursive: true, force: true, maxRetries: 3 }); });
  const base = new URL(app.url).origin;
  const api = "/__studio/blog";
  const profile = "/v2/articles/config";
  const post = (data, path = api, origin = base) => fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(data),
  });
  const invoke = async message => (await post(message)).json();
  const response = await fetch(base);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /ZiCode Blog/);
  assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal((await fetch(base + api)).status, 403);
  assert.equal((await post({ action: "sites" }, api, "http://127.0.0.1:1")).status, 403);
  assert.equal((await post({ action: "sites" }, api, "null")).status, 403);
  const { data: { selected: site, sites } } = await invoke({ action: "sites" });
  assert.equal(sites.length, 2);
  const other = sites.find(info => info.id !== site).id;
  const { data: list } = await invoke({ action: "list" });
  assert.equal(list.root, site);
  assert.ok(list.localReplica);
  assert.equal((await invoke({ action: "save", path: "example.md", text: "hidden" })).error, "blog_site_changed");
  assert.equal((await invoke({ action: "choose", site: list.folder })).error, "blog_site_changed");
  assert.equal((await invoke({ action: "gitPush", site })).error, "blog_invalid_request");
  assert.equal((await invoke({ action: "engineStart", site })).error, "blog_invalid_request");
  assert.equal((await post({ siteRoot: site, blog: { password: "test" } }, profile)).status, 400);
  assert.equal((await post({ siteRoot: site, wechat: { appSecret: "test" } }, profile)).status, 400);
  assert.equal((await post({ siteRoot: site, wechat: { author: "Fixture" } }, profile)).status, 200);
  const read = async id => (await fetch(base + profile + "?siteRoot=" + id)).json();
  assert.equal((await read(site)).wechat.author, "Fixture");
  assert.equal((await read(other)).wechat.author, "");
  assert.equal((await read(site)).wechat.appSecretSet, false);
  assert.equal((await fetch(base + "/__studio/image?site=" + site + "&name=/images/../secret.png")).status, 404);

  for (const entry of sites) {
    const site = entry.id;
    const call = async (action, fields) => invoke({ action, ...fields, site });
    const { data: { folder, collection } } = await call("choose");
    const upload = text => call("importImage", { collection, text });
    for (const fake of ["", "data:image/png;base64,AAAA", png.replace("png", "jpeg"), png.slice(0, 50)]) {
      assert.equal((await upload(fake)).error, "blog_image_invalid");
    }
    const bytes = Buffer.from(pixel, "base64");
    const url = "/uploads/" + digest(bytes) + ".png";
    assert.deepEqual(await upload(png), { data: url });
    assert.deepEqual(await upload(png), { data: url });
    const src = base + "/__studio/image?site=" + site + "&name=" + url;
    assert.deepEqual(Buffer.from(await (await fetch(src)).arrayBuffer()), bytes);
    const path = "new-picture.md";
    const text = "---\ntitle: Snapshot\nheroImage: " + url + "\n---\n![Sky](" + url + ")\n";
    assert.deepEqual(await call("save", { path, collection, text, expected: null }), { data: text });
    const { data: current } = await call("list");
    assert.equal(current.catalog[path].heroImage, url);
    const root = entry.framework === "astro" ? "public" : "static";
    assert.ok((await call("preview", { paths: [path] })).data.paths.includes("@asset/" + root + url));
    const stored = join(folder, root, url);
    writeFileSync(stored, "different");
    assert.equal((await upload(png)).error, "blog_file_changed");
    assert.equal(readFileSync(stored, "utf8"), "different");
  }
});

test("linked sites require explicit GitHub opt-in and never inherit a parent checkout or create a remote", async t => {
  const temp = mkdtempSync(join(tmpdir(), "blog-checkout-"));
  const dir = directory(join(temp, "site"));
  const home = join(temp, "state");
  let app;
  t.after(async () => { await app?.close(); rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); });
  seedSite(dir, { name: "Private", framework: "astro", starter: true });
  await assert.rejects(workspace({ home, githubSites: [dir] }), /blog_git_unavailable/);
  await initializeGit(dir, join(temp, "replica"));
  app = await workspace({ home, sites: [dir] });
  const local = await app.invoke({ action: "list" });
  assert.equal(local.gitAvailable, false);
  await assert.rejects(app.invoke({ action: "checkRemote", site: local.root, github: true }), /blog_git_unavailable/);
  await app.close();
  if (process.platform === "win32") {
    app = await workspace({ home, githubSites: [dir] });
    const linked = await app.invoke({ action: "list" });
    assert.equal(linked.github, true);
    assert.equal(linked.repository, null);
    assert.notEqual(linked.root, local.root);
    // There is deliberately no remote. Errors must occur before any transport call.
    await assert.rejects(app.invoke({ action: "checkRemote", site: linked.root }), /blog_git_remote/);
    await assert.rejects(app.invoke({ action: "releaseReview", site: linked.root }), /blog_git_remote/);
    assert.equal(await git(dir, ["remote"]), "");
  }
});

test("only explicit selection of the outer checkout enables Git for its astro-site", async t => {
  const temp = mkdtempSync(join(tmpdir(), "blog-nested-"));
  const dir = directory(join(temp, "checkout"));
  const nested = directory(join(dir, "astro-site"));
  const home = join(temp, "state");
  let app;
  t.after(async () => { await app?.close(); rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); });
  seedSite(nested, { name: "Nested", framework: "astro", starter: true });
  await initializeGit(dir, join(temp, "replica"));
  await assert.rejects(workspace({ home, githubSites: [nested] }), /blog_git_unavailable/);
  app = await workspace({ home, sites: [dir] });
  const local = await app.invoke({ action: "list" });
  assert.equal(local.gitAvailable, false);
  await app.close();
  if (process.platform === "win32") {
    app = await workspace({ home, githubSites: [dir] });
    const linked = await app.invoke({ action: "list" });
    assert.equal(linked.github, true);
    assert.equal(linked.folder, local.folder);
    assert.equal(linked.repository, null);
    assert.notEqual(linked.root, local.root);
    assert.deepEqual(linked.paths, local.paths);
    assert.equal(await git(dir, ["remote"]), "");
  }
});
