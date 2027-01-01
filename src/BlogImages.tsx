import { marked } from "marked";
import { useDeferredValue, useMemo, useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace } from "./index";
import type { MediaTools } from "./BlogWriting";
import { Icon } from "./BlogIcon";

export function localImagePath(name?: string) {
  if (!name?.startsWith("/") || name.startsWith("//")) return;
  let path: string;
  try { path = decodeURIComponent(name.split(/[?#]/, 1)[0]); } catch { return; }
  if (/^\/(?:images|heroes|uploads|blog)\/.+\.(?:png|jpe?g|webp|svg|gif|avif)$/i.test(path)
    && !path.includes("..") && !/[\\\p{Cc}]/u.test(path)) return path;
}

export function fragment(body: string) {
  // Template content is inert. Only newly constructed nodes below reach the page.
  const template = document.createElement("template");
  try { template.innerHTML = marked.parse(body, { async: false }); }
  catch { template.content.textContent = body; }
  return template.content;
}

export function bodyImages(body: string) {
  const paths = new Map<string, string>();
  if (/!\[|<img\b/i.test(body)) {
    for (const element of Array.from(fragment(body).querySelectorAll("img[src]"))) {
      const path = element.getAttribute("src")!;
      if (localImagePath(path)) paths.set(path, element.getAttribute("alt") || path.split("/").pop()!);
    }
  }
  return [...paths];
}

type Source = string | File;
export function LocalImage({ source, alt, fallback, eager }: {
  source: Source; alt: string; fallback?: ReactNode; eager?: boolean;
}) {
  const [preview, setPreview] = useState<{ source: File; url: string }>();
  const [failed, setFailed] = useState<Source>();
  useEffect(() => {
    setFailed(undefined);
    if (typeof source === "string") return;
    const url = URL.createObjectURL(source);
    setPreview({ source, url });
    return () => URL.revokeObjectURL(url);
  }, [source]);
  const url = typeof source === "string" ? source : preview?.source === source ? preview.url : undefined;
  if (source === failed) return fallback ?? (alt || t("Image unavailable"));
  return url ? <img src={url} alt={alt} loading={eager ? "eager" : "lazy"} onError={() => setFailed(source)} /> : null;
}

// Older desktop hosts expose reference checks but no image bytes. A local file
// chooser grants read access for this mount only. Never send these files to invoke.
export function useDesktopImages(model: BlogWorkspace, isolated: boolean): MediaTools | undefined {
  const { siteKey, root, framework, setStatus } = model;
  const folder = framework === "hugo" ? "static" : "public";
  const input = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<{ key: string; files: Map<string, File> }>();
  const files = selection?.key === siteKey ? selection.files : undefined;
  useEffect(() => {
    setSelection(current => current?.key === siteKey ? current : undefined);
  }, [siteKey]);
  const { invoke, article, site } = model;
  const collection = site?.collection;
  const body = useDeferredValue(isolated ? "" : article?.body ?? "");
  const cover = article?.heroImage ?? site?.catalog?.[model.edit?.path ?? ""]?.heroImage;
  const paths = useMemo(() => {
    const names = [cover, ...bodyImages(body).map(([name]) => name)];
    return [...new Set(names.map(localImagePath).filter((name): name is string => !!name))];
  }, [body, cover]);
  const names = !isolated && site?.generatedImages
    ? paths.filter(path => /^\/uploads\/[a-f0-9]{64}\.png$/.test(path)).slice(0, 16).join("\n") : "";
  const [loaded, setLoaded] = useState<{ key: string; names: string; images: Map<string, string> }>();
  const images = loaded?.key === siteKey ? loaded.images : undefined;
  useEffect(() => {
    if (!root || !names) { setLoaded(undefined); return; }
    let active = true;
    const next = new Map<string, string>();
    void (async () => {
      let bytes = 0;
      for (const path of names.split("\n")) {
        try {
          const data = await invoke<string>({ action: "readGeneratedImage", site: root, collection, path });
          if (!active) return;
          if (!data.startsWith("data:image/png;base64,")) continue;
          bytes += data.length;
          if (bytes > 32 * 1024 * 1024) break;
          next.set(path, data);
        } catch { if (!active) return; } // Missing or replaced file. Keep the folder fallback.
      }
      if (active) setLoaded({ key: siteKey, names, images: next });
    })();
    return () => { active = false; };
  }, [root, siteKey, collection, invoke, names]);
  if (isolated || !root) return;
  const label = t("Select {folder} for image previews").replace("{folder}", folder);
  return {
    asset(site, name) {
      const path = localImagePath(name);
      return site === root && path ? images?.get(path) ?? files?.get(path) : undefined;
    },
    folder: <div className="image-folder">
      <input hidden type="file" multiple key={siteKey} ref={node => {
        input.current = node;
        node?.setAttribute("webkitdirectory", "");
      }} onChange={event => {
        const selected = new Map<string, File>();
        for (const file of Array.from(event.target.files ?? [])) {
          const path = file.webkitRelativePath;
          if (!path.startsWith(folder + "/") || file.size > 32 * 1024 * 1024) continue;
          const name = path.slice(folder.length);
          if (localImagePath(encodeURI(name)) === name) selected.set(name, file);
        }
        event.target.value = "";
        if (selected.size) setSelection({ key: siteKey, files: selected });
        else setStatus(t("No supported images found. Choose the site's {folder} folder.").replace("{folder}", folder));
      }} />
      <button type="button" className="text-btn" onClick={() => input.current?.click()}>
        <Icon name="folder" size={15} />{label}
      </button>
      {files && <button type="button" className="text-btn" onClick={() => setSelection(undefined)}>{t("Disconnect images")}</button>}
      <small>{t("Read-only for this session. No files are uploaded.")}</small>
    </div>,
    connected: !!files,
    // Keep the library picker available. In the editor, wait for the host
    // before asking the author for additional access to the image folder.
    needsFolder: !files && (!names || (loaded?.key === siteKey && loaded.names === names)) &&
      paths.some(path => !images?.has(path)),
  };
}
