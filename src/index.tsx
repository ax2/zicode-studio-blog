import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createStudioApp, t, type StudioModels, type Invoke as StudioInvoke } from "@zicode/studio-sdk";
import { homepagePicks, type Article, type Framework } from "./article";
import { articleSnapshot, draftNameConflict, editor, type BlogEdit as Edit, type DraftTarget } from "./articleEdit";
import { revealSource } from "./reveal-source";
import { readBlogDraft, retireBlogDraft, writeBlogDraft } from "./blogDraftRecovery";
import { messageForError, type PullDivergence } from "./messages";
import type { DefaultHomepage } from "./SiteDetails";
import { bindCollection, currentSite, sameSite, siteIdentity } from "./siteIdentity";
import { useDesktopImages } from "./BlogImages";
import { usePullReadback } from "./PullReadback";
import { BlogWorkbench } from "./BlogWorkbench";
import { DesktopTools, DesktopStart } from "./BlogDesktop";

export type Site = {
  root: string | null;
  name?: string;
  folder?: string;
  standalone?: boolean;
  nativeBuilder?: boolean;
  directAstro?: boolean;
  imageImport?: boolean;
  generatedImages?: boolean;
  imageUsage?: boolean;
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
  managedPins?: string[];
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
  signal?: AbortSignal;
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

// Both hosts use the same edit sessions, conflict checks, recovery copies and build identities.
export function useBlogWorkspace(host: Invoke, models?: StudioModels) {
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
  const [sourceMode, setSourceMode] = useState(() => !("getClientRects" in document.createRange()));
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
  const articleList = useRef<HTMLDivElement>(null);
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
    setSourceMode(true);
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
  const readback = usePullReadback({
    site, edit, dirty, preview, invoke, loadSite,
    clearEditor() {
      editPosition.current = null;
      setPreview(false);
      setEdit(null);
    },
    showArticle(next, showPreview) {
      editPosition.current = null;
      setEdit(next);
      setPreview(showPreview);
    },
    invalidate() {
      setSyncNeedsRefresh(true);
      setRevision(previous => previous + 1);
    },
  });
  async function pushed(next: Site | null, message = t("Changes pushed")) {
    if (!next) {
      setSyncNeedsRefresh(true);
      setRevision(previous => previous + 1);
      const result = t(site?.localReplica ? "Synced to the local replica only." : "Pushed to GitHub. Deployment has not been verified.");
      setStatus(result + " " + t("Local refresh failed. Refresh Git status in Version sync."));
      return;
    }
    try {
      await loadSite(next);
      setStatus(message);
    } catch (error) {
      setSyncNeedsRefresh(true);
      setStatus(`${message} · ${t(messageForError(error))}`);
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
    readback.reset();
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
      if (path === null) next.article.draft = true;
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
  async function save(copy?: DraftTarget, intent: "save" | "publish" | "unpublish" = "save") {
    if (!edit || !site?.root) return;
    const snapshot = articleSnapshot(edit, framework, copy ?? intent);
    const next = editor(snapshot.path, snapshot.text, framework);
    try {
      if (copy?.topLevel || (site.collection && !guardedCollection)) await currentSite(site, invoke);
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
      const unavailable = code === "blog_invalid_path" || code === "blog_read_failed";
      if (edit.original !== null && (unavailable || ["blog_file_readonly", "blog_replace_denied", "blog_file_busy",
        "blog_folder_write_denied", "blog_disk_full", "blog_write_failed", "blog_file_changed"].includes(code))) {
        setConflict(true);
        setPreview(false);
        if (unavailable && !copy) {
          throw Error("Cannot read the original file. Your edits are still here. Save a draft copy to keep them.");
        }
      }
      if (code === "blog_file_changed") {
        if (copy) throw Error(draftNameConflict);
        if (edit.original === null) throw Error("A file with this name already exists. Choose another article slug.");
        throw Error("The article changed on disk. Your unsaved edits remain here. Save a draft copy to keep both versions.");
      }
      throw error;
    }
    finishDraft();
    draftSession.current = { id: crypto.randomUUID() };
    setEdit(next);
    const saved = copy ? t("Draft copy saved locally") : t("Article saved locally");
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
    site, root, invoke, models, edit, setEdit, article, editorView, markdown, editPosition, preview, setPreview, sourceMode, setSourceMode, onLocate, togglePreview,
    dirty, setDirty, conflict, recovery, recoveryError, restore, query, setQuery, showArticleList, setShowArticleList,
    articleListId, directoryHelpId, siteOperationsId, articleList, articleListScroll, limit, setLimit,
    revision, syncNeedsRefresh, picks, status, setStatus, pullDivergence, setPullDivergence, busy, run, loadSite,
    framework, siteKey, refreshAfterWrite, readback, reloadSync, pushed, open, field, save, paths, choose, toggleHome,
    registerBuild, currentBuild, previewBuildId, homes, workingChanges, localCommits, upstreamChanges, recommended,
  };
}

export type BlogWorkspace = ReturnType<typeof useBlogWorkspace>;

export function Blog({ invoke: host, sceneId = "programming", isolated = false, models }: { invoke: Invoke; sceneId?: string; isolated?: boolean; models?: StudioModels }) {
  const model = useBlogWorkspace(host, models);
  const media = useDesktopImages(model, isolated);
  return <BlogWorkbench model={model} media={media} isolated={isolated} empty={<DesktopStart model={model} isolated={isolated} />}>
    {view => <DesktopTools key={model.siteKey} model={model} media={media} sceneId={sceneId} view={view} isolated={isolated} />}
  </BlogWorkbench>;
}

export function setupBlogApp(invoke: Invoke, getSceneId: () => string = () => "programming", options: { isolated?: boolean; models?: StudioModels } = {}) {
  return createStudioApp("blog.open", () => <Blog invoke={invoke} sceneId={getSceneId()} isolated={options.isolated} models={options.models} />);
}
