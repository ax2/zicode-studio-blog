import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@zicode/studio-sdk";
import { BlogMarkdownEditor } from "./BlogMarkdownEditor";

afterEach(cleanup);

function renderEditor(initial: string) {
  function Example() {
    const textarea = useRef<HTMLTextAreaElement>(null);
    const [value, setValue] = useState(initial);
    return <BlogMarkdownEditor textarea={textarea} value={value} onChange={setValue} />;
  }
  setLocale("en");
  const view = render(<Example />);
  const input = view.getByRole("textbox", { name: "Markdown text" });
  if (!(input instanceof HTMLTextAreaElement)) throw new Error("Missing textarea");
  input.focus();
  return { input, view };
}

it("formats the selected text, preserves its cursor and leaves template markup untouched", async () => {
  const { input, view } = renderEditor("标题：你好\n<Component />");
  input.setSelectionRange(3, 5);
  fireEvent.keyDown(input, { key: "b", ctrlKey: true });
  expect(input.value).toBe("标题：**你好**\n<Component />");
  await waitFor(() => expect(input.selectionStart).toBe(5));
  expect(input.selectionEnd).toBe(7);
  expect(
    view.getByRole("button", { name: "Bold (Ctrl+B)" }).getAttribute("aria-keyshortcuts"),
  ).toBe("Control+B");
});

it("uses the native single replacement for undo without intercepting composition or redo", () => {
  const { input, view } = renderEditor("前后");
  const original = Object.getOwnPropertyDescriptor(document, "execCommand");
  const command = vi.fn(() => true);
  Object.defineProperty(document, "execCommand", { configurable: true, value: command });
  try {
    input.setSelectionRange(1, 2);
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "i", ctrlKey: true });
    fireEvent.click(view.getByRole("button", { name: "Italic (Ctrl+I)" }));
    expect(input.value).toBe("前后");
    expect(command).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    fireEvent.keyDown(input, { key: "i", ctrlKey: true });
    expect(command).toHaveBeenCalledExactlyOnceWith("insertText", false, "*后*");
    expect(input.value).toBe("前*后*");
    expect(fireEvent.keyDown(input, { key: "z", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(input, { key: "z", ctrlKey: true, shiftKey: true })).toBe(true);
  } finally {
    if (original) Object.defineProperty(document, "execCommand", original);
    else Reflect.deleteProperty(document, "execCommand");
  }
});

it("inserts a table as a block and uses selection for the image alternative text", async () => {
  const { input, view } = renderEditor("图像\n\n后文");
  input.setSelectionRange(0, 2);
  fireEvent.click(view.getByRole("button", { name: "Insert image" }));
  expect(input.value).toBe("![图像](url)\n\n后文");
  await waitFor(() =>
    expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("url"),
  );
  input.setSelectionRange(input.value.length, input.value.length);
  fireEvent.click(view.getByRole("button", { name: "Table" }));
  expect(input.value).toContain("后文\n\n| Column 1 | Column 2 |");
});

it("inserts a separate code block without rewriting surrounding paragraphs", () => {
  const { input, view } = renderEditor("before\nexample\nafter");
  input.setSelectionRange(7, 14);
  fireEvent.click(view.getByRole("button", { name: "Code block (Ctrl+Shift+K)" }));
  const fence = String.fromCharCode(96).repeat(3);
  expect(input.value).toBe("before\n\n" + fence + "\nexample\n" + fence + "\n\nafter");
});
