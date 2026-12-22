import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke } from "./index";
import { reviewImages } from "./image-alt-review";

afterEach(cleanup);

it("distinguishes absent or whitespace-only text from explicitly decorative images", () => {
  const source = [
    "![Map](map.png) ![](path(a).png \"title\")",
    "<img alt='Diagram' src='chart.svg'> <IMG ALT=\"\" src='spacer'>",
    "<img title='alt=not-description >' data-alt='example'\nsrc='private'>",
    "<img alt='&nbsp;'> ![ ](image)",
    "![][banner]\n[banner]: /banner.svg",
  ].join("\n");
  const rows = reviewImages(source);
  expect(rows.map(row => [row.kind, row.line, row.empty])).toEqual([
    ["Markdown", 1, true], ["HTML", 2, true], ["HTML", 3, false],
    ["HTML", 5, false], ["Markdown", 5, false], ["Markdown", 6, true],
  ]);
  expect(source.slice(rows[2].start, rows[2].end)).toContain("src='private'");
});

it("skips examples, escaped punctuation, comments, and code without swallowing following images", () => {
  const source = [
    "\\![](escaped) \\<img src=x> `![](inline)` ``<img title='`'>``",
    "    <img src=indented>", "<!-- ![](comment) -->",
    "<pre><code><img></code></pre> <code>![](html)</code>",
    "````html", "<img>", "```", "![](still-code)", "````",
    "> ~~~md", "> ![](example)", "> ~~~",
    "```![](inline triple)```",
    "[![](real)](link)",
  ].join("\n");
  expect(reviewImages(source).map(row => source.slice(row.start, row.end))).toEqual(["![](real)"]);
});

it("uses textarea offsets for repeated images after CRLF and Unicode", () => {
  const source = "🌿\r\n<img> <img>";
  const rows = reviewImages(source);
  expect(rows.map(({start,end,line}) => [start,end,line])).toEqual([[3,8,2],[9,14,2]]);
});

it("locates a specific image and checks the edited draft again without saving or loading an image", async () => {
  setLocale("en");
  const invoke = vi.fn(async () => ({root:"fixture", framework:"astro", paths:[], changedPaths:[], pendingPush:false, homepagePicks:false}));
  const view = render(<Blog invoke={invoke as Invoke} />);
  fireEvent.click(await view.findByText("New article"));
  const input = await view.findByRole("textbox", { name:"Markdown text" }) as HTMLTextAreaElement;
  const source = "![](map.png)\n<img src='https://example.test/private.png' onerror='throw Error()'>";
  fireEvent.change(input, {target:{value:source}});
  const initial = invoke.mock.calls.length;
  const preview = view.getByRole("button",{name:"Markdown preview"});
  fireEvent.click(preview);
  fireEvent.click(view.getByText("Check image descriptions"));
  expect(view.getByText("1 missing · 1 empty")).toBeTruthy();
  expect(view.container.querySelector(".blog-image-review img")).toBeNull();
  expect(view.container.querySelector(".blog-image-review")?.textContent).not.toContain("private.png");
  fireEvent.click(view.getByText("Missing description"));
  expect(document.activeElement).toBe(input);
  expect(input.value.slice(input.selectionStart,input.selectionEnd)).toBe(source.split("\n")[1]);
  fireEvent.change(input,{target:{value:"![Map](map.png)\n<img alt='View'>"}});
  fireEvent.click(preview);
  fireEvent.click(view.getByText("Check image descriptions"));
  fireEvent.click(view.getByText("Recheck image descriptions"));
  expect(view.getByText("No missing or empty image descriptions found.")).toBeTruthy();
  expect(invoke.mock.calls).toHaveLength(initial);
});
