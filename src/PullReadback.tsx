import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Invoke, Site } from "./index";
import { editor, type BlogEdit } from "./articleEdit";
import { sameSite } from "./siteIdentity";

type Target = { path?: string; preview: boolean };
type Options = {
  site: Site | null;
  edit: BlogEdit | null;
  dirty: boolean;
  preview: boolean;
  invoke: Invoke;
  loadSite(next: Site): Promise<void>;
  clearEditor(): void;
  showArticle(edit: BlogEdit, preview: boolean): void;
  invalidate(): void;
};

const refreshFailed = "blog_git_pulled_refresh";

export function usePullReadback({ site, edit, dirty, preview, invoke, loadSite, clearEditor, showArticle, invalidate }: Options) {
  // Retain only the position to resume. Never offer old text as the new disk revision.
  const [pending, setPending] = useState<Target | null>(null);
  const target: Target = { path: edit?.path, preview };
  const blocked = dirty || edit?.original === null;

  function pause(resume: Target): never {
    clearEditor();
    setPending(resume);
    throw Error(refreshFailed);
  }

  async function refresh(next: Site, resume = target) {
    if (!site?.root || !sameSite(site, next) || blocked) throw Error("blog_site_changed");
    try {
      await loadSite(next);
      const { path } = resume;
      if (path && next.paths.includes(path)) {
        const text = await invoke<string>({ action: "read", site: site.root, path });
        if (text !== edit?.original) showArticle(editor(path, text, site.framework ?? "astro"), resume.preview);
      } else if (path) clearEditor();
      setPending(null);
    } catch {
      pause(resume);
    }
  }

  async function pull(action: "pull" | "scheduledPull") {
    if (!site?.root || blocked || pending) throw Error("blog_git_dirty");
    let next: Site;
    try {
      next = await invoke<Site>({ action, site: site.root });
    } catch (error) {
      // The standalone host can report that Git finished but listing the checkout failed.
      if (error instanceof Error && error.message === refreshFailed) {
        // With a fresh listing, loadSite already retires old approvals. A failed
        // article read alone should not keep Git blocked after opening another file.
        invalidate();
        pause(target);
      }
      throw error;
    }
    await refresh(next);
    return next;
  }

  async function retry() {
    if (!pending || blocked || edit) throw Error("blog_site_changed");
    await refresh(await invoke<Site>({ action: "list" }), pending);
  }

  return { blocked, pending, pull, refresh, retry, reset: () => setPending(null) };
}

export function PullRecovery({ model }: { model: BlogWorkspace }) {
  const { readback, busy, dirty, run, setStatus } = model;
  return <section className="notice blog-sync-recovery pull-readback" aria-label={t("Local refresh")}>
    <strong>{t("Sync finished. The local articles could not be reloaded.")}</strong>
    {readback.pending?.path && <bdi translate="no">{readback.pending.path}</bdi>}
    <span>{t("Retry reads local files only. It will not pull or push changes.")}</span>
    <button type="button" className="btn" disabled={busy || dirty || !!model.currentBuild?.active}
      onClick={() => void run(async () => {
        await readback.retry();
        setStatus(t("Local articles refreshed"));
      })}>{t("Retry local refresh")}</button>
  </section>;
}
