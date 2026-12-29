import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { incremental, recordBaseline } from "../deploy/astro-incremental.mjs";
import { git } from "../sync.mjs";

const post = "src/content/blog/one.md";
const target = "blog/article/index.html";
const template = "---\nslug: 'article'\ndraft: false\ntitle: Hello\n---\n";
const output = ["index.html", "blog/index.html", "blog/tag/tag/index.html", "blog/page/2/index.html",
  "rss.xml", "sitemap-index.xml", "sitemap-0.xml", "search-index.json", target, "_astro/style.css"];
function put(dir, path, text) {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

async function sample(t, edit = template + "after", extra = false) {
  const root = mkdtempSync(join(tmpdir(), "scope-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const pages = join(root, "prior"), dir = join(root, "astro-site"), dist = join(dir, "dist");
  const cached = join(pages, "dist");
  const commit = async text => {
    put(dir, post, text);
    await git(root, ["add", "astro-site"]);
    await git(root, ["commit", "-m", "edit"]);
    return git(root, ["rev-parse", "HEAD"]);
  };
  await git(root, ["init", "--initial-branch=main"]);
  const parent = await commit(template + "before");
  for (const path of [...output, "blog/other/index.html", "images/logo.png"]) put(cached, path, path);
  put(pages, "commit.txt", parent);
  put(cached, "search-index.json", JSON.stringify([{ slug: "article", body: "before" }]));
  await recordBaseline(pages, parent);
  if (extra) put(dir, "public/photo.jpg", "new photo");
  const sha = await commit(edit);
  const run = (overrides = {}) => incremental({ root, dir, pages, sha, prefix: "astro-site/",
    build: async slug => {
      assert.equal(slug, "article");
      assert.ok(existsSync(join(dist, "sitemap-0.xml")));
      for (const [path, text] of Object.entries({ ...Object.fromEntries(output.map(p => [p, p])),
        [target]: "new article", "search-index.json": JSON.stringify([{ slug: "article", body: "after" }]), ...overrides })) {
        if (text !== null) put(join(dir, "dist-inc"), path, text);
      }
    } });
  return { run, dir, dist, cached, pages };
}

test("body-only changes overlay scoped pages and preserve unrendered posts and assets", async t => {
  const { run, dist } = await sample(t);
  const result = await run({ "blog/tag/tag/index.html": "tag", "blog/page/2/index.html": "page", "rss.xml": "feed" });
  assert.deepEqual(result.changed.sort(), [target, "blog/tag/tag/index.html", "blog/page/2/index.html", "rss.xml", "search-index.json"].sort());
  for (const path of ["blog/other/index.html", "images/logo.png"])
    assert.equal(readFileSync(join(dist, path), "utf8"), path);
});

test("unrelated commits, metadata and mixed image edits require a complete build", async t => {
  const { run, pages } = await sample(t);
  put(pages, "commit.txt", "f".repeat(40));
  assert.equal(await run(), null);
  assert.equal(await (await sample(t, template.replace("Hello", "Changed") + "after")).run(), null);
  assert.equal(await (await sample(t, template + "after", true)).run(), null);
});

test("damaged baseline or an incomplete, stale or incompatible render cannot become dist", async t => {
  const broken = await sample(t);
  put(broken.cached, "images/logo.png", "truncated");
  assert.equal(await broken.run(), null);
  assert.equal(existsSync(broken.dist), false);
  for (const patch of [{ [target]: null }, { "rss.xml": null }, { "sitemap-0.xml": "lost urls" },
    { "search-index.json": "changed catalog" }, { "_astro/new.css": "x" }, { [target]: "ZICODE_INCREMENTAL_SKIP_PAGE" }]) {
    const { run, dist } = await sample(t);
    assert.equal(await run(patch), null);
    assert.equal(existsSync(dist), false);
  }
});
