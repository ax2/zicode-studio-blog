import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { Blog, type Invoke, type Request } from "./index";
import { mount } from "./visualEngine";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  localStorage.clear();
});

const note = '<div class="post-site-intro" role="note" aria-label="About">\n\n<p>A note</p>\n\n</div>';
const body = "Original\n\n" + note + "\n\n- item\n- two\n\n![boat](/images/a.png)\n\n~~~js\nlet i = 3\n~~~\n";
const front = "---\ntitle: Ferry\npubDate: 2026-01-01\ncustom: keep\n---\n";

function geometry() {
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
}

it("uses site assets for Markdown and HTML without fetching untrusted images or persisting object URLs", async () => {
  geometry();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const changed = vi.fn();
  const file = new File(["sample"], "a.png");
  const object = vi.fn(() => "blob:local");
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = object; static revokeObjectURL = revoke; });
  const editor = await mount(root, body + '\n<img src="/images/b.png" onerror="bad()">\n\n![remote](https://host.invalid/pixel)', {
    label: "Write", unavailable: "Unavailable", changed, failed: vi.fn(),
    image: (name: string) => name === "/images/a.png" ? file : name === "/images/b.png" ? "/local/b" : undefined,
  });
  try {
    expect([...root.querySelectorAll("img[src]")].map(img => img.getAttribute("src"))).toEqual(["blob:local", "/local/b"]);
    expect(root.querySelector("[onerror]")).toBeNull();
    expect(root.querySelector(".raw-fragment")).toBeNull();
    expect(root.querySelector(".raw-note")?.textContent).toBe("A note");
    expect(changed).not.toHaveBeenCalled();
    editor.format("image", "/images/added.png", "New");
    expect(changed.mock.lastCall?.[0]).toContain("![New](/images/added.png)");
    expect(changed.mock.lastCall?.[0]).not.toContain("blob:");
    editor.update(true);
    expect(root.querySelector('[contenteditable="true"]')).toBeNull();
  } finally {
    await editor.destroy();
    root.remove();
    vi.unstubAllGlobals();
  }
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:local"));
});

it("renders simple inline HTML as editable formatting and preserves untouched source", async () => {
  geometry();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const changed = vi.fn();
  const original = "First\n\n- a <strong>bold</strong> and <code>foo*</code>\n- <em>note</em>\n\n" +
    'Do not run <strong onclick="bad()">events</strong> or <code>unclosed.\n\n' +
    "`<strong>literal</strong>`\n";
  const editor = await mount(root, original, {
    label: "Write", unavailable: "Unavailable", changed, failed: vi.fn(), image: () => undefined,
  });
  try {
    expect(root.querySelector("li strong")?.textContent).toBe("bold");
    expect(root.querySelector("li code")?.textContent).toBe("foo*");
    expect(root.querySelector("li em")?.textContent).toBe("note");
    expect(root.querySelector("li .raw-fragment")).toBeNull();
    expect(root.querySelector("[onclick]")).toBeNull();
    expect(root.textContent).toContain("<code>unclosed");
    expect(root.textContent).toContain("<strong>literal</strong>");
    expect(changed).not.toHaveBeenCalled();
    editor.format("heading", undefined, undefined);
    expect(changed.mock.lastCall?.[0]).toBe(original.replace("First", "## First"));
  } finally {
    await editor.destroy();
    root.remove();
  }
});

it("preserves untouched Markdown, switches both ways and saves a visual change immediately", async () => {
  geometry();
  setLocale("en");
  let disk = front + body;
  const invoke = vi.fn(async (r: Request) => {
    if (r.action === "list") return { root: "example", framework: "astro", catalog: { "sample.md": { title: "Ferry", pubDate: "2026-01-01" } }, paths: ["sample.md"], homepagePicks: false };
    if (r.action === "read") return disk;
    if (r.action === "save") { disk = r.text!; return disk; }
    throw Error("Unexpected call");
  }) as Invoke;
  const ui = render(<Blog invoke={invoke} />);
  const button = (name: string) => ui.getByRole("button", { name });
  const rich = () => ui.findByRole("textbox", { name: "Visual editor" }, { timeout: 4500 });
  const initial = await rich();
  expect(initial.textContent).toContain("Original");
  fireEvent.click(button("Link"));
  const destination = ui.getByLabelText("Destination");
  expect(document.activeElement).toBe(destination);
  fireEvent.keyDown(destination, { key: "Escape" });
  expect(ui.queryByLabelText("Destination")).toBeNull();
  fireEvent.click(button("Link"));
  fireEvent.change(ui.getByLabelText("Destination"), { target: { value: "https://example.invalid/" } });
  fireEvent.click(button("Markdown source"));
  expect(ui.queryByLabelText("Destination")).toBeNull();
  const source = ui.getByRole("textbox", { name: "Markdown text" }) as HTMLTextAreaElement;
  expect(source.value).toBe(body);
  expect(button("Save article").hasAttribute("disabled")).toBe(true);
  fireEvent.change(source, { target: { value: body.replace("Original", "Text") } });
  fireEvent.click(button("Visual editor"));
  expect((await rich()).textContent).toContain("Text");
  expect(ui.queryByLabelText("Destination")).toBeNull();
  fireEvent.click(button("Heading"));
  fireEvent.click(button("Save article"));
  await waitFor(() => expect(disk).toBe(front + body.replace("Original", "## Text")));
  await waitFor(() => expect(button("Markdown source").hasAttribute("disabled")).toBe(false));
  fireEvent.click(button("Markdown source"));
  expect(source.value).toBe(body.replace("Original", "## Text"));
  fireEvent.click(button("Visual editor"));
  await rich();
  fireEvent.click(button("Markdown preview"));
  expect(ui.getByRole("article").querySelector("h2")?.textContent).toBe("Text");
  expect(ui.getByRole("article").querySelector("[role=note]")?.textContent).toContain("A note");
  fireEvent.click(button("Visual editor"));
  expect((await rich()).querySelector("h2")?.textContent).toBe("Text");
});
