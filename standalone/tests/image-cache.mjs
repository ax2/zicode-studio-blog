import { strict as assert } from "node:assert";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { imageInputs, restoreImages, saveImages } from "../deploy/image-cache.mjs";

const hero = "public/heroes/a.png";
const small = "public/heroes/thumbs/a-480.webp";
const large = "public/heroes/featured/a-960.webp";
const body = "public/images/b.png";
const state = ".cache/image-optimize-state.json";

function put(dir, path, data) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), data);
}
const text = (dir, path) => readFileSync(join(dir, path), "utf8");

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "image-cache-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cache = join(root, "blobs");
  function checkout(name) {
    const dir = join(root, name);
    for (const file of ["package.json", "package-lock.json", "scripts/optimize-blog-images.mjs",
      "scripts/generate-hero-thumbs.mjs", hero, small, body, "src/content/blog/a.md"]) put(dir, file, "original");
    return dir;
  }
  const dir = checkout("cold");
  const inputs = await imageInputs(dir);
  assert.equal(await restoreImages(dir, cache, inputs), 0);
  put(dir, hero, "optimized");
  put(dir, large, "generated");
  put(dir, state, JSON.stringify({ assets: { "/heroes/a.png": {}, "/images/b.png": {} } }));
  assert.equal(await saveImages(dir, cache, inputs), 2);
  return { checkout, cache };
}

test("text-only push restores optimized bytes and variants with local fingerprints, never HTML", async t => {
  const { checkout, cache } = await fixture(t);
  const dir = checkout("new");
  put(dir, "src/content/blog/a.md", "new article");
  const inputs = await imageInputs(dir);
  assert.equal(await restoreImages(dir, cache, inputs), 2);
  assert.equal(text(dir, hero), "optimized");
  assert.equal(text(dir, large), "generated");
  assert.equal(text(dir, small), "original");
  const info = lstatSync(join(dir, hero));
  assert.deepEqual(JSON.parse(text(dir, state)).assets["/heroes/a.png"],
    { size: info.size, mtimeMs: Math.round(info.mtimeMs) });
  assert.ok(lstatSync(join(dir, small)).mtimeMs >= info.mtimeMs);
  assert.equal(existsSync(join(dir, "dist")), false);
  await assert.rejects(restoreImages(dir, cache, inputs), /fresh/);
});

test("same-size replacement, new variants and tool changes invalidate the right images", async t => {
  const { checkout, cache } = await fixture(t);
  for (const [i, path] of [hero, small, "package-lock.json", "scripts/optimize-blog-images.mjs"].entries()) {
    const dir = checkout("change-" + i);
    put(dir, path, "replaced");
    assert.equal(await restoreImages(dir, cache, await imageInputs(dir)), i < 2 ? 1 : 0);
    assert.equal(text(dir, path), "replaced");
    assert.equal(existsSync(join(dir, large)), false);
    assert.ok(lstatSync(join(dir, small)).mtimeMs < lstatSync(join(dir, hero)).mtimeMs);
  }
  const dir = checkout("deleted");
  rmSync(join(dir, hero));
  assert.equal(await restoreImages(dir, cache, await imageInputs(dir)), 1);
  assert.equal(existsSync(join(dir, hero)), false);
});

test("damaged blobs cannot partially replace a hero and a broken index falls back to a cold build", async t => {
  const { checkout, cache } = await fixture(t);
  const dir = checkout("dirty");
  const inputs = await imageInputs(dir);
  const group = inputs.groups.find(g => g.path === "heroes/a.png");
  const ids = JSON.parse(text(cache, "index.json")).entries[group.input];
  put(cache, ids[2], "bad");
  assert.equal(await restoreImages(dir, cache, inputs), 1);
  assert.equal(text(dir, hero), "original");
  assert.equal(existsSync(join(dir, large)), false);
  put(cache, "index.json", "{");
  const fresh = checkout("fallback");
  assert.equal(await restoreImages(fresh, cache, await imageInputs(fresh)), 0);
  assert.equal(existsSync(join(fresh, state)), false);
});
