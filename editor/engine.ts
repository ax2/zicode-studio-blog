import {
  Editor, rootCtx, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, preserveSourceCtx,
  documentSerializerCtx, markdownSourceKey, commandsCtx,
} from "@milkdown/kit/core";
import {
  commonmark, wrapInHeadingCommand, toggleStrongCommand, toggleEmphasisCommand,
  wrapInBulletListCommand, createCodeBlockCommand, insertImageCommand,
} from "@milkdown/kit/preset/commonmark";
import { gfm, insertTableCommand } from "@milkdown/kit/preset/gfm";
import { $remark } from "@milkdown/kit/utils";
import { history } from "@milkdown/kit/plugin/history";
import type { RootContent } from "mdast";
import type { EditorView } from "@milkdown/kit/prose/view";
import type { VisualEditor, VisualOptions } from "../src/visualTypes";

// CommonMark leaves the opening tag, text and closing tag as separate siblings.
// Map only bare, matched formatting tags to editable Milkdown marks. Attributes,
// unmatched tags and literal code must never become live DOM from the article.
function inlineFormatting(nodes: RootContent[]) {
  for (let i = 0; i < nodes.length; i++) {
    const open = nodes[i];
    if ("children" in open) inlineFormatting(open.children);
    if (open.type !== "html") continue;
    const tag = /^<(strong|em|code)>$/i.exec(open.value)?.[1].toLowerCase();
    const text = nodes[i + 1], close = nodes[i + 2];
    if (!tag || text?.type !== "text" || close?.type !== "html" ||
        close.value.toLowerCase() !== `</${tag}>` || !text.value.trim()) continue;
    const position = open.position && close.position && { start: open.position.start, end: close.position.end };
    nodes.splice(i, 3, tag === "code"
      ? { type: "inlineCode", value: text.value, position }
      : { type: tag === "strong" ? "strong" : "emphasis", children: [text], position });
  }
}

// CommonMark splits the site's author note at blank lines. Keep the three
// HTML blocks together so a visual edit cannot detach the wrapper from its text.
const articleHtml = $remark("blogArticleHtml", () => () => tree => {
  inlineFormatting(tree.children);
  const blocks = tree.children;
  for (let i = 0; i + 2 < blocks.length; i++) {
    const open = blocks[i], p = blocks[i + 1], close = blocks[i + 2];
    if (open.type !== "html" || p.type !== "html" || close.type !== "html" ||
        !/^<div\b[^>]*\bpost-site-intro\b[^>]*>\s*$/i.test(open.value) ||
        !/^<p\b[^>]*>[\s\S]*<\/p>\s*$/i.test(p.value) || !/^<\/div>\s*$/i.test(close.value)) continue;
    open.value = [open.value, p.value, close.value].join("\n\n");
    if (open.position && close.position) open.position.end = close.position.end;
    blocks.splice(i + 1, 2);
  }
});

// Render only site assets. The document stores the original Markdown URL,
// never a temporary blob URL or a URL chosen by the article for the browser.
function imageViews(options: VisualOptions) {
  const mounted = new Set<() => void>();
  function image(path: string, alt: string) {
    const dom = document.createElement("span");
    dom.className = "inline-photo";
    dom.title = alt || path;
    const img = document.createElement("img");
    img.alt = alt;
    img.loading = "lazy";
    let source: File | string | undefined;
    let objectURL: string | undefined;
    function fallback() {
      dom.textContent = "▧ " + (alt || path || options.unavailable);
    }
    function release() {
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = undefined;
    }
    function paint() {
      const next = options.image(path);
      if (next === source) return;
      release();
      source = next;
      if (!source) return fallback();
      img.src = typeof source === "string" ? source : (objectURL = URL.createObjectURL(source));
      dom.replaceChildren(img);
    }
    img.onerror = fallback;
    fallback();
    paint();
    mounted.add(paint);
    return { dom, ignoreMutation: () => true, destroy() {
      img.onerror = null;
      mounted.delete(paint);
      release();
    } };
  }
  function html(raw: string) {
    // HTML remains an atomic Markdown node. Never mount pasted/author HTML.
    const fragment = document.createElement("template");
    fragment.innerHTML = raw;
    const first = fragment.content.firstElementChild;
    if (first?.localName === "img" && fragment.content.childElementCount === 1)
      return image(first.getAttribute("src") ?? "", first.getAttribute("alt") ?? "");
    const dom = document.createElement("span");
    dom.className = "raw-fragment";
    dom.title = raw;
    const text = first?.textContent?.trim();
    if (text && first?.matches("p, div, aside, section, figure")) {
      dom.className = "raw-note";
      dom.textContent = text;
    } else {
      dom.textContent = raw;
    }
    return { dom };
  }
  return { image, html, refresh() { mounted.forEach(paint => paint()); } };
}

