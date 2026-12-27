import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { setLocale, t } from "@zicode/studio-sdk";
import { useBlogWorkspace } from "../../src";
import { invoke, l, preference, remember } from "./api";
import { Editor } from "./Editor";
import { Icon } from "./Icon";
import { Library, Navigation, latest, type Filter, type Panel, type View } from "./Library";
import { Tools, useSchedule } from "./Tools";

const SiteManager = lazy(() => import("./manage/SiteManager").then(module => ({ default: module.SiteManager })));

export function Studio() {
  const model = useBlogWorkspace(invoke);
  const { edit, site, root, dirty, busy, status } = model;
  const [mobile, setMobile] = useState<View["mobile"]>("list");
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || "light");
  const [, setLanguage] = useState(document.documentElement.lang);
  const [panel, setPanel] = useState<Panel>(model.librarySettings ? "settings" : "editor");
  const [filter, setFilter] = useState<Filter>("articles");
  const [focus, setFocus] = useState(false);
  const [locked, lock] = useState(false);
  const lastSite = useRef("");
  const navFrom = useRef<View["mobile"]>("list");
  useSchedule(model);

  // The publishing panel polls while visible. Keep a running build observable
  // after returning to write so site switching becomes available when it finishes.
  const watching = panel !== "publish" && model.currentBuild?.active;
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

  function locale(language: string) {
    document.documentElement.lang = language;
    setLocale(language);
    setLanguage(language);
    remember("locale", language);
    const url = new URL(location.href);
    url.searchParams.set("lang", language);
    history.replaceState(history.state, "", url);
  }
  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    remember("theme", next);
  }
  function show(next: Panel) {
    if (locked && panel !== next) {
      setMobile("editor");
      model.setStatus(l("请先保存或撤销站点设置。", "Save or discard the pending site settings first."));
      return false;
    }
    setPanel(next);
    setFocus(false);
    setMobile(next === "editor" && !edit ? "list" : "editor");
    model.setStatus("");
    return true;
  }
  function browse(next: Filter, search = "") {
    if (!show("editor")) return;
    setFilter(next);
    setMobile("list");
    model.setQuery(search);
    model.setLimit(100);
  }
  function create() {
    if (busy || !site) return;
    if (!show("editor")) return;
    setMobile("editor");
    model.open(null);
  }
  function openArticle(path: string) {
    if (busy) return;
    if (!show("editor")) return;
    setMobile("editor");
    if (edit?.path !== path) model.open(path);
  }
  const view: View = { panel, filter, mobile, show, browse, create, openArticle, locked };

  useEffect(() => {
    if (!site || busy || lastSite.current === root) return;
    lastSite.current = root;
    if (!edit && site.paths.length) {
      const last = preference("article." + root, "");
      model.open(site.paths.includes(last) ? last : latest(site)[0]);
    }
  }, [site, busy, edit, root]);
  useEffect(() => {
    if (root && edit?.path) remember("article." + root, edit.path);
  }, [root, edit?.path]);
  useEffect(() => {
    if (!status || ![t("Article saved locally"), t("Homepage recommendations updated")].includes(status)) return;
    const timer = setTimeout(() => model.setStatus(""), 2800);
    return () => clearTimeout(timer);
  }, [status]);
  useEffect(() => {
    function keys(event: KeyboardEvent) {
      if (event.isComposing || document.querySelector("dialog[open]")) return;
      if (event.key === "Escape") {
        if (mobile === "nav") setMobile(navFrom.current);
        else if (focus) setFocus(false);
        else if (panel !== "editor") show("editor");
        else if (model.preview) model.togglePreview();
      }
      if (event.key === "/" && panel === "editor" && !focus && !event.ctrlKey && !event.metaKey &&
          !(event.target instanceof Element && event.target.closest("textarea,input,select,[contenteditable]"))) {
        event.preventDefault();
        setMobile("list");
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".search-box input")?.focus());
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (panel === "editor" && dirty && !busy) void model.run(() => model.save());
      }
    }
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  });
  return <main className={"studio" + (focus ? " focused" : "")} data-panel={panel} data-mobile={mobile}>
    <header className="mobile-header">
      <button className="icon-btn" aria-label={l("打开导航", "Navigation")} onClick={() => { navFrom.current = mobile; setMobile("nav"); }}>
        <Icon name="menu" /></button>
      <strong>{site?.name || "ZiCode Blog"}</strong><button className="icon-btn" disabled={busy} onClick={create} aria-label={t("New article")}><Icon name="draft" /></button>
    </header>
    {mobile === "nav" && <button className="scrim" aria-label={l("关闭导航", "Close navigation")} onClick={() => setMobile(navFrom.current)} />}
    <Navigation model={model} view={view} theme={theme} toggleTheme={toggleTheme} />
    <div className="writing-area" hidden={panel !== "editor"}>
      <Library key={root + filter} model={model} view={view} />
      <Editor model={model} view={view} focus={focus} toggleFocus={() => setFocus(value => !value)} />
    </div>
    {panel === "manage" && !!site && <Suspense fallback={<p role="status">{l("正在打开站点管理…", "Opening site manager…")}</p>}>
      <SiteManager key={root} model={model} view={view} lock={lock} />
    </Suspense>}
    {panel !== "editor" && panel !== "manage" && !!site && <Tools key={root + panel} model={model} view={view} locale={locale} />}
    {status && <div className="toast" role="status"><span>{status}</span>
      <button className="icon-btn" onClick={() => model.setStatus("")} aria-label={t("Close")}><Icon name="close" size={16} /></button></div>}
  </main>;
}
