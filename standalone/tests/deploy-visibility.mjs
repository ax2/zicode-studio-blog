import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { directory, writeNew } from "../files.mjs";
import { hiddenPaths } from "../deploy/article-scope.mjs";
import { releaseSnapshot } from "../deploy/manifest.mjs";

async function snapshot(t, catalog, files, used = {}) {
  const dir = mkdtempSync(join(tmpdir(), "blog-visibility-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const output = directory(join(dir, "dist"));
  for (const [path, text] of Object.entries(files)) writeNew(output, path, text);
  const list = { framework: "astro", collection: "src/content/blog", paths: Object.keys(catalog), catalog };
  const worker = { call: async message => message.action === "list" ? list : { used, unused: [] } };
  const result = await releaseSnapshot({ dir, worker, ...list }, { external: true }, { channel: "visibility" });
  return { paths: result.manifest.files.map(f => f.path), counts: result.articles.counts, flagged: result.flagged.sort() };
}

test("a draft cannot remove an image explicitly used by a public article or expose its other media", async t => {
  const heroImage = "/heroes/hidden-hero.jpg";
  const { paths } = await snapshot(t, {
    "main.md": { heroImage },
    "hidden.md": { heroImage, tags: ["私密"] },
  }, {
    "index.html": "home", "blog/main/index.html": "main", "blog/hidden/index.html": "secret",
    "heroes/hidden-hero.jpg": "cover", "heroes/hidden-hero.png": "unpublished variant",
    "heroes/thumbs/hidden-hero-480.webp": "small", "heroes/featured/hidden-hero-960.webp": "large",
    "images/hidden/both.webp": "both", "images/hidden/private.webp": "draft only",
    "images/hidden/extra.png": "unreferenced", "images/unrelated.png": "draft only",
  }, {
    "public/images/hidden/both.webp": ["src/content/blog/main.md:15", "src/content/blog/hidden.md:12"],
    "public/images/hidden/private.webp": ["src/content/blog/hidden.md:16"],
    "public/images/unrelated.png": ["src/content/blog/hidden.md:17", "public/cache.json:4"],
  });
  assert.deepEqual(paths, ["blog/main/index.html", "heroes/featured/hidden-hero-960.webp", "heroes/hidden-hero.jpg",
    "heroes/thumbs/hidden-hero-480.webp", "images/hidden/both.webp", "index.html"]);
});

test("localized draft routes are excluded even when their slug and assets match a published primary page", async t => {
  const data = { urlSlug: "joined", heroImage: "/heroes/joined-hero.png" };
  const { paths, counts, flagged } = await snapshot(t, {
    "primary.md": { ...data, lang: "zh" },
    "en/translation.en.md": { ...data, lang: "en", draft: true },
  }, {
    "index.html": '<a href="/blog/joined/">published</a>', "blog/joined/index.html": "main",
    "en/blog/joined/index.html": "draft", "en/blog/joined.html": "draft",
    "blog/en/translation.en/index.html": "stale draft", "heroes/joined-hero.png": "cover",
    "images/joined/diagram.jpg": "both", "images/joined/stale.jpg": "draft only",
    "rss.xml": "<link>https://site.invalid/en/blog/joined</link>",
    "search.json": JSON.stringify("/en/blog/joined/").replaceAll("/", "\\/"),
    "archive.html": " ".repeat(65532) + '<a href="/en/blog/joined/">draft link</a>',
  }, {
    "public/images/joined/diagram.jpg": ["src/content/blog/primary.md:8", "src/content/blog/en/translation.en.md:3"],
  });
  assert.deepEqual(counts, { included: 1, hidden: 1, missing: 0, review: 0 });
  assert.deepEqual(paths, ["archive.html", "blog/joined/index.html", "heroes/joined-hero.png",
    "images/joined/diagram.jpg", "index.html", "rss.xml", "search.json"]);
  assert.deepEqual(flagged, ["archive.html", "rss.xml", "search.json"]);
});

test("a public translation does not make a hidden primary page public or trigger a false aggregate alarm", async t => {
  const { counts, paths, flagged } = await snapshot(t, {
    "main.md": { urlSlug: "same", draft: true },
    "fr/translated.fr.md": { lang: "fr", urlSlug: "same" },
  }, {
    "blog/same/index.html": "draft", "fr/blog/same/index.html": "published",
    "index.html": '<a href="/fr/blog/same/">french</a>', "feed.xml": "<link>https://site.invalid/blog/same/</link>",
    "both.html": '<a href="/fr/blog/same/">yes</a><a href="/blog/same/">no</a>',
  });
  assert.deepEqual(counts, { included: 1, hidden: 1, missing: 0, review: 0 });
  assert.deepEqual(paths, ["both.html", "feed.xml", "fr/blog/same/index.html", "index.html"]);
  assert.deepEqual(flagged, ["both.html", "feed.xml"]);
});

test("same-language conflicts, explicit hidden URLs and private assets fail closed", async t => {
  const { counts, paths, flagged } = await snapshot(t, {
    "primary.md": { urlSlug: "shared", heroImage: "/blog/shared/index.html" },
    "draft.md": { urlSlug: "shared", draft: true },
    "en/other.en.md": { lang: "en", urlSlug: "alternate", offline: true, customUrl: "/vault/" },
  }, {
    "index.html": '<a href="/blog/shared/">conflict</a>', "blog/shared/index.html": "ambiguous",
    "vault/index.html": "custom draft", "vault/pic.png": "custom", "blog/alternate/index.html": "stale draft",
    "en/blog/alternate/index.html": "draft", "blog/another/index.html": "keep",
  }, { "public/vault/pic.png": ["src/content/blog/primary.md:11"] });
  assert.deepEqual(counts, { included: 0, hidden: 2, missing: 1, review: 0 });
  assert.deepEqual(paths, ["blog/another/index.html", "index.html"]);
  assert.deepEqual(flagged, ["index.html"]);
});

test("unconfirmed locales never free the original route, or a case-mismatched private image", async t => {
  const { paths, flagged } = await snapshot(t, {
    "main.md": { heroImage: "/heroes/cover.png" },
    "en/older.en.md": { urlSlug: "older", draft: true, heroImage: "/heroes/COVER.png" },
    "root.md": { lang: "de", draft: true },
  }, {
    "index.html": "home", "blog/main/index.html": "main", "heroes/COVER.png": "unpublished image",
    "blog/older/index.html": "old", "en/blog/older/index.html": "draft", "blog/root/index.html": "draft",
    "de/blog/root/index.html": "draft", "search.json": '"/en/blog/older/"', "rss.xml": "/de/blog/root/",
  });
  assert.deepEqual(paths, ["blog/main/index.html", "index.html", "rss.xml", "search.json"]);
  assert.deepEqual(flagged, ["rss.xml", "search.json"]);
});

test("streaming aggregate checks keep public translations distinct at every chunk boundary", () => {
  const catalog = { "main.md": { draft: true }, "fr/main.fr.md": { lang: "fr", urlSlug: "main" } };
  const scope = hiddenPaths({ framework: "astro", collection: "src/content/blog", paths: Object.keys(catalog), catalog },
    { used: {}, unused: [] });
  for (const [path, expected] of [["/fr/blog/main/", false], ["/blog/main/", true]]) {
    const text = JSON.stringify(path).replaceAll("/", "\\/") + " ".repeat(100);
    for (let i = 1; i < text.length; i++) {
      const check = scope.check("index.json");
      assert.equal(check(text.slice(0, i)) || check(text.slice(i)), expected, "split at " + i);
    }
  }
});
