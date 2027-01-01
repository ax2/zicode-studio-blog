import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Site } from "./index";
import { articleSnapshot, draftNameConflict, type DraftTarget } from "./articleEdit";
import { draftScope, missingBlogDrafts, retireBlogDraft, type Backup } from "./blogDraftRecovery";
import { Icon } from "./BlogIcon";
import { DraftCopy } from "./DraftCopy";
import { messageForError } from "./messages";
import { currentSite } from "./siteIdentity";

type Props = { model: BlogWorkspace; site: Site };

export function MissingDrafts({ model, site, showList }: Props & { showList(): void }) {
  const { root, framework } = model;
  const readCopies = useCallback(() => {
    try { return missingBlogDrafts(root, framework, site.paths, site.collection); }
    catch { return []; } // Private storage may be disabled.
  }, [root, framework, site]);
  const [copies, setCopies] = useState<Backup[]>([]);
  // Keep the selected copy stable, even if another window updates storage.
  const [review, setReview] = useState<Backup[]>();
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const scope = draftScope(root, framework);
    setCopies(readCopies());
    function refresh(event: StorageEvent) {
      if (!event.key || event.key.startsWith(scope)) setCopies(readCopies());
    }
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, [root, framework, readCopies]);
  if (!copies.length && !review) return null;
  return <>
    <button type="button" className="notice recover-drafts" ref={trigger} disabled={model.busy}
      aria-haspopup="dialog" onClick={() => { showList(); setReview(copies); }}>
      <Icon name="draft" size={17} />{t("Recover local drafts")} ({(review ?? copies).length})
    </button>
    {review && <Review model={model} site={site} copies={review} close={saved => {
      setReview(undefined);
      setCopies(readCopies());
      if (saved || !copies.length) model.articleList.current?.closest(".library")?.querySelector("input")?.focus();
      else trigger.current?.focus();
    }} />}
  </>;
}

function Review({ model, site, copies, close }: Props & { copies: Backup[]; close(saved: boolean): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState("");
  const copy = copies[index];
  const { framework, root, busy, invoke } = model;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (error) alert.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);

  function dismiss(saved = false) {
    dialog.current?.close();
    close(saved);
  }

  function save(target: DraftTarget) {
    void model.run(async () => {
      setError("");
      try {
        const snapshot = articleSnapshot(copy.edit, framework, target);
        const current = await currentSite(site, invoke);
        if (current.paths.includes(copy.edit.path) || localStorage.getItem(copy.key) !== copy.raw) {
          setError(t("The article or recovery copy changed. Refresh the article list and review it again."));
          return;
        }
        // Saving this separate copy must not end or replace the active editing session.
        await invoke({ action: "save", site: root, ...snapshot });
      } catch (reason) {
        const code = reason instanceof Error ? reason.message : String(reason);
        setError(t(code === "blog_file_changed" ? draftNameConflict : messageForError(reason)));
        return;
      }
      let message = t("Draft copy saved locally");
      try { retireBlogDraft(copy); }
      catch { message += " · " + t("Local recovery storage is unavailable."); }
      dismiss(true);
      try { await model.refreshAfterWrite(); }
      catch (reason) { message += " · " + t(messageForError(reason)); }
      model.setStatus(message);
    });
  }

  return <dialog ref={dialog} className="review-dialog missing-drafts" aria-label={t("Recover local drafts")}
    onChange={() => setError("")} onCancel={event => { event.preventDefault(); if (!busy) dismiss(); }}>
    <header><h2>{t("Recover local drafts")}</h2>
      <button type="button" className="icon-btn" aria-label={t("Close")} disabled={busy} onClick={() => dismiss()}>
        <Icon name="close" />
      </button>
    </header>
    <p>{t("The original file is missing. Check the local copy before saving.")}</p>
    {copies.length > 1 && <select aria-label={t("Local copies")} value={index} disabled={busy}
      onChange={event => setIndex(Number(event.target.value))}>
      {copies.map(({ key, edit, changedAt }, i) => <option key={key} value={i}>
        {i + 1}. {edit.article.title || edit.path} · {new Date(changedAt).toLocaleString()}
      </option>)}
    </select>}
    {copies.length === 1 && <div><strong>{copy.edit.article.title}</strong> <small>{new Date(copy.changedAt).toLocaleString()}</small></div>}
    <p>{t("Original file")} <code translate="no">{copy.edit.path}</code></p>
    <DraftCopy key={copy.key} edit={copy.edit} framework={framework} onSave={save} missing disabled={busy} />
    {error && <p ref={alert} role="alert">{error}</p>}
  </dialog>;
}
