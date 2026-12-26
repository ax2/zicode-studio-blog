import { useEffect, useRef } from "react";
import { l, readableTime } from "../api";
import { Icon } from "../Icon";
import { Report } from "./ManagementHealth";
import { SettingsDiff } from "./SettingsDiff";
import type { Review, SiteConfig, SiteData, SiteSection, SyncReview } from "./types";

type Mode = "review" | "discard" | "history" | "sync";
type Props = {
  mode: Mode; data: SiteData; value: SiteConfig; review?: Review;
  sync?: SyncReview; adopt(): void;
  close(): void; confirm(): void; restore(id: string): void; go(section: SiteSection): void; busy: boolean;
};


export function ReviewSettings({ mode, data, value, review, close, confirm, restore, go, busy, sync, adopt }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const counts = sync?.articleCheck;
  const blocked = !!counts && counts.matched !== counts.total;
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="sm-review-heading" className="sm-modal review-dialog"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <header><h2 id="sm-review-heading">{mode === "history" ? l("设置历史", "Settings history") :
      mode === "sync" ? l("核对 GitHub 设置", "Review GitHub settings") :
      mode === "discard" ? l("放弃未保存的修改？", "Discard unsaved changes?") : l("核对站点修改", "Review site changes")}</h2>
      <button className="icon-btn" aria-label={l("关闭", "Close")} onClick={close} disabled={busy}><Icon name="close" /></button></header>
    <div className="sm-review-body">
      {mode === "sync" && sync ? <>
        <p><strong>{sync.repository}</strong> · main · <code>{sync.head.slice(0, 10)}</code></p>
        <code>{sync.path}</code>
        {counts && <div className={blocked ? "sm-alert" : "sm-notice"} role={blocked ? "alert" : "status"}>
          <strong>{l("选文版本匹配", "Matching article versions")} · {counts.matched} / {counts.total}</strong>
          <div>{blocked ? l("部分选文未通过核对。请先处理下方引用，再重新核对。", "Resolve the article references below, then check again.")
            : l("仅核对本机设置引用的文章。此操作不会上传原文。", "Only articles referenced by the local settings were checked. No article text is uploaded.")}</div>
        </div>}
        {sync.sections.length === 0 ? <p>{l("设置已一致，无需提交。", "Settings are up to date.")}</p> : <>
          <p>{l("下方减号表示 GitHub 上的内容，加号表示本机已保存的内容。提交只更新上述文件，文章和线上站点保持不变。",
            "Minus shows GitHub, plus shows your saved copy. Only this file is committed. Articles and the live site stay unchanged.")}</p>
          {sync.conflict && <p role="alert" className="sm-alert">{l("远端已有其他修改，不能直接覆盖。可载入 GitHub 草稿，核对后再保存。",
            "Remote settings diverged. Load a draft from GitHub and review it before saving.")}</p>}
          <SettingsDiff before={sync.value} after={value} sections={sync.sections} />
        </>}
        {(!!sync.sections.length || blocked || sync.health.errors.length > 0) &&
          <Report health={sync.health} go={section => { close(); go(section); }} />}
      </> : mode === "history" ? <>
        <p>{l("保留最近 10 份本机设置。选取后先载入草稿，核对并保存才会替换当前配置。", "Open one of the last 10 local versions as a draft. Review and save it to replace your settings.")}</p>
        {data.history.map(item => <div key={item.id} className="sm-line"><span>{readableTime(item.at)} · <code>{item.hash.slice(0, 10)}</code></span>
          <button disabled={busy} className="btn" onClick={() => restore(item.id)}>{l("载入草稿", "Load draft")}</button></div>)}
      </> : <>
        {mode === "review" && review && <>
          <p>{l("仅更新当前站点的设置文件。原配置将保存在本机，文章和线上内容保持不变。",
            "Only this site's settings file changes. A local copy is kept. Articles and live content stay unchanged.")}</p>
          <code>src/data/studio-site.json · {data.hash.slice(0, 10)}</code>
          <SettingsDiff before={data.value} after={value} sections={review.sections} />
          <Report health={review.health} go={section => { close(); go(section); }} />
        </>}
        {mode === "discard" && <p>{l("将恢复上次读取的配置，当前草稿无法找回。", "The draft will be lost. The last loaded settings will be restored.")}</p>}
      </>}
    </div>
    {mode !== "history" && <footer className="sm-actions">
      {mode === "sync" && sync ? <>
        <button disabled={busy} className="btn" onClick={close}>{l("关闭", "Close")}</button>
        {!!sync.sections.length && <button disabled={busy} className="btn" onClick={adopt}>
          {l("载入 GitHub 草稿", "Load GitHub draft")}</button>}
        {sync.confirmationId && !blocked && <button disabled={busy} className="btn primary" onClick={confirm}>
          {l("确认提交设置", "Commit settings")}</button>}
      </> : <>
        <button className="btn" disabled={busy} onClick={close}>{l("继续编辑", "Continue editing")}</button>
        {(mode === "discard" || !!review?.confirmationId) &&
          <button className={"btn " + (mode === "review" ? "primary" : "sm-danger")} disabled={busy} onClick={confirm}>
            {mode === "review" ? l("确认保存到本机", "Save locally") : l("放弃修改", "Discard changes")}</button>}
      </>}
    </footer>}
  </dialog>;
}