export async function mount(root: HTMLElement, markdown: string, options: VisualOptions): Promise<VisualEditor> {
  const images = imageViews(options);
  let locked = false;
  const editor = Editor.make().config(ctx => {
    ctx.set(rootCtx, root);
    ctx.set(defaultValueCtx, markdown);
    ctx.set(preserveSourceCtx, true);
    ctx.set(editorViewOptionsCtx, {
      attributes: { "aria-label": options.label, "aria-multiline": "true", spellcheck: "false" },
      editable: () => !locked,
      nodeViews: {
        image: node => images.image(node.attrs.src, node.attrs.alt),
        html: node => images.html(node.attrs.value),
      },
      handleClick: (_, __, event) => {
        if (!(event.target instanceof Element && event.target.closest("a"))) return false;
        event.preventDefault();
        return true;
      },
      handleKeyDown(view, event) {
        if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "k" && !view.composing) {
          return ctx.get(commandsCtx).call(createCodeBlockCommand.key);
        }
        return false;
      },
      // Commit before React sees a Save, preview or mode-switch click. The
      // debounced listener would race with all three and with switching posts.
      dispatchTransaction(this: EditorView, tr) {
        if (locked && tr.docChanged) return;
        const next = this.state.apply(tr);
        if (!next.doc.eq(this.state.doc)) {
          try {
            const value = ctx.get(documentSerializerCtx)(next.doc, markdownSourceKey.getState(next));
            options.changed(value);
          } catch {
            options.failed();
            return;
          }
        }
        this.updateState(next);
      },
    });
  }).use(articleHtml).use(commonmark).use(gfm).use(history);
  try { await editor.create(); }
  catch (error) { await editor.destroy(); throw error; }
  const view = editor.ctx.get(editorViewCtx);
  const commands = editor.ctx.get(commandsCtx);
  return {
    update(disabled) {
      if (locked !== disabled) {
        locked = disabled;
        view.setProps({ editable: () => !locked });
      }
      images.refresh();
    },
    selected() {
      const { from, to } = view.state.selection;
      return view.state.doc.textBetween(from, to, " ");
    },
    format(action, url, text) {
      if (locked || view.composing) return;
      const { state } = view;
      switch (action) {
        case "heading": commands.call(wrapInHeadingCommand.key, state.selection.$from.parent.type.name === "heading" ? 0 : 2); break;
        case "bold": commands.call(toggleStrongCommand.key); break;
        case "italic": commands.call(toggleEmphasisCommand.key); break;
        case "list": commands.call(wrapInBulletListCommand.key); break;
        case "table": commands.call(insertTableCommand.key, { row: 3, col: 2 }); break;
        case "code": commands.call(createCodeBlockCommand.key); break;
        case "image": if (url) commands.call(insertImageCommand.key, { src: url, alt: text || "" }); break;
        case "link": {
          if (!url) return;
          const mark = state.schema.marks.link.create({ href: url });
          const { from, to } = state.selection;
          const tr = state.tr;
          if (from !== to && state.doc.textBetween(from, to, " ") === text)
            tr.addMark(from, to, mark);
          else tr.replaceSelectionWith(state.schema.text(text || url, [mark]), false);
          view.dispatch(tr);
        }
      }
      view.focus();
    },
    async destroy() { locked = true; await editor.destroy(); },
  };
}
