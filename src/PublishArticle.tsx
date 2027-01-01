import { useEffect, useState } from "react";
import { t } from "@zicode/studio-sdk";
import { ASTRO_PRIVATE_TAG, type View } from "./BlogLibrary";
import { Icon } from "./BlogIcon";
import { filename, pushReviewed, type Review } from "./SyncArticles";
import { parseTerms } from "./articleTerms";
import { messageForError } from "./messages";
import type { BlogWorkspace, Site } from "./index";

type Props = { model: BlogWorkspace; view: View; isolated?: boolean; close(): void };
type Plan = Review & { repository?: string; branch?: string };

function blocker({ site, article, edit, busy: modelBusy, syncNeedsRefresh, recovery, dirty, framework, conflict }: BlogWorkspace, isolated?: boolean) {
  if (!site || !edit || !article) return "";
  if (isolated) return "This isolated sample allows local checks only. External publishing is disabled.";
  if (!site.gitAvailable) return site.standalone
    ? "Save locally, then restart with Start-StudioBlog-GitHub.cmd and select the trusted repository folder containing .git."
    : "Git sync is unavailable. Check Git and the repository, then reopen this folder. You can still edit articles locally.";
  if (site.github && !site.repository) return "Choose a repository with a GitHub origin.";
  if (syncNeedsRefresh) return modelBusy ? "Checking files…" : "Refresh Git status to check the push target before retrying.";
  if (site.pendingPush) return "A commit is waiting. Retry it in Version sync before publishing another article.";
  if (site.staged) return "Finish the staged changes in Git first.";
  if (conflict || (recovery && !dirty)) return "Resolve the local draft before publishing.";
  if (site.catalog?.[edit.path]?.offline || Date.parse(article.pubDate) > Date.now())
    return "Check the offline status and publication date before publishing.";
  try {
    if (framework === "astro" && parseTerms(edit.tags, article.tags).some(tag => tag.trim() === ASTRO_PRIVATE_TAG))
      return "Remove the private tag in Properties before publishing.";
  } catch (error) { return messageForError(error); }
  return "";
}

export function PublishArticle(props: Props) {
  const [withdraw, setWithdraw] = useState(false);
  const { revision, dirty } = props.model;
  return <ArticleReview key={JSON.stringify([revision, dirty, withdraw])} {...props}
    withdraw={withdraw} changeMode={setWithdraw} />;
}

function ArticleReview({ model, view, isolated, close, withdraw, changeMode }: Props & {
  withdraw: boolean; changeMode(value: boolean): void;
}) {
  const { article, edit, site, invoke, root, busy, run, dirty, currentBuild } = model;
  const [review, setReview] = useState<Plan>();
  const [error, setError] = useState("");
  const blocked = blocker(model, isolated);
  const saveFirst = dirty || edit?.original === null || article?.draft !== withdraw;
  const ready = !blocked && !saveFirst;
  const path = edit?.path;
  const original = edit?.original;
  const disabled = busy || !!currentBuild?.active;

  useEffect(() => {
    setReview(undefined);
    setError("");
    if (!ready || !path) return;
    let active = true;
    async function check(articlePath: string) {
      const plan = await invoke<Plan>({ action: "preview", site: root, paths: [articlePath] });
      if (!active) return;
      if (withdraw && plan.paths.some(key => key !== articlePath))
        throw Error("Unpublishing requires an article-only change. Review related files in Version sync.");
      if (!plan.reviewId || plan.deletions.length || plan.paths.some(key => key !== articlePath && !key.startsWith("@asset/")))
        throw Error("Review deletions or other files in Version sync.");
      if (await invoke<string>({ action: "read", site: root, path: articlePath }) !== original)
        throw Error("blog_file_changed");
      if (active) setReview(plan);
    }
    void check(path).catch(reason => { if (active) setError(messageForError(reason)); });
    return () => { active = false; };
  }, [invoke, root, ready, path, original, withdraw]);

  if (!article || !site || !edit) return null;
  const local = site.localReplica;
  async function confirm() {
    if (!ready || !path || !review?.paths.length) return;
    let next: Site | null;
    try {
      if (await invoke<string>({ action: "read", site: root, path }) !== original) throw Error("blog_file_changed");
      next = await pushReviewed(invoke, { site: root, owners: [path], paths: review.paths,
        deletions: [], confirmationId: review.reviewId });
    } catch (reason) {
      try { await model.reloadSync(); } catch { /* Keep the original failure. */ }
      throw reason;
    }
    close();
    if (withdraw) {
      await model.pushed(next, t(local ? "Draft synced to the local replica. Rebuild and review removal before delivery." :
        "Draft pushed. Rebuild and approve this removal before checking the live page."));
      return;
    }
    await model.pushed(next, t(local ? "Synced to the local replica only." : "Pushed to GitHub. Deployment has not been verified."));
  }

  return <section className="article-publish" aria-label={t(withdraw ? "Unpublish article" : "Publish article")}>
    <div><strong>{article.title || t("New draft")}</strong>
      {!blocked && original != null && (withdraw || !article.draft || site.changedPaths?.includes(edit.path)) &&
        <button type="button" className="text-btn" disabled={disabled} onClick={() => changeMode(!withdraw)}>
          {t(withdraw ? "Back to publishing" : "Unpublish article")}
        </button>}
      <button className="icon-btn" aria-label={t("Close")} onClick={close}><Icon name="close" /></button>
    </div>
    {blocked ? <p>{t(blocked)}</p> : <>
      {withdraw && <p>{t("Save this article as a draft. Its source and images stay on disk. Only this file will sync. Review the rebuilt site to remove the public page.")}</p>}
      <p>{t(local ? "Rehearsal only. This updates the local replica." :
        withdraw ? "The public page stays available until the server accepts the removal." :
        "Only this article and its related files will be pushed. A configured deployment may run automatically.")}</p>
      {ready && (error ? <p role="alert">{t(error)}</p> : !review ? <p role="status">{t("Checking files…")}</p> :
        !review.paths.length ? <p>{t("No changes to push for this article.")}</p> : <>
          {!local && <bdi translate="no">{[review.repository ?? site.repository, review.branch ?? site.branch].filter(Boolean).join(" · ")}</bdi>}
          <ul aria-label={t("Files to sync")}>{review.paths.map(key =>
            <li key={key}><bdi translate="no">{filename(key, site.collection)}</bdi></li>)}</ul>
        </>)}
    </>}
    <div>
      {view.panel !== "publish" && <button className="text-btn" onClick={() => view.show("publish")}>{t("Site publishing")}</button>}
      {!busy && !isolated && site.gitAvailable && (error || blocked) &&
        <button className="text-btn" onClick={() => view.show("sync")}>{t("Open Version sync")}</button>}
      {!blocked && saveFirst && <button className="btn primary" disabled={disabled}
        onClick={() => void run(() => model.save(undefined, withdraw ? "unpublish" : "publish"))}>
        {t(withdraw ? "Save as draft and review" : article.draft ? "Clear draft, save and review" : "Save and review")}
      </button>}
      {ready && !!review?.paths.length && <button className="btn primary" disabled={disabled} onClick={() => void run(confirm)}>
        {t(withdraw ? (local ? "Sync draft to local replica" : "Confirm draft push to GitHub") :
          local ? "Sync to local replica" : "Confirm push to GitHub")}
      </button>}
    </div>
  </section>;
}
