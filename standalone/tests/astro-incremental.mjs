import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { incremental, recordBaseline } from "../deploy/astro-incremental.mjs";
import { diagramEntry, diagramPlugin } from "../deploy/astro-client.mjs";
import { digest } from "../files.mjs";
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

test("unrelated commits, title edits and files outside allowed image directories require a complete build", async t => {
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

const mapXml = (...paths) => "<urlset>" + paths.map(path =>
  "<url><loc>https://blog.invalid/" + path + "/</loc></url>").join("") + "</urlset>";
const other = "blog/other/index.html";
const hero = "heroes/article-hero.png", thumb = "heroes/thumbs/article-hero-480.webp";
const wide = "heroes/featured/article-hero-960.webp";

async function catalogFixture(t, mode, override = {}) {
  const root = mkdtempSync(join(tmpdir(), "catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const dir = join(root, "site"), pages = join(root, "saved"), cached = join(pages, "dist");
  const dist = join(dir, "dist"), partial = join(dir, "dist-inc");
  const added = mode === "add", imageOnly = mode === "replace";
  const commit = async () => {
    await git(root, ["add", "site"]);
    await git(root, ["commit", "-m", "local"]);
    return git(root, ["rev-parse", "HEAD"]);
  };
  await git(root, ["init", "--initial-branch=main"]);
  put(dir, "scripts/optimize-blog-images.mjs", 'import {appendFileSync} from "node:fs"; appendFileSync("public/' + hero + '", "-optimized");');
  put(dir, "scripts/generate-hero-thumbs.mjs", 'import {readFileSync, mkdirSync, writeFileSync} from "node:fs";' +
    'for(const path of ' + JSON.stringify([thumb, wide]) + '){mkdirSync("public/"+path.split("/").slice(0,-1).join("/"),{recursive:true});' +
    'writeFileSync("public/"+path,readFileSync("public/' + hero + '"))}');
  const article = label => template.replace("title:", "category: [" + label + "]\ntags: [" + label + "]\ntitle:") + "text";
  const rows = [{ slug: "other" }], paths = ["blog/other", "blog/tag/old"];
  if (!added) {
    put(dir, post, article("old"));
    put(dir, "public/" + hero, "old");
    for (const path of [hero, thumb, wide, target]) put(cached, path, "old");
    rows.push({ slug: "article", category: "old" });
    paths.push("blog/article");
  }
  const parent = await commit();
  put(pages, "commit.txt", parent);
  const base = { "index.html": "home", "blog/index.html": "list", [other]: "other", "blog/tag/old/index.html": "old",
    "rss.xml": "rss", "sitemap-index.xml": "index", "sitemap-0.xml": mapXml(...paths), "search-index.json": JSON.stringify(rows) };
  for (const [path, data] of Object.entries(base)) put(cached, path, data);
  await recordBaseline(pages, parent);
  if (!imageOnly) put(dir, post, article("new"));
  if (mode !== "move") put(dir, "public/" + hero, "new");
  const sha = await commit();
  let selected;
  const result = await incremental({ dir, root, prefix: "site/", pages, sha, build: async slugs => {
    selected = slugs;
    if (mode === "failed-render") throw Error("render interrupted");
    if (mode === "unexpected") put(dist, "index.html", "wrong output");
    const out = imageOnly ? { ...base } : { ...base, [target]: "updated", [other]: "recommendations",
      "blog/tag/new/index.html": "new", "rss.xml": "https://blog.invalid/blog/article/",
      "sitemap-0.xml": mapXml("blog/other", "blog/article", "blog/tag/new", ...(added ? ["blog/tag/old"] : [])),
      "search-index.json": JSON.stringify([{ slug: "article", category: "new" }, rows[0]]) };
    if (!added) delete out["blog/tag/old/index.html"];
    if (imageOnly) delete out[other];
    for (const [path, data] of Object.entries({ ...out, ...override })) if (data !== null) put(partial, path, data);
  } });
  return { result, selected, dist, dir };
}

test("new post refreshes shared recommendations, search, sitemap, feed and its own optimized images", async t => {
  const { result, selected, dist, dir } = await catalogFixture(t, "add");
  assert.equal(selected, "other,article");
  assert.ok(result.changed.includes(target));
  assert.equal(readFileSync(join(dist, other), "utf8"), "recommendations");
  assert.equal(readFileSync(join(dir, "public", hero), "utf8"), "new");
  for (const path of [hero, thumb, wide]) assert.equal(readFileSync(join(dist, path), "utf8"), "new-optimized");
});

test("taxonomy edits retire obsolete lists and preserve unrelated images", async t => {
  const { result, dist } = await catalogFixture(t, "move");
  assert.deepEqual(result.removed, ["blog/tag/old/index.html"]);
  assert.equal(existsSync(join(dist, result.removed[0])), false);
  assert.equal(readFileSync(join(dist, "blog/tag/new/index.html"), "utf8"), "new");
  assert.equal(readFileSync(join(dist, hero), "utf8"), "old");
});

test("image-only replacement updates both variants without changing article pages", async t => {
  const { result, selected, dist } = await catalogFixture(t, "replace");
  assert.equal(selected, "");
  assert.deepEqual(result.changed.sort(), [hero, thumb, wide].sort());
  assert.equal(readFileSync(join(dist, target), "utf8"), "old");
});

test("incomplete catalog or a new post missing from RSS cannot replace dist", async t => {
  for (const override of [{ [other]: null }, { "rss.xml": "stale" }, { "sitemap-0.xml": mapXml("blog/other") }]) {
    const { result, dist } = await catalogFixture(t, "add", override);
    assert.equal(result, null);
    assert.equal(existsSync(dist), false);
  }
});

test("a catalog builder writing the wrong output directory never leaves a publishable tree", async t => {
  const { result, dist } = await catalogFixture(t, "unexpected");
  assert.equal(result, null);
  assert.equal(existsSync(dist), false);
});

test("a retired tag still present in the generated sitemap requires a full build", async t => {
  const { result, dist } = await catalogFixture(t, "move", {
    "sitemap-0.xml": mapXml("blog/other", "blog/article", "blog/tag/new", "blog/tag/old"),
  });
  assert.equal(result, null);
  assert.equal(existsSync(dist), false);
});

test("only a verified standalone Mermaid loader can reuse the parent client entry", t => {
  const root = mkdtempSync(join(tmpdir(), "diagram-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = "_astro/BlogPost.astro_astro_type_script_index_3_lang.ab-c.js";
  const code = 'import "./preload-helper.abc.js"; import("./mermaid.core.xyz.js");';
  put(root, path, code);
  const file = { path, sha256: digest(code) };
  const files = [file, { path: "_astro/preload-helper.abc.js" }, { path: "_astro/mermaid.core.xyz.js" }];
  assert.equal(diagramEntry(root, files.slice(0, 2)), undefined);
  assert.equal(diagramEntry(root, [...files, file]), undefined);
  assert.equal(diagramEntry(root, files), file);
  put(root, path, "changed");
  assert.throws(() => diagramEntry(root, files));
  assert.throws(() => diagramPlugin(file, "changed"));
  const plugin = diagramPlugin(file, code);
  assert.equal(plugin.applyToEnvironment({ name: "prerender" }), false);
  const from = "/site/src/layouts/BlogPost.astro?astro&type=script&index=3&lang.ts";
  assert.equal(plugin.resolveDynamicImport("mermaid", "/other.ts"), undefined);
  assert.equal(plugin.resolveDynamicImport("other", from), undefined);
  assert.equal(plugin.resolveDynamicImport("mermaid", from).external, true);
  const chunk = { type: "chunk", fileName: "new.js", isEntry: true, facadeModuleId: from,
    imports: [], dynamicImports: ["mermaid"] };
  const generate = plugin.generateBundle.handler;
  assert.throws(() => generate({}, {}));
  assert.throws(() => generate({}, { "new.js": { ...chunk, imports: ["other.js"] } }));
  assert.throws(() => generate({}, { "new.js": chunk, "other.js": {
    type: "chunk", imports: ["new.js"], dynamicImports: [],
  } }));
  const bundle = { "new.js": chunk };
  generate({}, bundle);
  assert.deepEqual(Object.keys(bundle), [path]);
  assert.equal(bundle[path].code, code);
});

test("a failed render waits for the isolated image optimizer before fallback", async t => {
  const { result, dist, dir } = await catalogFixture(t, "failed-render");
  assert.equal(result, null);
  assert.equal(existsSync(dist), false);
  const scratch = readdirSync(dir).find(path => path.startsWith(".image-delta-"));
  assert.equal(readFileSync(join(dir, scratch, "public", wide), "utf8"), "new-optimized");
});
