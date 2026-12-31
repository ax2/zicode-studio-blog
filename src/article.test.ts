import { expect, it, vi } from "vitest";
import { blankArticle, homepagePicks, readArticle, writeArticle } from "./article";

it("changes just the image and body without normalizing YAML lists or dropping concurrent text edits", () => {
  const source = "---\r\ntitle: Tree\r\npubDate: 2026-03-01\r\ntags: ['a', 'b']\r\nheroImage: \"old.png\" # credit\r\n---\r\nBody";
  const { article } = readArticle(source, "tree.md");
  const next = { ...article, heroImage: "/uploads/new.png", body: "Lake" };
  expect(writeArticle(source, "tree.md", next)).toBe(source.replace("old.png", next.heroImage).replace("Body", next.body));
  const both = writeArticle(source, "tree.md", { ...next, title: "Sky" });
  expect(readArticle(both, "tree.md").article).toMatchObject({ title: "Sky", heroImage: next.heroImage });
});

it("edits a cover without rewriting unrelated fields or an untouched structured cover", () => {
  const source = "---\ntitle: Tree\npubDate: 2026-03-01\nheroImage: {src: forest.png}\ncustom: keep\n---\nBody";
  const { article } = readArticle(source, "tree.md");
  expect(writeArticle(source, "tree.md", article)).toBe(source);
  const updated = writeArticle(source, "tree.md", { ...article, heroImage: "/uploads/new.png" });
  expect(updated).toContain("custom: keep");
  expect(readArticle(updated, "tree.md").article.heroImage).toBe("/uploads/new.png");
  expect(writeArticle(updated, "tree.md", { ...article, heroImage: "" })).not.toContain("heroImage:");
});

it.each([
  ["Asia/Shanghai", "2026-12-31T16:30:00Z", "2027-01-01"],
  ["America/Los_Angeles", "2027-01-01T02:00:00Z", "2026-12-31"],
])("uses the writer's local publication date in %s", (zone, instant, expected) => {
  vi.stubEnv("TZ", zone);
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(instant));
    expect(blankArticle("astro").pubDate).toBe(expected);
    expect(blankArticle("hugo").pubDate).toBe(expected);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});

it.each(["astro", "hugo"] as const)("checks the entered %s calendar date before applying timezone offsets", framework => {
  const sample = { ...blankArticle(framework), title: "Test", slug: "test" };
  const save = (pubDate: string) => writeArticle(null, "test.md", { ...sample, pubDate }, framework);
  for (const invalid of ["2026-02-29", "2100-02-29", "2026-04-31T23:00:00-08:00", "2026/2/29", "not a date"]) {
    expect(() => save(invalid)).toThrow("Invalid publication date");
  }
  for (const valid of ["2000-02-29", "2028-02-29T00:30:00+08:00", "2026-12-31T23:30:00-08:00"]) {
    const original = save(valid);
    const { article } = readArticle(original, "test.md", framework);
    expect(article.pubDate).toBe(valid);
    expect(writeArticle(original, "test.md", { ...article, body: "Edited" }, framework)).toBe(original + "Edited");
  }
  if (framework === "hugo") expect(save("")).not.toMatch(/^date:/m);
});

it("preserves a legacy date on body edits and validates any replacement", () => {
  const original = "---\ntitle: Legacy\npubDate: 2026-02-29 # imported\n---\nBody";
  const { article } = readArticle(original, "legacy.md");
  expect(writeArticle(original, "legacy.md", { ...article, body: "Update" })).toBe(original.replace("Body", "Update"));
  expect(() => writeArticle(original, "legacy.md", { ...article, pubDate: "2026-04-31" })).toThrow("Invalid publication date");
  expect(writeArticle(original, "legacy.md", { ...article, pubDate: "2026-02-28" })).toContain("2026-02-28 # imported");
});

const source =
  "---\r\ntitle: '示例' # 保留注释\r\nslug: test\r\nurlSlug: override\r\npubDate: 2024-01-01\r\ncategory: 分类\r\ncustom:\r\n  keep: true\r\n---\r\n正文\r\n---\r\n";
