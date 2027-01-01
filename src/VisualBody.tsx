import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { t } from "@zicode/studio-sdk";
import { placements } from "./article-art";
import type { VisualEditor } from "./visualTypes";

export type VisualProps = {
  documentKey: string;
  source: boolean;
  locked: boolean;
  editor: RefObject<VisualEditor | null>;
  image(path: string): string | File | undefined;
  updateImage?(position: number): void;
  fallback(): void;
};

export function VisualBody(props: VisualProps & { value: string; onChange(value: string): void }) {
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const [loading, setLoading] = useState(false);
  const session = useRef<{ markdown: string; dispose(): void } | null>(null);

  // Keep the ProseMirror history alive on a read-only trip through source
  // or preview. Recreate it only for external changes (source edits, restore).
  useLayoutEffect(() => {
    latest.current = props;
    if (session.current && session.current.markdown !== props.value) {
      session.current.dispose();
      session.current = null;
    }
    if (session.current) {
      props.editor.current?.update(props.locked || props.source);
      return;
    }
    if (props.source || !root.current) return;
    const element = document.createElement("div");
    root.current.appendChild(element);
    const entry = {
      markdown: props.value,
      dispose() {
        void props.editor.current?.destroy();
        props.editor.current = null;
        element.remove();
      },
    };
    session.current = entry;
    setLoading(true);
    const failed = () => {
      if (session.current !== entry) return;
      entry.dispose();
      session.current = null;
      latest.current.fallback();
    };
    void import("./visualEngine").then(async ({ mount }) => {
      if (session.current !== entry) return;
      const editor: VisualEditor = await mount(element, entry.markdown, {
        label: t("Visual editor"),
        unavailable: t("Image unavailable"),
        image: (path: string) => latest.current.image(path),
        changed(value: string) {
          if (session.current !== entry || value === entry.markdown) return;
          entry.markdown = value;
          latest.current.onChange(value);
        },
        failed,
      });
      if (session.current !== entry) return editor.destroy();
      props.editor.current = editor;
      editor.update(latest.current.locked || latest.current.source);
      setLoading(false);
    }).catch(failed);
  });
  useLayoutEffect(() => () => {
    session.current?.dispose();
    session.current = null;
  }, []);
  // Image nodes are owned and replaced by ProseMirror, outside React's tree.
  const editable = !!props.updateImage && !props.locked && !props.source;
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || !editable) return;
    const photos = () => Array.from(element.querySelectorAll<HTMLElement>(".inline-photo"));
    function labelImages() {
      for (const photo of photos()) {
        photo.setAttribute("role", "button");
        photo.tabIndex = 0;
        photo.setAttribute("aria-label", t("Replace article image") + " · " + photo.title);
      }
    }
    function activate(event: MouseEvent | KeyboardEvent) {
      if (event instanceof KeyboardEvent && (event.isComposing || !["Enter", " "].includes(event.key))) return;
      if (!(event.target instanceof Element)) return;
      const photo = event.target.closest<HTMLElement>(".inline-photo");
      if (!photo) return;
      if (event instanceof KeyboardEvent) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
      }
      const nodes = photos();
      const items = placements(latest.current.value);
      // A raw HTML node or ambiguous mapping must never redirect an update to another occurrence.
      if (items.length !== nodes.length || items.some((item, i) => !item.path || (item.alt || item.path) !== nodes[i].title)) return;
      const position = nodes.indexOf(photo);
      if (position >= 0) latest.current.updateImage?.(position);
    }
    labelImages();
    const observer = new MutationObserver(changes => {
      if (changes.some(change => Array.from(change.addedNodes).some(node =>
        node instanceof Element && (node.matches(".inline-photo") || node.querySelector(".inline-photo"))))) labelImages();
    });
    observer.observe(element, { childList: true, subtree: true });
    element.addEventListener("click", activate);
    element.addEventListener("keydown", activate, true);
    return () => {
      observer.disconnect();
      element.removeEventListener("click", activate);
      element.removeEventListener("keydown", activate, true);
      for (const photo of photos()) {
        photo.removeAttribute("role");
        photo.removeAttribute("tabindex");
        photo.removeAttribute("aria-label");
      }
    };
  }, [editable]);
  return <div className="visual-body markdown-body" hidden={props.source}>
    {loading && <span role="status">{t("Opening visual editor…")}</span>}
    <div ref={root} />
  </div>;
}
