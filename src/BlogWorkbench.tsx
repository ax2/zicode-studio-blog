import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace } from "./index";
import { Icon } from "./BlogIcon";
import { Editor, type MediaTools } from "./BlogWriting";
import { Library, Navigation, latest, siteLabel, type Filter, type Panel, type SiteChooser, type View } from "./BlogLibrary";

type Props = {
  model: BlogWorkspace;
  isolated?: boolean;
  theme?: string;
  toggleTheme?(): void;
  SitePicker?: SiteChooser;
  media?: MediaTools;
  recent?: { read(site: string): string; remember(site: string, path: string): void };
  empty?: ReactNode;
  children(view: View, lock: (blocked: boolean) => void): ReactNode;
};

export function BlogWorkbench({ model, theme, toggleTheme, SitePicker, media, isolated, recent, empty, children }: Props) {
  const { edit, site, root, dirty, busy, status, siteKey } = model;
  const area = useRef<HTMLElement>(null);
  const [mobile, setMobile] = useState<View["mobile"]>("list");
  const [panel, setPanel] = useState<Panel>(model.librarySettings && !isolated ? "settings" : "editor");
  const [filter, setFilter] = useState<Filter>("articles");
  const [terms, setTerms] = useState({ category: "", tag: "" });
  const focus = !model.showArticleList;
  function setFocus(enabled: boolean) {
    if (enabled && model.articleList.current) model.articleListScroll.current = model.articleList.current.scrollTop;
    model.setShowArticleList(!enabled);
  }
  const [placementView, setPlacementView] = useState<View["placementView"]>();
  const [locked, lock] = useState(false);
  const lastSite = useRef("");
  const navFrom = useRef<View["mobile"]>("list");

  // The publishing panel polls while visible. Keep a running build observable
  // after returning to write so site switching becomes available when it finishes.
  const watching = !!SitePicker && panel !== "publish" && model.currentBuild?.active;
  useEffect(() => {
    if (!watching || !root) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await model.invoke<{ state: string; buildId?: string; previewBuildId?: string }>({
          action: model.framework + "BuildStatus", site: root,
        });
        if (cancelled) return;
        if (!["running", "cancelling"].includes(result.state)) {
          model.registerBuild(result.buildId ?? null, false, result.previewBuildId ?? null);
          return;
        }
      } catch { /* A transient failure must not forget the active build. */ }
      if (!cancelled) timer = setTimeout(poll, 1200);
    }
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [watching, root, model.framework, model.invoke, model.registerBuild]);

  function show(next: Panel) {
    if (locked && panel !== next) {
      setMobile("editor");
      model.setStatus(t("Save or discard the pending site settings first."));
      return false;
    }
    if (model.publishing && next !== "settings") {
      model.setPublishing(false);
      model.updatePublishingRoute(false);
    }
    if (panel !== next) setPlacementView(undefined);
    setPanel(next);
    setFocus(false);
    setMobile(next === "editor" && !edit && !model.readback.pending ? "list" : "editor");
    if (panel !== next) model.setStatus("");
    return true;
  }
  function browse(next: Filter, tag = "") {
    if (!show("editor")) return;
    setFilter(next);
    setMobile("list");
    model.setQuery("");
    setTerms({ category: "", tag });
    model.setLimit(100);
  }
  function create() {
    if (busy || !root) return;
    if (!show("editor")) return;
    setMobile("editor");
    model.open(null);
  }
  function openArticle(path: string) {
    if (busy) return;
    if (!show("editor")) return;
    setMobile("editor");
    // Returning from the list must not ask to discard this same draft.
    // An explicit re-open after a disk conflict still offers a guarded reload.
    if (edit?.path !== path || (model.conflict && mobile === "editor")) model.open(path);
  }
  const view: View = { panel, filter, mobile, show, browse, create, openArticle, locked, placementView, terms, setTerms,
    backToList() { setFocus(false); setMobile("list"); },
    placements: SitePicker ? area => { if (show("manage")) setPlacementView(area); } : undefined };
  useEffect(() => {
    if (!isolated && model.publishing && model.librarySettings) {
      setPanel("settings");
      setMobile("editor");
      model.setShowArticleList(true);
    }
  }, [isolated, model.publishing, model.librarySettings, model.setShowArticleList]);
  useEffect(() => {
    if (!site || !root || busy || model.readback.pending || panel !== "editor" || lastSite.current === siteKey) return;
    if (lastSite.current) {
      setFilter("articles");
      setTerms({ category: "", tag: "" });
    }
    if (!edit) setMobile("list");
    lastSite.current = siteKey;
    if (!edit && site.paths.length && site.catalog) {
      const last = recent?.read(root);
      const newest = latest(site)[0];
      if (last && site.paths.includes(last)) model.open(last);
      else if (site.catalog[newest]?.pubDate || site.paths.length === 1) model.open(newest);
    }
  }, [site, busy, edit, root, siteKey, panel, recent, model.open, model.readback.pending]);
  useEffect(() => {
    if (root && edit?.path) recent?.remember(root, edit.path);
  }, [root, edit?.path, recent]);
  useEffect(() => {
    if (!status || ![t("Article saved locally"), t("Homepage recommendations updated")].includes(status)) return;
    const timer = setTimeout(() => model.setStatus(""), 2800);
    return () => clearTimeout(timer);
  }, [status, model.setStatus]);
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented || area.current?.querySelector("dialog[open]")) return;
      if (!(event.target instanceof Node) || (!area.current?.contains(event.target) && !(SitePicker && event.target === document.body))) return;
      if (event.key === "Escape") {
        if (mobile === "nav") setMobile(navFrom.current);
        else if (focus) setFocus(false);
        else if (panel !== "editor") show("editor");
        else if (model.preview) model.togglePreview();
      }
      if (mobile === "nav") return;
      if (event.key === "/" && panel === "editor" && !focus && !event.ctrlKey && !event.metaKey &&
          !(event.target instanceof Element && event.target.closest("textarea,input,select,[contenteditable]"))) {
        event.preventDefault();
        setMobile("list");
        requestAnimationFrame(() => area.current?.querySelector<HTMLInputElement>(".search-box input")?.focus());
      }
      if (panel === "editor" && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (dirty && !busy) void model.run(() => model.save());
      }
    }
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  });
  return <section className="blog-workspace" aria-label={t("Blog")} ref={area} data-theme={theme}>
    <div className={"studio" + (focus ? " focused" : "")} data-panel={panel} data-mobile={mobile}
      data-surface={mobile === "nav" ? navFrom.current : mobile}>
    <header className="mobile-header">
      <button className="icon-btn" aria-label={t("Navigation")} onClick={() => { navFrom.current = mobile; setMobile("nav"); }}>
        <Icon name="menu" /></button>
      <strong>{root ? siteLabel(site) : "ZiCode Blog"}</strong><button className="icon-btn" disabled={busy || !root} onClick={create} aria-label={t("Quick new article")}><Icon name="draft" /></button>
    </header>
    {mobile === "nav" && <button className="scrim" aria-label={t("Close navigation")} onClick={() => setMobile(navFrom.current)} />}
    <Navigation model={model} view={view} theme={theme} toggleTheme={toggleTheme} SitePicker={SitePicker} isolated={isolated} />
    {root ? <div className="writing-area" hidden={panel !== "editor"} inert={mobile === "nav"}>
      <Library key={siteKey + filter} model={model} view={view} />
      <Editor isolated={isolated} model={model} view={view} focus={focus} toggleFocus={() => setFocus(!focus)} media={media} />
    </div> : panel === "editor" && empty}
    {children(view, lock)}
    {status && <div className="toast" role="status"><span>{status}</span>
      <button className="icon-btn" onClick={() => model.setStatus("")} aria-label={t("Close")}><Icon name="close" size={16} /></button></div>}
    </div>
  </section>;
}