it("preserves untouched frontmatter byte-for-byte during a body edit", () => {
  const { article, urlSlug } = readArticle(source, "test.mdx");
  expect(urlSlug).toBe("override");
  expect(writeArticle(source, "test.mdx", { ...article, body: "new\nbody\n" })).toBe(
    source.replace("正文\r\n---", "new\r\nbody"),
  );
});
it("retains unfamiliar metadata and comments when editing taxonomy", () => {
  const { article } = readArticle(source, "test.mdx");
  const updated = writeArticle(source, "test.mdx", {
    ...article,
    category: ["一", "二"],
    tags: ["标签"],
  });
  expect(updated).toContain("keep: true");
  expect(updated).toContain("# 保留注释");
  expect(readArticle(updated, "test.mdx").article.category).toEqual(["一", "二"]);
});
it("creates a Chinese article with the fields required by the Astro site", () => {
  const article = {
    ...blankArticle(),
    title: "示例",
    slug: "sample",
    description: "简介",
    body: "# 正文",
  };
  expect(readArticle(writeArticle(null, "sample.md", article), "sample.md").article).toEqual(
    article,
  );
});
it("updates literal homepage picks without evaluating or rewriting other source", () => {
  const raw =
    "// list\r\nexport const HOME_PICKS: string[] = [\r\n\t// note\r\n\t'alpha',\r\n];\r\n";
  const added = homepagePicks(raw).toggle("beta");
  expect(homepagePicks(added).slugs).toEqual(["beta", "alpha"]);
  expect(homepagePicks(added).toggle("beta")).toBe(raw);
  expect(() => homepagePicks(raw.replace("'alpha'", "getSlug()"))).toThrow();
});

it("preserves Hugo YAML metadata and writes Hugo taxonomy fields", () => {
  const source =
    "\uFEFF---\r\ntitle: Hugo guide\r\n# Keep this comment\r\ncategories: [Docs, Windows]\r\ntags: [Studio]\r\ndraft: false\r\nparams:\r\n  fixture: custom\r\n---\r\nGuide\r\n";
  const path = "guide/index.md";
  const { article } = readArticle(source, path, "hugo");
  expect(article).toMatchObject({ slug: "guide", category: ["Docs", "Windows"], pubDate: "" });
  expect(writeArticle(source, path, article, "hugo")).toBe(source);
  const changed = writeArticle(
    source,
    path,
    { ...article, category: ["Notes"], draft: true },
    "hugo",
  );
  expect(changed).toContain("# Keep this comment\r\n");
  expect(changed).toContain("params:\r\n  fixture: custom\r\n");
  expect(readArticle(changed, path, "hugo").article.category).toEqual(["Notes"]);
  expect(readArticle(changed, path, "hugo").article.draft).toBe(true);
  expect(changed).not.toMatch(/^category:|^pubDate:/m);
});

it("starts new Hugo articles as drafts and refuses unsupported metadata", () => {
  const article = {
    ...blankArticle("hugo"),
    title: "Studio draft",
    slug: "studio-draft",
    pubDate: "2025-04-05",
  };
  const rendered = writeArticle(null, "studio-draft.md", article, "hugo");
  expect(rendered).toMatch(/^date: 2025-04-05$/m);
  expect(rendered).toMatch(/^draft: true$/m);
  expect(() => readArticle('+++\ntitle = "TOML post"\n+++\n', "toml.md", "hugo")).toThrow(
    "blog_hugo_yaml_required",
  );
  expect(() => readArticle('{"title":"JSON post"}\n', "json.md", "hugo")).toThrow(
    "blog_hugo_yaml_required",
  );
});

it("preserves existing placement aliases and never duplicates pins on conflict copies", () => {
  const original = "---\ntitle: T\npubDate: 2026-01-01\nfeatured: true # legacy\npinned: true\n---\nText";
  const { article } = readArticle(original, "t.md");
  expect(writeArticle(original, "t.md", article)).toBe(original);
  const edited = writeArticle(original, "t.md", { ...article, recommended: false });
  expect(edited).toContain("featured: false # legacy");
  expect(edited).not.toContain("recommended:");
  const copy = writeArticle(original, "t.md", { ...article, draft: true, slug: "copy" }, "astro", "draftCopy");
  expect(readArticle(copy, "copy.md").article).toMatchObject({ pinned: false, recommended: false, draft: true });
  const custom = original.replace("pinned: true", "pinned: [special]");
  const existing = readArticle(custom, "t.md").article;
  expect(() => writeArticle(custom, "t.md", { ...existing, pinned: true })).toThrow(/custom metadata/);
});
