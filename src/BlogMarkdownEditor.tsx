import { type KeyboardEvent, type ReactNode, type RefObject, useRef } from "react";
import { t } from "@zicode/studio-sdk";
import { isImeComposing } from "@zicode/studio-sdk";
import {
  insertMarkdownLinePrefix,
  insertMarkdownLink,
  insertMarkdownTable,
  wrapMarkdownCodeBlock,
  wrapMarkdownSelection,
} from "@zicode/studio-sdk";
import { applyMarkdownTextareaEdit, insertMarkdownBlock } from "@zicode/studio-sdk";

const formatButtons = [
  { action: "heading", label: "Heading", text: "H₂" },
  { action: "bold", label: "Bold (Ctrl+B)", text: "B", shortcut: "Control+B" },
  { action: "italic", label: "Italic (Ctrl+I)", text: "I", shortcut: "Control+I" },
  { action: "list", label: "Bullet list", text: "•" },
  { action: "link", label: "Link", text: "↗" },
  { action: "image", label: "Insert image", text: "▧" },
  { action: "table", label: "Table", text: "▦" },
  { action: "code", label: "Code block (Ctrl+Shift+K)", text: "</>", shortcut: "Control+Shift+K" },
] as const;

type FormatAction = (typeof formatButtons)[number]["action"];

function format(
  action: FormatAction,
  { value, selectionStart: start, selectionEnd: end }: HTMLTextAreaElement,
) {
  switch (action) {
    case "heading":
      return insertMarkdownLinePrefix(value, start, "## ");
    case "bold":
      return wrapMarkdownSelection(value, start, end, "**");
    case "italic":
      return wrapMarkdownSelection(value, start, end, "*");
    case "list":
      return insertMarkdownLinePrefix(value, start, "- ");
    case "link":
      return insertMarkdownLink(value, start, end);
    case "image": {
      const edit = insertMarkdownLink(value, start, end);
      return {
        next: value.slice(0, start) + "!" + edit.next.slice(start),
        cursor: edit.cursor + 1,
        selection: { start: edit.cursor + 1, end: edit.cursor + 4 },
      };
    }
    case "table":
      return insertMarkdownBlock(
        value,
        end,
        end,
        insertMarkdownTable("", 0, [t("Column 1"), t("Column 2")]),
      );
    case "code":
      return insertMarkdownBlock(
        value,
        start,
        end,
        wrapMarkdownCodeBlock(value.slice(start, end), 0, end - start),
      );
  }
}

export function BlogMarkdownEditor({
  textarea,
  value,
  onChange,
  formatIcon,
  extraTools,
  illustrations,
  insertImage,
}: {
  textarea: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  formatIcon?: (action: FormatAction) => ReactNode;
  extraTools?: ReactNode;
  illustrations?: ReactNode;
  insertImage?: () => void;
}) {
  const composing = useRef(false);

  function apply(action: FormatAction) {
    const input = textarea.current;
    if (input && !composing.current)
      applyMarkdownTextareaEdit(input, format(action, input), onChange);
  }

  function keydown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      isImeComposing(event.nativeEvent, composing.current)
    )
      return;
    const shortcut = "Control+" + (event.shiftKey ? "Shift+" : "") + event.key.toUpperCase();
    const button = formatButtons.find((item) => "shortcut" in item && item.shortcut === shortcut);
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    apply(button.action);
  }

  return (
    <div className="blog-body">
      <fieldset className="blog-markdown-tools">
        <legend>{t("Markdown formatting")}</legend>
        {formatButtons.map((button) => (
          <button
            key={button.action}
            className="ui-button ui-button--ghost"
            type="button"
            title={t(button.label)}
            aria-label={t(button.label)}
            aria-keyshortcuts={"shortcut" in button ? button.shortcut : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => button.action === "image" && insertImage ? insertImage() : apply(button.action)}
          >
            {formatIcon ? formatIcon(button.action) : button.text}
          </button>
        ))}
        {extraTools}
      </fieldset>
      {illustrations}
      <textarea
        ref={textarea}
        aria-label={t("Markdown text")}
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={keydown}
      />
    </div>
  );
}
