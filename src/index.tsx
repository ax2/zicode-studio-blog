import { ArticlesConfigTab } from "./ArticlesConfigTab";
import { ScheduledSync } from "./ScheduledSync";
import { GitHubRelease } from "./GitHubRelease";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createStudioApp, type Invoke as StudioInvoke } from "@zicode/studio-sdk";
import { t } from "@zicode/studio-sdk";
import { homepagePicks, type Article, type Framework } from "./article";
import { BlogLinkCheck } from "./BlogLinkCheck";
import { articleSnapshot, editor, type BlogEdit as Edit } from "./articleEdit";
import { DraftCopy } from "./DraftCopy";
import { revealSource } from "./reveal-source";
import { BlogDraftPreview } from "./BlogDraftPreview";
import { BlogMarkdownEditor } from "./BlogMarkdownEditor";
import { BlogSitePreview } from "./BlogSitePreview";
import { readBlogDraft, retireBlogDraft, writeBlogDraft } from "./blogDraftRecovery";
import { TagAliases } from "./TagAliases";
import { IncomingLinks } from "./IncomingLinks";
import { LocalSiteBuild } from "./LocalSiteBuild";
import { LocalSitePublish } from "./LocalSitePublish";
import { messageForError, type PullDivergence, readPullDivergence } from "./messages";
import { ImageUsage } from "./ImageUsage";
import { type DefaultHomepage, SiteDetails } from "./SiteDetails";
import { SyncArticles } from "./SyncArticles";
import { bindCollection, currentSite, sameSite, siteIdentity } from "./siteIdentity";

export type Site = {
  root: string | null;
  name?: string;
  folder?: string;
  standalone?: boolean;
  nativeBuilder?: boolean;
  directAstro?: boolean;
  imageImport?: boolean;
  localReplica?: boolean;
  github?: boolean;
  repository?: string | null;
  branch?: string;
  direction?: "same" | "ahead" | "behind" | "diverged";
  head?: string;
  replicaHead?: string;
  staged?: boolean;
  paths: string[];
  framework?: Framework;
  collection?: string;
  collectionGuard?: boolean;
  catalog?: Record<string, ArticleSummary>;
  localCommitPaths?: string[] | null;
  upstreamChangedPaths?: string[] | null;
  defaultHomepage?: DefaultHomepage;
  localPublishing?: boolean;
  homepagePicks: boolean;
  siteSettings?: boolean;
  managedPicks?: string[];
  changedPaths: string[];
  pendingPush: boolean;
  pendingReview?: { reviewId: string; repository: string | null; branch: string; commit: string } | null;
  gitAvailable?: boolean;
};
type ArticleSummary = {
  title: string;
  lang?: string;
  description?: string;
  heroImage?: string;
  pubDate?: string;
  categories: string[];
  tags: string[];
  urlSlug?: string | null;
  customUrl?: string | null;
  draft?: boolean;
  pinned?: boolean;
  recommended?: boolean;
  offline?: boolean;
};

export type Request = {
  action: string;
  site?: string;
  collection?: string;
  path?: string;
  text?: string;
  expected?: string | null;
  confirmationId?: string;
  approved?: boolean;
  buildId?: string;
  previewDraft?: boolean;
  confirmDirect?: boolean;
  publicationId?: number;
  paths?: string[];
  owners?: string[];
  deletions?: string[];
};
export type Invoke = StudioInvoke<Request>;

function normalizeSearch(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase();
}

function ArticleStatusIcons({
  summary, workingChange, localCommit, upstreamChange, recommended,
}: {
  summary?: ArticleSummary;
  workingChange: boolean;
  localCommit: boolean;
  upstreamChange: boolean;
  recommended: boolean;
}) {
  const states = [
    ["▤", "Draft article", summary?.draft],
    ["✎", "Local article changes", workingChange],
    ["↑", "Local article commits awaiting push", localCommit],
    ["↓", "Article changed in last fetched upstream", upstreamChange],
    ["◆", "Pinned article", summary?.pinned],
    ["★", "Recommended article", recommended || summary?.recommended],
    ["⊘", "Article marked offline in source", summary?.offline],
    ["?", "Article deployment unknown", true],
  ] as const;
  return <span className="blog-article-statuses">
    {states.map(([icon, label, active]) => active && (
      <span key={label} role="img" aria-label={t(label)} title={t(label)}>{icon}</span>
    ))}
  </span>;
}

