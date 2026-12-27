import assert from "node:assert/strict";
import { linkSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { digest, directory } from "../files.mjs";
import { hiddenPaths } from "../deploy/article-scope.mjs";
import { managedInput } from "../manage/delivery.mjs";
import { applyStats } from "../manage/catalog.mjs";
import { destination, parseSettings, serialize, settingsPath, tagAliasesPath, validate } from "../manage/rules.mjs";
import { siteManager } from "../manage/settings.mjs";

const origin = "https://journal.example";
const config = () => ({
  version: 1, columns: [],
  placements: { hero: "", featured: [], pinned: [], hidden: [], related: [], popular: [], popularHidden: [],
    latestLimit: 8, popularLimit: 5, archive: [] },
  topics: [], categories: [], tags: [], pages: [], menu: { header: [], footer: [] },
  seo: { siteTitle: "Journal", description: "Example", author: "", summary: "", llms: true, rules: [] },
});
const post = (title, fields) => ({ title, pubDate: "2021-01-01", tags: [], description: "Example", ...fields });
const col = { name: "Series", description: "", home: true, menu: true, posts: ["public"] };
const tag = { name: "Tools", sources: ["AI", "ai"], description: "", featured: false, hidden: false, posts: [] };

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "blog-settings-")));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const dir = directory(join(root, "site"));
  const data = directory(join(root, "profile"));
  const file = join(dir, settingsPath);
  directory(dirname(file));
  writeFileSync(file, serialize(config()));
  writeFileSync(join(dir, "astro.config.mjs"), "  site: 'https://journal.example',\nthrow Error('must not run')");
  const catalog = {
    "other.md": post("Other"), "original.md": post("Public", { urlSlug: "public", column: "Series" }),
    "draft.md": post("Draft", { draft: true }), "scheduled.md": post("Later", { pubDate: "2999-10-10" }),
    "private.md": post("Private", { tags: ["私密"] }), "hidden.md": post("Hidden", { offline: true }),
  };
  const list = { framework: "astro", collection: "src/content/blog", catalog, paths: Object.keys(catalog) };
  const site = { dir, data, framework: list.framework, collection: list.collection, worker: { call: async () => list } };
  let now = Date.now();
  const manager = siteManager(site, () => now);
  const review = (value, expected = digest(readFileSync(file))) => manager.review({ text: serialize(value), expected });
  const save = (result, expected = digest(readFileSync(file)), approved = true) =>
    manager.save({ expected, approved, confirmationId: result.confirmationId });
  return { manager, site, catalog, list, file, review, save, expire() { now += 600001; } };
}

test("the opt-in adapter reads only public posts and never executes the site's config", async t => {
  const { manager, site } = fixture(t);
  const data = await manager.describe();
  assert.equal(data.origin, origin);
  assert.equal(data.excluded, 4);
  assert.deepEqual(data.posts.map(p => p.slug), ["other", "public"]);
  assert.equal(data.posts[1].column, "Series");
  assert.equal(manager.summary().homepagePicks, false);
  assert.equal(data.remote, undefined);
  assert.throws(() => manager.remoteReview({ expected: data.hash }), /settings_remote/);
  await assert.rejects(manager.stats(), /settings_stats/);
  assert.deepEqual(siteManager({ ...site, framework: "hugo" }).summary(), {});
});

test("an explicit alias catalog preserves raw article labels and invalidates stale reviews and builds", async t => {
  const { site, file, catalog, manager, review, save } = fixture(t);
  const path = join(site.dir, tagAliasesPath);
  const group = { name: "App", slug: "App", aliases: ["App", "app"] };
  catalog["other.md"].tags = ["app", "APP"];
  const prepared = await review({ ...config(), tags: [tag] });
  assert.ok(prepared.confirmationId);
  const bytes = serialize([group]);
  writeFileSync(path, bytes);
  await assert.rejects(save(prepared), /settings_changed/);
  const data = await manager.describe();
  assert.deepEqual(data.tagAliases, [{ name: "App", slug: "App" }]);
  assert.deepEqual(data.posts.find(p => p.slug === "other").tags, ["app", "APP"]);
  const next = await review({ ...config(), tags: [tag] });
  const stamp = join(directory(join(site.dir, ".astro")), "studio-site-build.json");
  const metadata = { format: 1, complete: true, settings: digest(readFileSync(file)), files: {} };
  const read = () => managedInput(site, true, [], "input", () => false);
  writeFileSync(stamp, JSON.stringify(metadata));
  assert.throws(read, /settings_stale/);
  writeFileSync(stamp, JSON.stringify({ ...metadata, tagAliases: digest(bytes) }));
  assert.equal(typeof read(), "string");
  writeFileSync(path, serialize([{ ...group, slug: "app" }]));
  assert.throws(read, /settings_stale/);
  await assert.rejects(save(next), /settings_changed/);
  assert.equal(readFileSync(file, "utf8"), serialize(config()));
});

