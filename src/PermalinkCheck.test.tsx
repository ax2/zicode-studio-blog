import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Site } from "./index";
import { checkPermalinks } from "./permalinks";

afterEach(cleanup);

const root = "C:/fixture/duplicate";

function article(fields: string) {
  return `---\ntitle: Entry\n${fields}\n---\nArticle body`;
}

it.each(["astro", "hugo"] as const)("reports custom %s paths by language and refreshes after a fix without preparing or publishing", async framework => {
  setLocale("en");
  const field = framework === "astro" ? "permalink" : "url";
  const prefix = framework === "astro" ? "/" : "";
  const first = article(`${field}: ${prefix}新闻/new/\nlang: zh-CN`);
  const files: Record<string, string> = {
    "release.md": first,
    "archive.md": article(`${field}: "${prefix}%E6%96%B0%E9%97%BB/new"\nlanguage: zh_cn`),
    "release.en.md": article(`${field}: ${prefix}新闻/new\nlocale: en`),
    "draft.md": article(`${field}: ${prefix}新闻/new\nlang: zh-CN\ndraft: true`),
    "offline.md": article(`${field}: ${prefix}新闻/new\nlang: zh-CN\noffline: true`),
  };
  const site: Site = {
    root, framework, paths: Object.keys(files), changedPaths: [], pendingPush: false, homepagePicks: false,
    localPublishing: true, defaultHomepage: { path: "index.html", status: "missing" },
  };
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list": return site;
      case "read": return files[request.path];
      case "listLocalPublications": return [];
      case `${framework}BuildStatus`: return { state: "idle" };
      default: throw Error("unexpected action");
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Tags" }));
  const review = await view.findByRole("region", { name: "Permalink review" });
  const check = view.getByRole("button", { name: "Check duplicate permalinks" });
  expect(invoke.mock.calls.some(([request]) => request.action === "read")).toBe(false);
  fireEvent.click(check);
  await view.findByText("/新闻/new · zh-cn");
  expect(review.textContent).toContain("Articles checked 3 · Conflicting paths 1");
  expect(review.querySelectorAll("code").length).toBe(2);
  expect(review.textContent).toContain("archive.md");
  expect(review.textContent).toContain("release.md");
  expect(review.textContent).not.toContain("release.en.md");
  files["archive.md"] = article(`${field}: ${prefix}archive\nlanguage: zh_cn`);
  fireEvent.click(check);
  await waitFor(() => expect(review.textContent).toContain("Articles checked 3 · Conflicting paths 0"));
  expect(review.textContent).not.toContain("archive.md");
  expect(files["release.md"]).toBe(first);
  const allowed = ["list", "read", "listLocalPublications", `${framework}BuildStatus`];
  expect(invoke.mock.calls.every(([request]) => allowed.includes(request.action))).toBe(true);
});

it("drops an old conflict report after pulling a new site revision without rescanning", async () => {
  setLocale("en");
  const site: Site = {
    root, framework: "astro", paths: ["a.md", "b.md"], changedPaths: [], pendingPush: false,
    homepagePicks: false, gitAvailable: true, localPublishing: true, defaultHomepage: { path: "index.html", status: "missing" },
  };
  const invoke = vi.fn(async request => {
    switch (request.action) {
      case "list": return site;
      case "read": return article("slug: same");
      case "pull": return { ...site, paths: ["a.md"] };
      case "listLocalPublications": return [];
      case "astroBuildStatus": return { state: "idle" };
      default: throw Error("Unexpected operation");
    }
  });
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Tags" }));
  fireEvent.click(view.getByText("Check duplicate permalinks"));
  await view.findByText("/blog/same");
  fireEvent.click(await view.findByRole("button", { name: "Version sync" }));
  fireEvent.click(view.getByText("Pull changes"));
  await view.findByText("Pulled latest articles");
  fireEvent.click(await view.findByRole("button", { name: "Tags" }));
  expect(view.queryByText("/blog/same")).toBeNull();
  expect(invoke.mock.calls.filter(([request]) => request.action === "read")).toHaveLength(2);
});

it("detects shared Hugo root URLs across languages and separates language-relative URLs", async () => {
  const paths = ["a.en.md", "b.fr.md", "c.en.md", "d.fr.md"];
  const invoke = vi.fn(async request => request.action === "list"
    ? { root, framework: "hugo", paths }
    : article(["url: /guide/start", "url: /guide/start/", "url: guide/start", "url: guide/start/"][paths.indexOf(request.path)]));
  const result = await checkPermalinks(root, "hugo", invoke as Invoke, new AbortController().signal);
  expect(result.conflicts).toEqual([{ url: "/guide/start", language: "", paths: paths.slice(0, 2) }]);
  expect(result.checked).toBe(4);
});

it("handles Hugo language suffixes and scoped slug overrides without conflating different folders", async () => {
  const paths = ["one/a.fr.md", "one/b.fr.md", "one/b.de.md", "two/b.fr.md"];
  const invoke = vi.fn(async request => request.action === "list"
    ? { root, framework: "hugo", collection: "content/post", paths }
    : article(request.path.startsWith("one/a") ? "slug: guide/" : "slug: guide"));
  const result = await checkPermalinks(root, "hugo", invoke as Invoke, new AbortController().signal);
  expect(result.conflicts).toEqual([{ url: "/post/one/guide", language: "fr", paths: paths.slice(0, 2) }]);
});

it("groups filenames, index and Astro URL slugs and reports unsupported files separately", async () => {
  const files: Record<string, string> = {
    "intro.md": article("description: A"), "intro/index.md": article("description: B"),
    "other.mdx": article("urlSlug: intro/"), "duplicate.md": article("permalink: /blog/intro/index.html"),
    "broken.md": "invalid", "external.md": article("permalink: https://example.invalid/path"),
    "invalid.md": article("permalink: /%FF"), "unreadable.md": "",
  };
  const invoke = vi.fn(async request => {
    if (request.action === "list") return { root, framework: "astro", paths: Object.keys(files) };
    if (!files[request.path]) throw Error("not found");
    return files[request.path];
  });
  const result = await checkPermalinks(root, "astro", invoke as Invoke, new AbortController().signal);
  expect(result.conflicts).toEqual([{ url: "/blog/intro", language: "", paths: Object.keys(files).slice(0, 4) }]);
  expect(result.unreadable).toEqual(Object.keys(files).slice(4));
});

it("does not read a changed site or continue to a second file after cancellation", async () => {
  const stop = new AbortController();
  const invoke = vi.fn(async request => {
    if (request.action === "list") return { root, framework: "astro", paths: ["a.md", "b.md"] };
    stop.abort();
    return article("slug: hello");
  });
  await expect(checkPermalinks("other", "astro", invoke as Invoke, stop.signal)).rejects.toThrow("blog_site_changed");
  expect(invoke).toHaveBeenCalledTimes(1);
  await expect(checkPermalinks(root, "astro", invoke as Invoke, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(invoke).toHaveBeenCalledTimes(3);
});
