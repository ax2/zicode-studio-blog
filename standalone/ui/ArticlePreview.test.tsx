import { cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { BlogDraftPreview } from "../../src/BlogDraftPreview";
import { asset } from "./api";
import { render as renderSite } from "../render";

afterEach(cleanup);

const body = [
  '<div class="post-site-intro host-controls" role="note" aria-label="关于作者与公众号" onclick="unsafe()" style="display:none">',
  "<p>我是示例作者，更多文章欢迎关注「字与码」。</p>",
  "</div>",
  "## Notes",
  "![Map](/images/map.png)",
  '<img src="/images/river.jpg" alt="River" onerror="unsafe()" srcset="https://outside.invalid/image">',
  '<script>unsafe()</script><iframe src="https://outside.invalid"></iframe>',
  '<svg><script>unsafe()</script></svg><style>body{display:none}</style>',
  '<a href=" javascript:unsafe()">Label</a> <img src="//outside.invalid/track.gif" alt="Track">',
  "\u0060\u0060\u0060html\n<div>example</div>\n\u0060\u0060\u0060",
].join("\n\n");

function check(article: HTMLElement) {
  const note = within(article).getByRole("note", { name: "关于作者与公众号" });
  expect(note.className).toBe("post-site-intro");
  expect(note.querySelector("p")?.textContent).toContain("字与码");
  expect(article.querySelector("code")?.textContent).toContain("<div>example</div>");
  expect(article.querySelector("script,iframe,svg,style,[style],[onclick],[onerror],[srcset],[href]")).toBeNull();
  expect(article.innerHTML).not.toMatch(/unsafe\(|outside\.invalid/);
  expect(within(article).getByAltText("River").getAttribute("src")).toContain("river.jpg");
  expect(within(article).getByAltText("Map").getAttribute("src")).toContain("map.png");
}

it("renders safe HTML notes and Markdown in the draft preview without author-controlled attributes", () => {
  const view = render(<BlogDraftPreview title="Test" body={body} site="fixture" media={{ asset }} />);
  check(view.getByRole("article"));
});

it.each(["astro", "hugo"] as const)("renders the same safe note, cover and body images in the built-in %s theme", framework => {
  const date = framework === "astro" ? "pubDate" : "date";
  const text = "---\ntitle: Test\n" + date + ": 2026-01-01\nheroImage: /heroes/test.webp\n---\n" + body;
  const output = renderSite({ name: "Test", framework, articles: [{ path: "test.md", text }],
    collection: framework === "astro" ? "src/content/blog" : "content/posts" });
  const html = [...output.pages.values()].find(page => page.includes("<article>"))!;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const article = document.importNode(doc.querySelector("article")!, true);
  check(article);
  expect(article.querySelector("img")?.getAttribute("src")).toBe("/heroes/test.webp");
  expect([...output.images.keys()].sort()).toEqual(["heroes/test.webp", "images/map.png", "images/river.jpg"]);
});
