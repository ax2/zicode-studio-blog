import { createElement, useEffect, useMemo, useState, type ReactNode } from "react";
import { marked } from "marked";
import { t } from "@zicode/studio-sdk";
import { LocalImage, localImagePath } from "./BlogImages";
import { formatting, omit } from "./previewMarkup";
import { placements } from "./article-art";
import { Icon } from "./BlogIcon";
import type { MediaTools } from "./BlogWriting";

type Images = { site: string; media?: MediaTools };

function fragment(body: string) {
  // Template content is inert. Only newly constructed nodes below reach the page.
  const template = document.createElement("template");
  try { template.innerHTML = marked.parse(body, { async: false }); }
  catch { template.content.textContent = body; }
  return template.content;
}

function render(node: Node, key: number, images: Images, depth = 0): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (node.nodeType !== Node.ELEMENT_NODE || depth > 80) return null;
  const element = node as Element;
  const name = element.localName;
  if (omit.has(name)) return null;
  if (name === "img") {
    const alt = element.getAttribute("alt") ?? "";
    const path = element.getAttribute("src") ?? "";
    const source = localImagePath(path) && images.media?.asset(images.site, path);
    return source ? <LocalImage key={key} source={source} alt={alt} /> : alt;
  }
  if (name === "br" || name === "hr") return createElement(name, { key });
  const children = Array.from(element.childNodes, (child, i) => render(child, i, images, depth + 1));
  if (!formatting.has(name)) return children;
  const note = element.getAttribute("role") === "note";
  return createElement(name, {
    key,
    className: element.classList.contains("post-site-intro") ? "post-site-intro" : undefined,
    role: note ? "note" : undefined,
    "aria-label": note ? element.getAttribute("aria-label") ?? undefined : undefined,
  }, children);
}

export function BlogDraftPreview({ title, body, site, media, cover }: Images & { title: string; body: string; cover?: ReactNode }) {
  const nodes = useMemo(() => Array.from(fragment(body).childNodes, (node, key) =>
    render(node, key, { site, media })), [body, site, media]);
  return <article aria-label={t("Markdown preview")} className="blog-draft-preview">
    {cover}
    {title && <h1 translate="no">{title}</h1>}
    <div className="markdown-body" translate="no">{nodes}</div>
  </article>;
}

// Defer reparsing while typing. The textarea stays mounted with its native undo and IME state.
export function BodyImages({ site, media, body, updateImage }: Images & { body: string; updateImage?(position: number): void }) {
  const [snapshot, setSnapshot] = useState(body);
  const [zoom, setZoom] = useState("");
  const [expanded, setExpanded] = useState(true);
  useEffect(() => {
    if (body === snapshot) return;
    const timer = setTimeout(() => setSnapshot(body), 250);
    return () => clearTimeout(timer);
  }, [body, snapshot]);
  const items = useMemo(() => {
    const paths = new Map<string, string>();
    if (/!\[|<img\b/i.test(snapshot)) {
      for (const element of Array.from(fragment(snapshot).querySelectorAll("img[src]"))) {
        const path = element.getAttribute("src")!;
        if (localImagePath(path)) paths.set(path, element.getAttribute("alt") || path.split("/").pop()!);
      }
    }
    return [...paths];
  }, [snapshot]);
  if (!media || !items.length) return null;
  const photos = items.flatMap(([path, alt]) => {
    const source = media.asset(site, path);
    return source ? [{ path, alt, source }] : [];
  });
  if (!photos.length) return null;
  const current = photos.find(item => item.path === zoom);
  return <div className="body-images">
    <button type="button" className="image-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <Icon name={expanded ? "down" : "right"} size={14} />{t("Article images")} · {photos.length}
    </button>
    {expanded && <div>{photos.map(({ path, alt, source }) =>
      <button key={path} type="button" aria-pressed={zoom === path} title={alt} aria-label={alt}
        onClick={() => setZoom(zoom === path ? "" : path)}>
        <LocalImage source={source} alt={alt} />
      </button>)}</div>}
    {expanded && current && updateImage && body === snapshot && placements(body).map((item, position) =>
      item.path === current.path && <button key={item.start} type="button" className="text-btn"
        onClick={() => updateImage(position)}>{t("Replace Markdown image at line")} {item.line}</button>)}
    {expanded && current && <button type="button" className="zoomed" onClick={() => setZoom("")} aria-label={t("Collapse image")}>
      <LocalImage source={current.source} alt={current.alt} />
    </button>}
  </div>;
}