test("invalid, ambiguous, oversized or linked alias data cannot silently redefine published groups", async t => {
  const { site, manager } = fixture(t);
  const path = join(site.dir, tagAliasesPath);
  const group = { name: "Term", slug: "term", aliases: ["Term", "term"] };
  for (const input of [[group, group], [{ ...group, slug: "name" }], [{ ...group, slug: "../term" }],
    [{ ...group, aliases: ["Term", "unrelated"] }], [{ ...group, aliases: ["term"] }],
    [{ ...group, aliases: ["Term", "Term"] }], [{ ...group, run: "code" }], "import('other')", null]) {
    writeFileSync(path, serialize(input));
    await assert.rejects(manager.describe(), /settings_aliases/);
  }
  writeFileSync(path, " ".repeat(256 * 1024) + "[]");
  await assert.rejects(manager.describe(), /settings_aliases/);
  writeFileSync(path, serialize([group]));
  linkSync(path, join(site.dir, "alias-copy.json"));
  await assert.rejects(manager.describe(), /settings_aliases/);
});

test("review rejects hidden, stale and conflicting placements, invalid column membership and duplicated names", async t => {
  const { review } = fixture(t);
  const value = config();
  value.placements.hero = "draft";
  value.placements.popular = ["other"];
  value.placements.popularHidden = ["other"];
  value.placements.archive = Array(19).fill("private");
  value.placements.popularTagLimit = 31;
  value.placements.popularCategoryLimit = -1;
  value.columns = [{ ...col, posts: ["other"] }, { ...col, name: "Unknown", posts: [] }];
  value.tags = [{ ...tag, excludePopular: true, featured: true }, { ...tag, name: "tools" }];
  const result = await review(value);
  const codes = new Set(result.health.errors.map(e => e.code));
  for (const code of ["missingPost", "conflict", "duplicate", "archiveLimit", "termLimit", "outsideColumn",
    "missingColumn", "popularConflict", "alias"]) assert.equal(codes.has(code), true, code);
  assert.equal(result.confirmationId, undefined);
});

test("column-only reviews persist, create a reversible history and consume approval just once", async t => {
  const { manager, review, save, file } = fixture(t);
  const original = await manager.describe();
  const next = { ...original.value, columns: [col] };
  const prepared = await review(next);
  assert.deepEqual(prepared.sections, ["columns"]);
  assert.equal(readFileSync(file, "utf8"), serialize(original.value));
  const saved = await save(prepared);
  assert.deepEqual(saved.value, next);
  assert.equal(saved.history[0].hash, original.hash);
  await assert.rejects(save(prepared, original.hash), /settings_changed/);
  const previous = manager.revision({ expected: saved.hash, path: saved.history[0].id });
  assert.deepEqual(previous, original.value);
  assert.equal((await save(await review(previous))).hash, original.hash);
  assert.throws(() => manager.revision({ expected: original.hash, path: "../file" }), /settings_changed/);
  assert.equal((await review(previous)).confirmationId, undefined);
});

test("catalog drift, a concurrent edit, elapsed time, missing consent or a write lock all prevent replacement", async t => {
  const { catalog, file, review, save, expire } = fixture(t);
  const updated = { ...config(), tags: [tag] };
  let prepared = await review(updated);
  assert(prepared.confirmationId);
  catalog["original.md"].title = "Renamed";
  await assert.rejects(save(prepared), /settings_changed/);
  prepared = await review(updated);
  expire();
  await assert.rejects(save(prepared), /settings_changed/);
  prepared = await review(updated);
  await assert.rejects(save(prepared, undefined, false), /settings_changed/);
  await assert.rejects(save(prepared), /settings_changed/);
  const old = digest(readFileSync(file));
  prepared = await review(updated);
  writeFileSync(file, serialize(config()) + "\n");
  await assert.rejects(save(prepared, old), /settings_changed/);
  writeFileSync(join(dirname(file), ".studio-site.lock"), "unrelated");
  await assert.rejects(save(await review(updated)), /settings_busy/);
  assert.equal(readFileSync(file, "utf8"), serialize(config()) + "\n");
});

