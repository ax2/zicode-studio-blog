import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace } from "../../src";
import { asset, explain, l } from "./api";
import { Icon } from "./Icon";

type Sources = { used: Record<string, string[]>; unused: string[] };
type Props = {
  model: BlogWorkspace;
  kind: "body" | "cover";
  selected: string;
  close(): void;
  apply(path: string, description: string): void;
};

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const invalid = () => reject(Error("blog_image_invalid"));
    reader.onerror = reader.onabort = invalid;
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : invalid();
    reader.readAsDataURL(file);
  });
}

export function ImagePicker({ model, kind, selected, close, apply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [choices, setChoices] = useState<string[]>([]);
  const [path, setPath] = useState("");
  const [file, setFile] = useState<File>();
  const [alt, setAlt] = useState(selected.replace(/\s+/g, " ").slice(0, 200));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { site, root, invoke } = model;
  const cover = kind === "cover";
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    const folder = model.framework === "astro" ? "public" : "static";
    void invoke<Sources>({ action: "imageUsage", site: root }).then(({ used, unused }) => {
      if (!active) return;
      const entries = [...Object.keys(used), ...unused].filter(item => item.startsWith(folder + "/"))
        .map(item => item.slice(folder.length)).filter(name => asset(root, name));
      setChoices(entries.sort());
    }, error => { if (active) setError(explain(error)); });
    return () => { active = false; };
  }, [invoke, root, model.framework]);
  function choose(next?: File) {
    setError("");
    if (!next) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(next.type) || next.size > 8 * 1024 * 1024) {
      setFile(undefined);
      setError(explain("blog_image_invalid"));
      return;
    }
    setPath("");
    setFile(next);
  }
  async function accept() {
    if (saving || (!path && !file)) return;
    setSaving(true);
    setError("");
    try {
      const name = file ? await invoke<string>({
        action: "importImage", site: root, collection: site?.collection, text: await readFile(file),
      }) : path;
      apply(name, alt.trim());
      close();
    } catch (error) { setError(explain(error)); setSaving(false); }
  }
  return <dialog className="picker media-picker" ref={dialog} aria-labelledby="image-title"
    onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
    <header><h2 id="image-title">{cover ? l("选择文章封面", "Choose a cover") : t("Insert image")}</h2>
      <button className="icon-btn" type="button" disabled={saving} onClick={close} aria-label={t("Close")}><Icon name="close" /></button>
    </header>
    <form onSubmit={event => { event.preventDefault(); void accept(); }}>
      {site?.imageImport && <>
        <input ref={input} hidden type="file" accept="image/png,image/jpeg,image/webp"
          onChange={event => { choose(event.target.files?.[0]); event.target.value = ""; }} />
        <button className="import-zone" type="button" disabled={saving} onClick={() => input.current?.click()}>
          <Icon name="image" size={19} /><span>{file ? file.name : l("从电脑选择图片", "Choose from computer")}</span>
          <small>PNG · JPEG · WebP　≤ 8 MiB</small>
        </button>
        {file && <p className="hint">{l("确认后原图会保存在站点的 uploads 目录。撤销文章编辑不会删除图片。", "Confirming saves the original in uploads. Undoing article edits keeps the file.")}</p>}
      </>}
      {choices.length > 0 && <div className="asset-list" aria-label={l("站点图片", "Site images")}>
        {choices.map(name => <button type="button" key={name} disabled={saving}
          aria-pressed={path === name} title={name} onClick={() => { setFile(undefined); setPath(name); setError(""); }}>
          <img src={asset(root, name)} loading="lazy" alt="" />
          <span>{name.split("/").at(-1)}</span>
        </button>)}
      </div>}
      {!cover && <>
        <label>{l("图片说明", "Alt text")}<input maxLength={200} value={alt} disabled={saving}
          placeholder={l("为看不到图片的读者描述画面", "Describe what the image shows")} onChange={e => setAlt(e.target.value)} /></label>
        {!file && <label>{l("图片地址", "Image address")}<input value={path} placeholder="/images/…"
          onChange={e => setPath(e.target.value)} disabled={saving} pattern="(https?://|/|[.]/).+" /></label>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button type="button" className="btn" disabled={saving} onClick={close}>{t("Cancel")}</button>
        <button className="btn primary" disabled={saving || (!path && !file)}>
          {cover ? l("设为封面", "Use as cover") : l("插入正文", "Insert into article")}</button>
      </div>
    </form>
  </dialog>;
}
