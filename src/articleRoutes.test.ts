import { expect, it, vi } from "vitest";
import { readArticle, type Framework } from "./article";
import { checkArticleLinks } from "./articleLinks";
import { applyIncoming, reviewIncoming } from "./incoming-references";
import type { Invoke, Site } from "./index";

function fixture(framework: Framework) {
  const article = (meta: string, body: string) => ["---", "title: Example", meta, "---", body].join("\r\n");
  const custom = framework === "astro" ? "permalink" : "url";
  const target = "guide/post.md";
  const files: Record<string, string> = {
    [target]: article(custom + ": /docs/café.html", "# Hello"),
    "taken.md": article(custom + ": /else/taken.html", "# Taken"),
    "directory.md": article(custom + ": /docs/café/", "# Intro"),
    "ref.md": article("slug: ref", [
      '[first](/docs/cafe%CC%81.html?q=1#hello "keep")',
      "[second](/docs/café.html#hello)",
      "[directory](/docs/café/index.html#intro)",
      "[separate](/guide%2Fpost.md)",
      "[existing](/else/taken.html#taken)",
      "[offline](./other.md)",
      "[ignore](https://example.invalid/else/taken.html)",
    ].join("\r\n")),
    "other.md": article("status: unpublished", "Not published"),
  };
  const site: Site = {
    root: "C:/sample", framework, paths: Object.keys(files), homepagePicks: false,
    changedPaths: [], pendingPush: false, catalog: {
      [target]: { title: "Post", tags: [], categories: [], customUrl: "/docs/café.html" },
      "taken.md": { title: "Taken", tags: [], categories: [], customUrl: "/else/taken.html" },
      "directory.md": { title: "Directory", tags: [], categories: [], customUrl: "/docs/café/" },
    },
  };
  const host = vi.fn(async request => {
    if (request.action === "list") return site;
    if (request.action === "read" && Object.hasOwn(files, request.path)) return files[request.path];
    if (request.action === "save" && files[request.path] === request.expected) {
      files[request.path] = request.text;
      return files[request.path];
    }
    throw Error("Unexpected request");
  });
  return { target, site, files, host, invoke: host as Invoke };
}

it.each(["astro", "hugo"] as const)("checks %s custom pages, Unicode and offline destinations without crossing encoded slashes", async framework => {
  const { target, files, site, host, invoke } = fixture(framework);
  const source = readArticle(files["ref.md"], "ref.md", framework).article;
  const report = await checkArticleLinks(site, "ref.md", source, invoke, new AbortController().signal);
  expect(report.checked).toBe(6);
  expect(report.findings.map(({ href, problem }) => [href, problem])).toEqual([
    ["/guide%2Fpost.md", "missing"], ["./other.md", "offline"],
  ]);
  expect(host.mock.calls.map(([r]) => r.path)).toEqual([target, "directory.md", "taken.md", "other.md"]);
});

it.each(["astro", "hugo"] as const)("blocks occupied %s addresses and only rewrites the selected custom link", async framework => {
  const { target, files, site, host, invoke } = fixture(framework);
  const original = files[target];
  const before = { ...files };
  for (const proposed of ["/else/taken.html", "/docs/café/index.html", "/docs/café/"]) {
    const blocked = await reviewIncoming(site, target, original, proposed, invoke);
    expect(blocked.collision).toBe(true);
    expect(await applyIncoming(site, original, blocked, new Set([0]), invoke)).toEqual({ updated: [], stale: true });
  }
  expect(host.mock.calls.some(([r]) => r.action === "save")).toBe(false);
  const review = await reviewIncoming(site, target, original, "/new/page.html", invoke);
  expect(review.changes.map(change => change.before)).toEqual([
    "/docs/cafe%CC%81.html?q=1#hello", "/docs/café.html#hello",
  ]);
  expect(await applyIncoming(site, original, review, new Set([0]), invoke)).toEqual({ updated: ["ref.md"], stale: false });
  expect(files).toEqual({ ...before, "ref.md": before["ref.md"].replace("/docs/cafe%CC%81.html", "/new/page.html") });
});

it("blocks a page that became occupied after the review even when the catalog still has its old address", async () => {
  const { target, files, site, host, invoke } = fixture("astro");
  const original = files[target];
  const review = await reviewIncoming(site, target, original, "/changed.html", invoke);
  files["taken.md"] = files["taken.md"].replace("/else/taken.html", "/changed.html");
  expect(await applyIncoming(site, original, review, new Set([0]), invoke)).toEqual({ updated: [], stale: true });
  expect(host.mock.calls.some(([r]) => r.action === "save")).toBe(false);
});

it.each(["draft: true", "offline: true", "status: offline", "status: unpublished"])(
  "keeps a saved article's custom address reserved for link edits with %s",
  async visibility => {
    const { target, files, site, invoke } = fixture("hugo");
    files["taken.md"] = files["taken.md"].replace("title: Example", "title: Example\n" + visibility);
    const review = await reviewIncoming(site, target, files[target], "/else/taken.html", invoke);
    expect(review.collision).toBe(true);
  },
);

it("keeps filename HTML aliases while withholding ambiguous or indirect matches", async () => {
  const { target, files, site, invoke } = fixture("astro");
  files["ref.md"] += "\n[legacy](/blog/guide/post.html)\n[missing](/guide/guide/post.html)";
  const body = readArticle(files["ref.md"], "ref.md").article;
  const result = await checkArticleLinks(site, "ref.md", body, invoke, new AbortController().signal);
  expect(result.findings.map(f => f.href)).toEqual(["/guide%2Fpost.md", "./other.md", "/guide/guide/post.html"]);
  files["taken.md"] = files["taken.md"].replace("/else/taken.html", "/docs/café.html");
  const review = await reviewIncoming(site, target, files[target], "/new", invoke);
  expect(review.changes.filter(c => c.start >= 0).map(c => c.before)).toEqual(["/blog/guide/post.html"]);
});
