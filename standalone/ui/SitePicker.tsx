import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Site } from "../../src";
import { explain, invoke, l, type Directory, type FolderReview, type SiteInfo } from "./api";
import { Icon } from "./Icon";
import type { View } from "./Library";

const engine = (framework: string) => framework === "astro" ? "Astro" : "Hugo";

export function SitePicker({ model, view, close }: { model: BlogWorkspace; view: View; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [directory, setDirectory] = useState<Directory>();
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [review, setReview] = useState<FolderReview>();
  const [remove, setRemove] = useState<SiteInfo>();
  const [picking, setPicking] = useState(false);
  const [name, setName] = useState("");
  const [framework, setFramework] = useState("astro");
  const [starter, setStarter] = useState(false);
  const existing = review?.framework;
  const busy = picking || model.busy;

  useEffect(() => {
    dialog.current?.showModal();
    void invoke<Directory>({ action: "sites" }).then(setDirectory, e => setError(explain(e)));
  }, []);

  function clearFolder() {
    if (review) void invoke({ action: "cancelFolder", confirmationId: review.confirmationId }).catch(() => {});
    setReview(undefined);
    setError("");
  }
  function cancel() {
    if (busy) return;
    clearFolder();
    if (remove) setRemove(undefined);
    else if (editing) {
      setEditing(false);
      setStarter(false);
      setName("");
    } else close();
  }
  async function browse() {
    setPicking(true);
    setError("");
    try {
      const result = await invoke<FolderReview | null>({ action: "pickFolder" });
      if (!result) return;
      clearFolder();
      setName(name && name !== review?.name && !result.framework ? name : result.name.slice(0, 50));
      setReview(result);
      setEditing(true);
    } catch (error) { setError(explain(error)); }
    finally { setPicking(false); }
  }
  function pick(site?: string) {
    if (site === model.root) return close();
    model.choose(async () => {
      try {
        const create = { name, framework, starter };
        const id = site ?? (await invoke<SiteInfo>(review
          ? { action: "confirmFolder", confirmationId: review.confirmationId, ...(existing ? { name } : create) }
          : { action: "createSite", ...create })).id;
        const next = await invoke<Site>({ action: "choose", site: id });
        close();
        view.browse("articles");
        return next;
      } catch (error) {
        // Confirmation is single use. Never turn a failed folder choice into a default site.
        if (review) {
          setReview(undefined);
          setEditing(false);
          setName("");
          setStarter(false);
          void invoke<Directory>({ action: "sites" }).then(setDirectory, () => {});
        }
        setError(explain(error));
        return null;
      }
    });
  }
  function forget() {
    if (!remove) return;
    void model.run(async () => {
      try {
        setDirectory(await invoke<Directory>({ action: "forgetFolder", site: remove.id }));
        setRemove(undefined);
        setError("");
      } catch (error) { setError(explain(error)); }
    });
  }

  const title = remove ? l("移除关联", "Remove link") : existing ? l("关联已有站点", "Link existing site") :
    editing ? l("新建站点", "New site") : l("切换站点", "Switch site");
  const chooseFolder = directory?.canPickFolder && <button type="button" className="btn" disabled={busy} onClick={browse}>
    <Icon name="folder" size={16} />{picking ? l("正在选择…", "Choosing…") : !editing ? l("打开已有站点", "Open existing site")
      : review ? l("更换目录", "Change folder") : l("选择目录", "Choose folder")}
  </button>;
  return <dialog ref={dialog} className="picker" onCancel={e => { e.preventDefault(); cancel(); }} aria-labelledby="sites-title">
    <header><h2 id="sites-title">{title}</h2>
      <button className="icon-btn" disabled={busy} onClick={() => { clearFolder(); close(); }} aria-label={t("Close")}><Icon name="close" /></button>
    </header>
    {error && <p role="alert">{error}</p>}
    {remove ? <>
      <p>{l("仅从列表移除关联，磁盘上的站点和文章会保留。", "Only the link will be removed. The site and articles will remain on disk.")}</p>
      <code className="folder-path">{remove.folder}</code>
      <div className="actions"><button className="btn" onClick={cancel} disabled={busy}>{t("Cancel")}</button>
        <button className="btn primary" onClick={forget} disabled={busy}>{title}</button>
      </div>
    </> : !editing ? <>
      {directory?.sites.map(item => <div key={item.id} className="site-row">
        <button className="site-item" onClick={() => pick(item.id)} disabled={busy || item.unavailable}>
          <Icon name={item.linked ? "folder" : "book"} /><span><b>{item.name}</b>
            <small>{engine(item.framework)} · {item.unavailable ? l("目录不可用", "Unavailable") :
              item.linked ? l("本机目录", "Linked folder") : l("工作区站点", "Managed site")}</small>
            {item.folder && <small className="folder-path" title={item.folder}>{item.folder}</small>}
          </span>
          {item.id === model.root && <Icon name="check" />}
        </button>
        {item.removable && item.id !== model.root &&
          <button className="icon-btn" title={l("移除关联", "Remove link")} aria-label={l("移除关联 ", "Remove link ") + item.name}
            disabled={busy} onClick={() => { setRemove(item); setError(""); }}><Icon name="close" size={16} /></button>}
      </div>)}
      <div className="site-options">{chooseFolder}
        <button className="btn primary" disabled={busy} onClick={() => { setEditing(true); setError(""); }}>
          <Icon name="add" size={16} />{l("新建站点", "New site")}</button>
      </div>
      <p className="hint">{directory?.canPickFolder
        ? l("已有 Astro 或 Hugo 站点？选择包含配置文件的目录即可。", "For an existing Astro or Hugo site, select the folder containing its configuration.")
        : l("已有站点可在启动时通过 --site 指定目录。", "Start with --site to open an existing site folder.")}</p>
    </> : <form onSubmit={e => { e.preventDefault(); if (!busy && name.trim()) pick(); }}>
      <div className="folder-choice">
        <div><b>{l("站点目录", "Site folder")}</b>{chooseFolder}</div>
        {review ? <code className="folder-path">{review.folder}</code> :
          <small>{l("默认保存在工作区。也可以选择一个空目录。", "Use the workspace or select an empty folder.")}</small>}
        {review && existing && <strong>{engine(existing)} · {review.collection} · {review.count} {l("篇文章", "articles")}</strong>}
      </div>
      <label>{l("站点名称", "Site name")}<input required maxLength={50} value={name} autoFocus disabled={busy}
        placeholder={l("我的写作空间", "My journal")} onChange={e => setName(e.target.value)} /></label>
      {!existing && <>
        <label>{l("文章结构", "Site structure")}<select value={framework} disabled={busy} onChange={e => setFramework(e.target.value)}>
          <option value="astro">Astro</option><option value="hugo">Hugo</option>
        </select></label>
        <label className="inline"><input type="checkbox" checked={starter} disabled={busy} onChange={e => setStarter(e.target.checked)} />
          {l("加入示例文章和插图", "Include sample articles and illustrations")}
        </label>
      </>}
      <p className="hint">{existing
        ? l("关联只记录位置和名称。保存文章或导入图片会写入原目录，不会自动推送或上线。", "Linking saves only the location and name. Saves and image imports write to the original folder. No automatic push or deployment.")
        : review ? l("将在这个空目录创建站点文件，Git 由你自行管理。", "Site files will be created in this empty folder. You manage Git.")
        : l("站点和 Git 副本仅保存在本机。", "The site and its Git replica stay on this computer.")}</p>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={cancel}>{t("Cancel")}</button>
        <button className="btn primary" disabled={!name.trim() || busy}>{existing ? l("关联并打开", "Link and open") : l("创建站点", "Create site")}</button>
      </div>
    </form>}
  </dialog>;
}