// Both hosts use the same edit sessions, conflict checks, recovery copies and build identities.
export function useBlogWorkspace(host: Invoke) {
  const [librarySettings, setLibrarySettings] = useState(() => location.hash === "#/blog/publishing/library");
  const [publishing, setPublishing] = useState(() => location.hash === "#/blog/publishing/library");
  function updatePublishingRoute(library: boolean) {
    if (library || location.hash === "#/blog/publishing/library") {
      const url = new URL(location.href);
      url.hash = library ? "/blog/publishing/library" : "";
      history.replaceState(history.state, "", url);
    }
  }
  useEffect(() => {
    const open = () => { setLibrarySettings(true); setPublishing(true); };
    window.addEventListener("zicode:blog-publishing", open);
    return () => window.removeEventListener("zicode:blog-publishing", open);
  }, []);
  const [site, setSite] = useState<Site | null>(null);
  const root = site?.root ?? "";
  const guardedCollection = site?.collectionGuard ? site.collection : undefined;
  const invoke = useMemo(() => bindCollection(host, root, guardedCollection), [host, root, guardedCollection]);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [preview, setPreview] = useState(false);
  const editorView = useRef<HTMLFormElement>(null);
  const markdown = useRef<HTMLTextAreaElement>(null);
  const editPosition = useRef<{
    panelTop: number;
    textTop: number;
    textLeft: number;
    start: number;
    end: number;
    locate?: boolean;
    direction: HTMLTextAreaElement["selectionDirection"];
  } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [recovery, setRecovery] = useState<ReturnType<typeof readBlogDraft>>(null);
  const [recoveryError, setRecoveryError] = useState(false);
  const draftSession = useRef<{ id: string; key?: string; replaced?: ReturnType<typeof readBlogDraft> } | null>(null);
  const [query, setQuery] = useState("");
  const [showArticleList, setShowArticleList] = useState(true);
  const articleListId = useId();
  const directoryHelpId = useId();
  const siteOperationsId = useId();
  const articleList = useRef<HTMLElement>(null);
  const articleListScroll = useRef(0);
  const [limit, setLimit] = useState(100);
  const [revision, setRevision] = useState(0);
  const [syncNeedsRefresh, setSyncNeedsRefresh] = useState(false);
  const [picks, setPicks] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [pullDivergence, setPullDivergence] = useState<PullDivergence | null>(null);
  const [busy, setBusy] = useState(false);
  const [builtSite, setBuiltSite] = useState<{ siteKey: string; id: string | null; previewId: string | null; active: boolean } | null>(null);
  const lock = useRef(false);

  const run = useCallback(async (work: () => Promise<void>, buildFramework?: Framework, confirmDiscard = false) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      if (confirmDiscard && !(await window.confirm(t("Discard unsaved article changes?")))) return;
      setStatus("");
      setPullDivergence(null);
      await work();
    } catch (error) {
      setStatus(t(messageForError(error, buildFramework)));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, []);
  const loadSite = useCallback(
    async (next: Site, source: "refresh" | "choose" = "refresh") => {
      // A refresh can race a folder change in another window. Only the folder
      // picker may change the destination of the editor's next write.
      if (site && source === "refresh" && !sameSite(site, next)) throw Error("blog_site_changed");
      setSite(next);
      setSyncNeedsRefresh(false);
      setRevision((previous) => previous + 1);
      setPicks(null);
      if (next.root && next.homepagePicks) {
        const raw = await invoke<string>({
          action: "read",
          site: next.root,
          path: "@homepagePicks",
        });
        homepagePicks(raw);
        setPicks(raw);
      }
    },
    [invoke, site],
  );
  useEffect(() => {
    if (!site) void run(async () => loadSite(await invoke<Site>({ action: "list" })));
  }, [site, invoke, run, loadSite]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useLayoutEffect(() => {
    if (showArticleList && articleList.current) {
      articleList.current.scrollTop = articleListScroll.current;
    }
  }, [showArticleList]);
  useLayoutEffect(() => {
    const panel = editorView.current;
    const text = markdown.current;
    const saved = editPosition.current;
    if (!panel || !text || !saved) return;
    if (preview) {
      panel.scrollTop = 0;
      return;
    }
    if (saved.locate) {
      revealSource(text, saved.start, saved.end);
      editPosition.current = null;
      return;
    }
    text.setSelectionRange(saved.start, saved.end, saved.direction);
    text.scrollTop = saved.textTop;
    text.scrollLeft = saved.textLeft;
    panel.scrollTop = saved.panelTop;
    editPosition.current = null;
  }, [preview]);

  function onLocate(start: number, end: number) {
    const saved = editPosition.current;
    if (!saved) return;
    editPosition.current = { ...saved, start, end, direction: "forward", locate: true };
    setPreview(false);
  }

  function togglePreview() {
    const panel = editorView.current;
    const text = markdown.current;
    if (!preview && panel && text) {
      editPosition.current = {
        panelTop: panel.scrollTop,
        textTop: text.scrollTop,
        textLeft: text.scrollLeft,
        start: text.selectionStart,
        end: text.selectionEnd,
        direction: text.selectionDirection,
      };
    }
    setPreview(!preview);
  }

  const framework = site?.framework ?? "astro";
  const siteKey = siteIdentity(site);
  async function refreshAfterWrite() {
    try {
      await reloadSync();
    } catch (error) {
      // The files have already changed. Retire old reviews even if listing failed.
      setRevision(previous => previous + 1);
      throw error;
    }
  }
  async function reloadSync() {
    // A write or failed push can leave the working tree or HEAD ahead of our last list.
    // Only a fresh listing of this site can restore the sync and release controls.
    if (site?.gitAvailable) setSyncNeedsRefresh(true);
    await loadSite(await invoke<Site>({ action: "list" }));
  }
  async function pushed(next: Site) {
    try {
      await loadSite(next);
      setStatus(t("Changes pushed"));
    } catch (error) {
      if (site && !sameSite(site, next)) setSyncNeedsRefresh(true);
      setStatus(`${t("Changes pushed")} · ${t(messageForError(error))}`);
    }
  }
  useLayoutEffect(() => {
    const session = draftSession.current;
    if (!root || !dirty || !edit || !session) return;
    try {
      session.key = writeBlogDraft(root, framework, edit, session.id, localStorage, site?.collection);
      // Only retire the previous copy once the new session has a durable backup.
      if (session.replaced) {
        retireBlogDraft(session.replaced);
        session.replaced = null;
      }
      setRecoveryError(false);
    } catch {
      setRecoveryError(true);
    }
  }, [dirty, edit, framework, root, site?.collection]);
  function navigate(work: () => Promise<void>) {
    void run(work, undefined, dirty);
  }
  function finishDraft() {
    const session = draftSession.current;
    try {
      if (session?.key) localStorage.removeItem(session.key);
      if (session?.replaced) retireBlogDraft(session.replaced);
    } catch {
      // Saving or discarding succeeded even if an old backup cannot be removed.
    }
    draftSession.current = null;
    setConflict(false);
    setRecovery(null);
    setRecoveryError(false);
    setDirty(false);
  }
  function open(path: string | null) {
    if (!site?.root) return;
    const root = site.root;
    navigate(async () => {
      const text =
        path === null ? null : await invoke<string>({ action: "read", site: root, path });
      const next = editor(path ?? "", text, framework);
      if (path === null && site.standalone) next.article.draft = true;
      // Keep the old recovery session until the next article is readable and valid.
      finishDraft();
      editPosition.current = null;
      draftSession.current = { id: crypto.randomUUID() };
      try {
        setRecovery(readBlogDraft(root, framework, path ?? "", localStorage, site.collection));
      } catch {
        setRecovery(null);
        setRecoveryError(true);
      }
      setEdit(next);
      setPreview(false);
    });
  }
  function field<K extends keyof Article>(key: K, value: Article[K]) {
    if (edit) {
      setEdit({ ...edit, article: { ...edit.article, [key]: value } });
      setDirty(true);
    }
  }
  async function save(copySlug?: string) {
    if (!edit || !site?.root) return;
    const snapshot = articleSnapshot(edit, framework, copySlug === undefined ? "save" : { copySlug });
    const next = editor(snapshot.path, snapshot.text, framework);
    try {
      if (site.collection && !guardedCollection) await currentSite(site, invoke);
      await invoke<string>({
        action: "save",
        site: site.root,
        ...snapshot,
      });
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      if (code === "blog_site_changed") {
        throw Error("The selected site changed. Your edits are still here. Restore the original article folder before saving.");
      }
      if (code === "blog_file_changed") {
        if (copySlug !== undefined) throw Error("A file with this name already exists. Choose another draft slug.");
        if (edit.original === null) throw Error("A file with this name already exists. Choose another article slug.");
        setConflict(true);
        throw Error("The article changed on disk. Your unsaved edits remain here. Save a draft copy to keep both versions.");
      }
      throw error;
    }
    finishDraft();
    draftSession.current = { id: crypto.randomUUID() };
    setEdit(next);
    const saved = copySlug === undefined ? t("Article saved locally") : t("Draft copy saved locally");
    try {
      await refreshAfterWrite();
      setStatus(saved);
    } catch (error) {
      // The write already succeeded; do not report the subsequent refresh as a failed save.
      setStatus(`${saved} · ${t(messageForError(error))}`);
    }
  }
  const paths = useMemo(() => {
    if (!site) return [];
    const search = normalizeSearch(query).trim();
    if (!search) return site.paths;
    const tokens = search.split(/\s+/u);
    return site.paths.filter((path) => {
      const info = site.catalog?.[path];
      const fields = [path, info?.title ?? "", info?.description ?? "", ...(info?.categories ?? []), ...(info?.tags ?? [])].map(normalizeSearch);
      return tokens.every((token) => fields.some((field) => field.includes(token)));
    });
  }, [site, query]);
  const article = edit?.article;
  const registerBuild = useCallback((id: string | null, active: boolean, previewId: string | null) =>
    setBuiltSite({ siteKey, id, previewId, active }), [siteKey]);
  const currentBuild = builtSite?.siteKey === siteKey ? builtSite : null;
  const previewBuildId = currentBuild?.previewId ?? currentBuild?.id ?? null;
  const homes = useMemo(() => new Set(site?.managedPicks ?? (picks ? homepagePicks(picks).slugs : [])), [site?.managedPicks, picks]);
  const workingChanges = useMemo(() => new Set(site?.changedPaths), [site?.changedPaths]);
  const localCommits = useMemo(() => new Set(site?.localCommitPaths), [site?.localCommitPaths]);
  const upstreamChanges = useMemo(() => new Set(site?.upstreamChangedPaths), [site?.upstreamChangedPaths]);
  const recommended = !!(edit && homes.has(edit.urlSlug));

  function choose(select: () => Promise<Site | null> = () => invoke<Site | null>({ action: "choose" })) {
    navigate(async () => {
      const next = await select();
      if (!next?.root) return;
      if (!site || !sameSite(site, next)) {
        finishDraft();
        setBuiltSite(null);
        setQuery("");
        setLimit(100);
        setShowArticleList(true);
        articleListScroll.current = 0;
        if (articleList.current) articleList.current.scrollTop = 0;
        setLibrarySettings(false);
        updatePublishingRoute(false);
        editPosition.current = null;
        setPreview(false);
        setEdit(null);
      }
      await loadSite(next, "choose");
    });
  }

  function restore() {
    const session = draftSession.current;
    if (!session || !edit || !recovery) return;
    session.replaced = recovery;
    if (recovery.edit.original !== edit.original) {
      setConflict(true);
      setStatus(t("The file changed since this copy. Save a draft copy to keep both versions."));
    }
    setEdit(recovery.edit);
    setRecovery(null);
    setDirty(true);
  }

  async function toggleHome() {
    if (!edit || picks === null) return;
    const next = homepagePicks(picks).toggle(edit.urlSlug);
    await invoke({ action: "save", site: root, path: "@homepagePicks", expected: picks, text: next });
    await refreshAfterWrite();
    setStatus(t("Homepage recommendations updated"));
  }

  return {
    librarySettings, setLibrarySettings, publishing, setPublishing, updatePublishingRoute,
    site, root, invoke, edit, setEdit, article, editorView, markdown, editPosition, preview, setPreview, onLocate, togglePreview,
    dirty, setDirty, conflict, recovery, recoveryError, restore, query, setQuery, showArticleList, setShowArticleList,
    articleListId, directoryHelpId, siteOperationsId, articleList, articleListScroll, limit, setLimit,
    revision, syncNeedsRefresh, picks, status, setStatus, pullDivergence, setPullDivergence, busy, run, loadSite,
    framework, siteKey, refreshAfterWrite, reloadSync, pushed, open, field, save, paths, choose, toggleHome,
    registerBuild, currentBuild, previewBuildId, homes, workingChanges, localCommits, upstreamChanges, recommended,
  };
}

export type BlogWorkspace = ReturnType<typeof useBlogWorkspace>;

export function Blog({ invoke: host, sceneId = "programming", isolated = false }: { invoke: Invoke; sceneId?: string; isolated?: boolean }) {
  const {
    librarySettings, setLibrarySettings, publishing, setPublishing, updatePublishingRoute,
    site, root, invoke, edit, setEdit, article, editorView, markdown, editPosition, preview, setPreview, onLocate, togglePreview,
    dirty, setDirty, conflict, recovery, recoveryError, restore, query, setQuery, showArticleList, setShowArticleList,
    articleListId, directoryHelpId, siteOperationsId, articleList, articleListScroll, limit, setLimit,
    revision, syncNeedsRefresh, picks, status, setStatus, pullDivergence, setPullDivergence, busy, run, loadSite,
    framework, siteKey, refreshAfterWrite, reloadSync, pushed, open, field, save, paths, choose, toggleHome,
    registerBuild, currentBuild, previewBuildId, homes, workingChanges, localCommits, upstreamChanges, recommended,
  } = useBlogWorkspace(host);
  return (
    <section className="blog-workspace" aria-label={t("Blog")}>
      <header>
        <h2>{t("Blog")}</h2>
        <span className="blog-site" title={root}>
          {root.split(/[\\/]/).pop()}
        </span>
        {site?.framework && (
          <span className="blog-framework" translate="no">
            {site.framework === "hugo" ? "Hugo" : "Astro"}
          </span>
        )}
        {!isolated && <button
          className="ui-button"
          aria-describedby={directoryHelpId}
          disabled={busy || currentBuild?.active}
          onClick={() => choose()}
        >
          {t("Choose blog folder")}
        </button>}
        {root && article && (
          <button
            type="button"
            className="ui-button blog-list-toggle"
            aria-controls={articleListId}
            aria-expanded={showArticleList}
            onClick={() => {
              if (showArticleList && articleList.current) {
                articleListScroll.current = articleList.current.scrollTop;
              }
              setShowArticleList(!showArticleList);
            }}
          >
            {t("Article list")}
          </button>
        )}
        {root && article && (
          <button
            type="button"
            className="ui-button"
            aria-pressed={preview}
            onClick={togglePreview}
          >
            {t("Markdown preview")}
          </button>
        )}
        {root && site?.localPublishing && (
          <BlogSitePreview
            key={JSON.stringify([siteKey, previewBuildId])}
            site={root}
            buildId={previewBuildId}
            invoke={invoke}
          />
        )}
        {!isolated && <button type="button" className="ui-button" aria-expanded={publishing} onClick={() => {
          setPublishing(!publishing);
          updatePublishingRoute(!publishing && librarySettings);
        }}>{t("Publishing settings")}</button>}
      </header>
      {!isolated && publishing && (site || librarySettings) && <section className="ui-card blog-publishing" aria-label={t("Publishing settings")}>
        {root ? <label className="settings-field">
          {t("Publishing profile")}
          <select className="ui-select" value={librarySettings ? "library" : "site"}
            onChange={event => {
              const library = event.target.value === "library";
              setLibrarySettings(library);
              updatePublishingRoute(library);
            }}>
            <option value="site">{root}</option>
            <option value="library">{t("Articles library")}</option>
          </select>
        </label> : <p>{t("Articles library")}</p>}
        <ArticlesConfigTab key={JSON.stringify([sceneId, root, librarySettings])}
          sceneId={sceneId} siteRoot={librarySettings ? "" : root} />
      </section>}
      {!isolated && <details className="blog-site-details blog-directory-help" open={!root || undefined}>
        <summary>{t("Which folder should I choose?")}</summary>
        <div id={directoryHelpId}>
          <p>{t("Choose the folder with the site configuration. If the site is inside a Git repository, choose the site folder inside it.")}</p>
          <ul>
            <li>{t("Astro uses astro.config.* and src/content/blog.")}</li>
            <li>{t("Hugo uses hugo.toml, hugo.yaml, hugo.yml or hugo.json and content/posts, content/post or content/blog.")}</li>
          </ul>
          <p>{t("Select the folder with the configuration above the article collection or generated output such as dist and public.")}</p>
        </div>
      </details>}
      {status && (
        <p role="status" className="blog-status">
          {status}
        </p>
      )}
      {!!pullDivergence?.paths?.length && (
        <details className="blog-status">
          <summary>
            {t("Files changed in both branches")} ({pullDivergence.paths.length})
          </summary>
          <ul aria-label={t("Files changed in both branches")}>
            {pullDivergence.paths.map((path) => (
              <li key={path}>
                <bdi translate="no">{path}</bdi>
              </li>
            ))}
          </ul>
        </details>
      )}
      {root && site && (
        <div className={article && !showArticleList ? "blog-layout blog-layout--hide-articles" : "blog-layout"}>
          <aside key={siteKey} id={articleListId} ref={articleList}>
            <div className="blog-filter">
              <input
                type="search"
                aria-label={t("Find articles, categories or tags")}
                placeholder={t("Find articles, categories or tags")}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setLimit(100);
                }}
              />
              <button className="ui-button" disabled={busy} onClick={() => open(null)}>
                {t("New article")}
              </button>
            </div>
            {!dirty && <TagAliases site={site} invoke={invoke} busy={busy} run={run}
              refresh={async updated => {
                const current = updated.find(item => item.path === edit?.path);
                if (current) setEdit(editor(current.path, current.text, framework));
                await refreshAfterWrite();
              }} />}
            <ul className="blog-files">
              {paths.slice(0, limit).map((path) => (
                <li key={path}>
                  <button
                    disabled={busy}
                    aria-current={path === edit?.path ? "page" : undefined}
                    title={path}
                    onClick={() => open(path)}
                  >
                    {site.catalog?.[path]?.title || path}
                  </button>
                  <ArticleStatusIcons
                    summary={site.catalog?.[path]}
                    workingChange={workingChanges.has(path) || (dirty && edit?.path === path)}
                    localCommit={localCommits.has(path)}
                    upstreamChange={upstreamChanges.has(path)}
                    recommended={homes.has(site.catalog?.[path]?.urlSlug ?? path.replace(/\.mdx?$/i, ""))}
                  />
                </li>
              ))}
            </ul>
            {paths.length === 0 && (
              <p role="status">{query.trim() ? t("No matching articles") : t("No articles yet")}</p>
            )}
            {paths.length > limit && (
              <button className="ui-button" onClick={() => setLimit(limit + 100)}>
                {t("Show more")}
              </button>
            )}
            {(site.defaultHomepage || site.gitAvailable !== undefined || site.localPublishing) && (
              <section className="blog-site-operations" aria-labelledby={siteOperationsId}>
                <h3 id={siteOperationsId}>{t("Site operations")}</h3>
                {(site.defaultHomepage || site.gitAvailable === false) && (
                  <SiteDetails
                    homepage={site.defaultHomepage}
                    recommendations={picks !== null}
                    gitAvailable={site.gitAvailable}
                  >
                    {site.localPublishing ? (
                      <>
                        {site.framework && (
                          <LocalSiteBuild
                            framework={site.framework}
                            site={root}
                            disabled={busy}
                            dirty={dirty}
                            invoke={invoke}
                            run={run}
                            onBuild={registerBuild}
                            revision={revision}
                            previewDraft={edit && !edit.path.endsWith(".mdx") ? edit : undefined}
                          />
                        )}
                        <LocalSitePublish
                          site={root}
                          buildId={currentBuild?.id ?? null}
                          revision={revision}
                          disabled={busy}
                          dirty={dirty}
                          invoke={invoke}
                          run={run}
                        />
                      </>
                    ) : undefined}
                  </SiteDetails>
                )}
                {root && <ImageUsage key={JSON.stringify([root, revision, dirty])} site={root} invoke={invoke} disabled={busy || dirty} />}
                {root && site?.gitAvailable && (
                  <button
                    className="ui-button"
                    disabled={busy || dirty}
                    onClick={() =>
                      void run(async () => {
                        let next: Site;
                        try {
                          next = await invoke<Site>({ action: "pull", site: root });
                        } catch (error) {
                          const divergence = readPullDivergence(error);
                          if (!divergence) throw error;
                          setPullDivergence(divergence);
                          let note = "";
                          if (divergence.paths === null)
                            note = t("Studio could not compare the files changed on both branches.");
                          else if (divergence.truncated) note = t("The file list is incomplete.");
                          else if (!divergence.paths.length) note = t("No shared file changes were found in this site.");
                          setStatus([t(divergence.message), note].filter(Boolean).join(" "));
                          return;
                        }
                        if (!sameSite(site, next)) throw Error("blog_site_changed");
                        editPosition.current = null;
                        setPreview(false);
                        setEdit(null);
                        await loadSite(next);
                        setStatus(t("Pulled latest articles"));
                      })
                    }
                  >
                    {t("Pull changes")}
                  </button>
                )}
                {root && site.gitAvailable && (
                  <ScheduledSync root={root} blocked={busy || dirty || !!edit} invoke={invoke}
                    refresh={next => run(() => loadSite(next))} />
                )}
                {syncNeedsRefresh ? (
                  <section className="ui-panel blog-sync-recovery" aria-label={t("Sync articles to GitHub")}>
                    <p>{t("Refresh Git status to check whether a local commit is waiting to be pushed.")}</p>
                    <button type="button" className="ui-button" disabled={busy || dirty} onClick={() => void run(reloadSync)}>
                      {t("Refresh blog Git status")}
                    </button>
                  </section>
                ) : (
                  <SyncArticles
                    key={JSON.stringify([root, revision, edit?.path, dirty, site.pendingReview?.reviewId])}
                    site={site}
                    activeArticle={edit?.original != null ? edit.path : null}
                    disabled={busy || dirty}
                    invoke={invoke}
                    run={run}
                    reload={reloadSync}
                    onPushed={pushed}
                  />
                )}
                {root && site.gitAvailable && (
                  <GitHubRelease
                    key={JSON.stringify([root, revision])}
                    site={root}
                    invoke={invoke}
                    disabled={busy || dirty}
                    needsSync={syncNeedsRefresh || site.pendingPush}
                    hasLocalChanges={site.changedPaths.length > 0}
                  />
                )}
              </section>
            )}
          </aside>
          {edit && article && (
            <form
              className="blog-editor"
              ref={editorView}
              onSubmit={(e) => {
                e.preventDefault();
                if (!preview) void run(save);
              }}
            >
              {preview && site && (
                <BlogLinkCheck
                  site={site}
                  source={edit.path || `${article.slug || "untitled"}.md`}
                  article={article}
                  sourceSlug={edit.urlSlug || article.slug}
                  customUrl={edit.customUrl}
                  invoke={invoke}
                  onLocate={onLocate}
                />
              )}
              {preview && <BlogDraftPreview title={article.title} body={article.body} onLocate={onLocate} />}
              {recovery && !dirty && !preview && (
                <div className="blog-recovery">
                  <span>{t("A local recovery copy is available.")}</span>
                  <button
                    className="ui-button"
                    type="button"
                    disabled={busy}
                    onClick={restore}
                  >
                    {t("Restore local copy")}
                  </button>
                </div>
              )}
              {recoveryError && !preview && <p role="status">{t("Local recovery storage is unavailable.")}</p>}
              <fieldset disabled={busy || preview} hidden={preview}>
                <div className="blog-fields">
                  <label>
                    {t("Title")}
                    <input
                      required
                      value={article.title}
                      onChange={(e) => field("title", e.target.value)}
                    />
                  </label>
                  <label>
                    {t("Article slug")}
                    <input
                      required
                      readOnly={edit.original !== null}
                      value={article.slug}
                      onChange={(e) => field("slug", e.target.value)}
                    />
                  </label>
                  <label>
                    {t("Description")}
                    <input
                      value={article.description}
                      onChange={(e) => field("description", e.target.value)}
                    />
                  </label>
                  <label>
                    {t("Publication date")}
                    <input
                      required={framework === "astro"}
                      value={article.pubDate}
                      onChange={(e) => field("pubDate", e.target.value)}
                    />
                  </label>
                  <label>
                    {t("Categories (comma separated)")}
                    <input
                      value={edit.categories}
                      title={t("Use double quotes around names containing commas.")}
                      onChange={(e) => {
                        setEdit({ ...edit, categories: e.target.value });
                        setDirty(true);
                      }}
                    />
                  </label>
                  <label>
                    {t("Tags (comma separated)")}
                    <input
                      value={edit.tags}
                      title={t("Use double quotes around names containing commas.")}
                      onChange={(e) => {
                        setEdit({ ...edit, tags: e.target.value });
                        setDirty(true);
                      }}
                    />
                  </label>
                </div>
                {site && edit.original !== null && !dirty && !preview && (
                  <IncomingLinks key={edit.path} site={site} path={edit.path} original={edit.original}
                    invoke={invoke} run={run} refresh={refreshAfterWrite} />
                )}
                <BlogMarkdownEditor textarea={markdown} value={article.body} onChange={(value) => field("body", value)} />
                {conflict && edit.original !== null && (
                  <DraftCopy edit={edit} framework={framework} onSave={slug => void run(() => save(slug))} />
                )}
                <footer>
                  {dirty && <span>{t("Unsaved changes")}</span>}
                  <label>
                    <input
                      type="checkbox"
                      checked={article.draft}
                      onChange={(e) => field("draft", e.target.checked)}
                    />
                    {t("Draft")}
                  </label>
                  <button className="ui-button" type="submit" disabled={!dirty}>
                    {t("Save article")}
                  </button>
                  {picks !== null && edit.original !== null && (
                    <button
                      className="ui-button"
                      type="button"
                      disabled={dirty || (!recommended && article.draft)}
                      onClick={() => void run(toggleHome)}
                    >
                      {t(recommended ? "Remove homepage recommendation" : "Feature on homepage")}
                    </button>
                  )}
                </footer>
              </fieldset>
            </form>
          )}
        </div>
      )}
    </section>
  );
}

export function setupBlogApp(invoke: Invoke, getSceneId: () => string = () => "programming", options: { isolated?: boolean } = {}) {
  return createStudioApp("blog.open", () => <Blog invoke={invoke} sceneId={getSceneId()} isolated={options.isolated} />);
}