test("hash-verified history stays bounded, unrelated records survive, tampered copies cannot restore", async t => {
  const { site, review, save, manager } = fixture(t);
  const root = directory(join(site.data, "site-history"));
  writeFileSync(join(root, "unrelated"), "untouched");
  let data;
  for (let n = 9; n <= 22; n++) {
    const value = config();
    value.placements.latestLimit = n;
    data = await save(await review(value));
  }
  assert.equal(data.history.length, 10);
  assert.equal(readFileSync(join(root, "unrelated"), "utf8"), "untouched");
  const path = data.history[0].id;
  writeFileSync(join(root, path), "{}");
  assert.throws(() => manager.revision({ path, expected: data.hash }), /settings_changed/);
});

test("settings reject hard links, foreign keys, oversized input, malformed optionals and unsafe routes", async t => {
  const { manager, file } = fixture(t);
  linkSync(file, join(dirname(file), "copy"));
  await assert.rejects(manager.describe(), /settings_invalid/);
  for (const patch of [{ version: 2 }, { script: "x" }, { columns: null }, { tags: [{ ...tag, excludePopular: "yes" }] },
    { placements: { ...config().placements, popularTagLimit: 2.5 } }]) {
    assert.throws(() => parseSettings(serialize({ ...config(), ...patch })), /settings_invalid/);
  }
  assert.throws(() => parseSettings(" ".repeat(2097153)), /settings_invalid/);
  for (const link of ["/%2e%2e/a", "//elsewhere", "/blog/%2fpage", "https://user@example.com", "javascript:alert(1)",
    "/private/a", "/.config", "/%252e", "/a\\b"]) assert.equal(destination(link, origin), null, link);
  const value = config();
  value.placements.promotion = { title: "", href: "", name: "", label: "", description: "", hidden: true };
  assert.equal(validate(parseSettings(serialize(value)), [], origin).length, 0);
  value.placements.promotion.hidden = false;
  assert(validate(value, [], origin).some(item => item.code === "link"));
});

test("deleted menu destinations block a save and live statistics distinguish zero, unknown and other public URLs", async t => {
  const { review } = fixture(t);
  const value = config();
  value.pages.push({ slug: "about", title: "About", description: "", body: "", hidden: true, noindex: false });
  value.menu.header.push({ href: "/about/#team", label: "About", hidden: false });
  const checked = await review(value);
  assert(checked.health.errors.some(issue => issue.code === "removed"));
  const stats = applyStats([{ slug: "a" }, { slug: "b" }], { posts: { a: 0, b: -1, c: 8, d: "9" } });
  assert.deepEqual({ ...stats.views }, { a: 0 });
  assert.deepEqual(stats.otherSlugs, ["c"]);
  assert.equal(stats.extra, 1);
});

test("a managed delivery needs an exact completed build and checks the machine-readable guide for excluded links", t => {
  const { list, site, file } = fixture(t);
  const { check } = hiddenPaths(list, { used: {}, unused: [] });
  const inspect = check("llms.txt");
  inspect("[Test](https://journal.example/blog/dra");
  assert.equal(inspect("ft/)"), true);
  const files = [{ path: "index.html", sha256: digest("public") }];
  const stamp = join(directory(join(site.dir, ".astro")), "studio-site-build.json");
  const read = () => managedInput(site, true, files, "proof", () => false);
  assert.throws(read, /settings_stale/);
  const data = { format: 1, complete: true, settings: digest(readFileSync(file)), files: { "index.html": files[0].sha256 } };
  writeFileSync(stamp, JSON.stringify(data));
  assert.notEqual(read(), "proof");
  files[0].sha256 = digest("modified");
  assert.throws(read, /settings_stale/);
  files[0].sha256 = data.files["index.html"];
  writeFileSync(file, serialize(config()) + " ");
  assert.throws(read, /settings_stale/);
});
