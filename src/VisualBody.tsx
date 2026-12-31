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
  return <div className="visual-body markdown-body" hidden={props.source}>
    {loading && <span role="status">{t("Opening visual editor…")}</span>}
    <div ref={root} onClick={event => {
      if (!props.updateImage || props.locked || !(event.target instanceof Element)) return;
      const photo = event.target.closest<HTMLElement>(".inline-photo");
      if (!photo) return;
      const photos = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(".inline-photo"));
      const items = placements(props.value);
      // A raw HTML node or ambiguous mapping must never redirect an update to another occurrence.
      if (items.length !== photos.length || items.some((item, i) => !item.path || (item.alt || item.path) !== photos[i].title)) return;
      const position = photos.indexOf(photo);
      if (position >= 0) props.updateImage(position);
    }} />
  </div>;
}
