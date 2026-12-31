import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// The dev host owns a fresh temporary directory. No user-provided site is accepted.
export function sampleSite(root, framework) {
  assert.deepEqual(readdirSync(root), []);
  const astro = framework === "astro";
  const posts = astro ? "src/content/blog" : "content/posts";
  const pub = astro ? "public" : "static";
  const template = astro ? "src/layouts/base.astro" : "layouts/base.html";
  const files = {};
  const img = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  for (const file of ["shared.png", "layout.png", "orphan.png"]) files[`${pub}/${file}`] = img;
  files[template] =
    `<img src="/layout.png">\n${astro ? "<img src={image}>" : '<img src="{{ .Params.image }}">'}\n`;
  files[astro ? "astro.config.mjs" : "hugo.toml"] = astro
    ? "export default {};\n"
    : 'title = "Offline test"\n';
  function add(path, title, fields, body) {
    files[`${posts}/${path}`] = [
      "---",
      `title: ${title}`,
      `${astro ? "pubDate" : "date"}: 2026-01-01`,
      ...fields,
      "---",
      body,
      "",
    ].join("\n");
  }
  add("guide/post.md", "StudioFixtureTarget", [], "# 标题\n## 二");
  add("other/post.md", "StudioFixtureOther", ["status: offline"], "# 标题");
  const tags = ["tags: [LegacyABC, KeepTag]", 'custom: "保留原始字段" # retained'];
  add(
    "guide/ref.md",
    "SelectedReference",
    tags,
    '[Chosen](./post.md?q=2#标题 "title")\n[Preserve](./post.md#二)\n[Other](../other/post.md#标题)',
  );
  add("unselected.md", "Untouched", tags, "[Unselected](./guide/post.md#标题)");
  add("anchor.md", "Anchor", [`${astro ? "permalink" : "url"}: /guide/reference.html`], "# 入门 指南");
  add("draft.md", "Draft", ["draft: true", "heroImage: /shared.png"], "draft fixture");
  add(
    "links.md",
    "ReviewArticle",
    ["heroImage: /shared.png"],
    [
      "[Valid](./anchor.md#入门-指南)",
      "[Absent](./void.md)",
      "[Draft](./draft.md)",
      "[Bad](./anchor.md#错误)",
      "[Custom](/guide/reference.html#入门-指南)",
      "[Offline](/other/post.md)",
      "[Encoded](/guide%2Fpost.md)",
      "[Outside](https://example.invalid/external)",
      "~~~md",
      "[Code](./ignored.md)",
      "![](example.png)",
      ' <img src="example.png">',
      "~~~",
    ].join("\n"),
  );
  add(
    "pictures.md",
    "ReviewPictures",
    [],
    [
      "![ok](/shared.png)",
      "![](/shared.png)",
      '<img src="/shared.png">',
      '<img alt="" src="/shared.png">',
      "~~~md",
      '<img src="ignored.png">',
      "![](ignored.png)",
      "~~~",
    ].join("\n"),
  );
  const route = `${astro ? "permalink: /" : "url: "}guide/start`;
  add("release.md", "PermalinkRelease", [`${route}/`, "lang: zh-CN"], "release");
  add("archive.md", "PermalinkArchive", [route, "language: zh_cn"], "archive");
  add("release.en.md", "PermalinkEnglish", [route, "locale: en"], "English");

  for (const [name, contents] of Object.entries(files)) {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents, { flag: "wx" });
  }

  // Compute the only three permitted UI changes independently of the production serializers.
  const ref = `${posts}/guide/ref.md`,
    pictures = `${posts}/pictures.md`,
    archive = `${posts}/archive.md`;
  files[ref] = files[ref]
    .replace("./post.md?q=2#标题", "/news/moved?q=2#标题")
    .replace("LegacyABC", '"CanonicalXYZ"');
  files[pictures] = files[pictures]
    .replace('<img src="/shared.png">', '<img alt="checked" src="/shared.png">')
    .replace("![](/shared.png)", "![caption](/shared.png)");
  return {
    verify() {
      const found = readdirSync(root, { recursive: true, withFileTypes: true }).filter(
        (file) => !file.isDirectory(),
      );
      assert.equal(found.length, Object.keys(files).length, "Unexpected files in the site");
      for (const [name, contents] of Object.entries(files)) {
        assert(
          readFileSync(join(root, name)).equals(Buffer.from(contents)),
          `Unexpected file bytes: ${name}`,
        );
      }
    },
    correctPermalink() {
      files[archive] = files[archive].replace("guide/start", "guide/archive");
      writeFileSync(join(root, archive), files[archive]);
    },
    changeArticleExternally() {
      const post = `${posts}/guide/post.md`;
      files[post] = files[post].replace("# 标题", "# Externally updated");
      writeFileSync(join(root, post), files[post]);
    },
    expectDraftCopy() {
      add("guide/副本.md", "StudioFixtureTarget", ["slug: 副本", "draft: true"], "My local edit");
    },
    renameArticleExternally() {
      const from = `${posts}/guide/post.md`, to = `${posts}/guide/moved.md`;
      renameSync(join(root, from), join(root, to));
      files[to] = files[from];
      delete files[from];
    },
    expectRecoveredCopy() {
      add("guide/recovered.md", "StudioFixtureTarget", ["slug: recovered", "draft: true"], "Unfinished edit");
    },
    moveGuideExternally() {
      renameSync(join(root, posts, "guide"), join(root, posts, "archive-guide"));
      const prefix = `${posts}/guide/`;
      for (const name of Object.keys(files).filter(name => name.startsWith(prefix))) {
        files[`${posts}/archive-guide/${name.slice(prefix.length)}`] = files[name];
        delete files[name];
      }
    },
    expectTopLevelCopy() {
      add("rescued.md", "StudioFixtureTarget", ["slug: rescued", "draft: true"], "Still editing");
    },
  };
}
