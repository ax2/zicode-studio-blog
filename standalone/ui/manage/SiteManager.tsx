import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BlogWorkspace } from "../../../src";
import { l } from "../api";
import { Icon } from "../Icon";
import type { View } from "../Library";
import { ContentSettings } from "./ContentSettings";
import { Editorial } from "./Editorial";
import { EditorialColumns } from "./EditorialColumns";
import { Diagnostics, Overview, sections, sectionTitle } from "./ManagementHealth";
import { ReviewSettings } from "./ReviewSettings";
import type { Weekly } from "./WeeklyPreview";
import type { Health, LiveCheck, Review, SiteConfig, SiteData, SiteSection, Statistics, SyncReview } from "./types";
import "./management.css";

type Props = { model: BlogWorkspace; view: View; lock(value: boolean): void };
type Modal = "review" | "discard" | "history" | "sync";
const shortPath = (folder?: string) => folder?.split(/[\\/]/).slice(-2).join(" / ");
const detail = (error: unknown) => error instanceof Error ? error.message : l("请重试。", "Please retry.");

export function SiteManager({ model, view, lock }: Props) {
  const { root, invoke } = model;
  const [data, setData] = useState<SiteData>();
  const [draft, setDraft] = useState<SiteConfig>();
  const [live, setLive] = useState<Statistics>();
  const [online, setOnline] = useState<LiveCheck>();
  const [weekly, setWeekly] = useState<Weekly>();
  const [loadingWeekly, setLoadingWeekly] = useState(false);
  const [checking, setChecking] = useState(false);
  const [section, select] = useState<SiteSection>(view.placementView ? "placements" : "overview");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [modal, setModal] = useState<Modal>();
  const [review, setReview] = useState<Review>();
  const [sync, setSync] = useState<SyncReview>();
  const [checked, setChecked] = useState<Health>();
  const [generation, reset] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const listing = useRef(0);
  const value = draft ?? data?.value;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(data?.value);
  const stats = live ?? data?.stats;
  const posts = useMemo(() => (data?.posts ?? []).map(post =>
    ({ ...post, views: stats && Object.hasOwn(stats.views, post.slug) ? stats.views[post.slug] : undefined })), [data, stats]);
  const locked = dirty || busy;
  const readonly = busy || !!model.currentBuild?.active || model.busy;
  useEffect(() => { lock(locked); return () => lock(false); }, [lock, locked]);
  useEffect(() => {
    const halt = (ev: Event) => ev.preventDefault();
    const warn = (ev: BeforeUnloadEvent) => { ev.preventDefault(); ev.returnValue = ""; };
    window.addEventListener("studio:blog-before-sync", halt);
    if (locked) window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("studio:blog-before-sync", halt);
      window.removeEventListener("beforeunload", warn);
    };
  }, [locked]);

  const load = useCallback(async () => {
    const id = ++listing.current;
    setWeekly(undefined); setLoadingWeekly(false);
    setBusy(true); setError(""); setNotice("");
    try {
      const next = await invoke<SiteData>({ action: "siteSettings", site: root });
      if (listing.current !== id) return;
      setData(next); setChecked(next.health); setLive(undefined); setOnline(undefined);
      setDraft(undefined); reset(n => n + 1);
    } catch (error) { if (listing.current === id) setError(detail(error)); }
    finally { if (listing.current === id) setBusy(false); }
  }, [root, invoke]);
  useEffect(() => {
    void load();
    return () => { listing.current++; };
  }, [load]);
  function go(next: SiteSection) {
    select(next);
    scroll.current?.scrollTo?.({ top: 0 });
  }
  function update(patch: Partial<SiteConfig>) {
    if (!data || readonly) return;
    setDraft(previous => ({ ...(previous || data.value), ...patch }));
    setReview(undefined); setChecked(undefined); setNotice(""); setError("");
  }
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await task(); }
    catch (error) { setModal(undefined); setError(detail(error)); }
    finally { setBusy(false); }
  }
  function inspect(save: boolean) {
    if (!data || !value || readonly) return;
    void run(async () => {
      const result = await invoke<Review>({ action: "reviewSiteSettings", site: root,
        expected: data.hash, text: JSON.stringify(value) });
      setChecked(result.health); setReview(result);
      if (save && result.sections.length) setModal("review");
      else go("health");
    });
  }
  function confirm() {
    if (!data || readonly) return;
    if (modal === "sync" && sync?.confirmationId && !dirty) {
      void run(async () => {
        const result = await invoke<{ head: string }>({ action: "confirmSettingsSync", approved: true, site: root,
          expected: data.hash, confirmationId: sync.confirmationId });
        setModal(undefined); setSync(undefined);
        setNotice(l("设置已提交到 GitHub，等待构建和发布。", "Settings committed. Build and publish to go live.") + " " + result.head.slice(0, 10));
      });
      return;
    }
    if (modal === "discard") {
      setDraft(undefined); setChecked(data.health); setModal(undefined); setReview(undefined);
      setNotice(""); setError(""); reset(n => n + 1); return;
    }
    if (modal !== "review" || !review?.confirmationId) return;
    const request = { action: "saveSiteSettings", approved: true, site: root,
      expected: data.hash, confirmationId: review.confirmationId };
    void run(async () => {
      const next = await invoke<SiteData>(request);
      setData(next); setChecked(next.health); setDraft(undefined); setModal(undefined); setReview(undefined);
      setNotice(l("已保存到本机。重新构建并发布后生效。", "Saved locally. Rebuild and publish to go live."));
      try { await model.refreshAfterWrite(); }
      catch { setError(l("设置已保存，文章列表未能刷新。", "Settings saved. Reload the article list.")); }
    });
  }
  function reviewSync() {
    if (!data?.remote || readonly || dirty) return;
    void run(async () => {
      const result = await invoke<SyncReview>({ action: "reviewSettingsSync", site: root, expected: data.hash });
      setSync(result); setModal("sync");
    });
  }
  function adopt() {
    if (!sync || readonly || dirty) return;
    setDraft(sync.value); setChecked(undefined); setReview(undefined); setModal(undefined); setSync(undefined);
    setNotice(l("已载入 GitHub 草稿。核对并保存后才会更改本机文件。", "GitHub draft loaded. Review and save it to update the local file."));
    reset(n => n + 1);
  }
  function restore(path: string) {
    if (!data || readonly) return;
    void run(async () => {
      const previous = await invoke<SiteConfig>({ action: "siteRevision", path, site: root, expected: data.hash });
      setDraft(previous); setChecked(undefined); setReview(undefined); setModal(undefined);
      setNotice(l("已将历史设置载入草稿，请核对后保存。", "Earlier settings loaded into a draft. Review before saving."));
      reset(n => n + 1);
    });
  }
  async function loadWeekly() {
    if (!data?.canReadLive || loadingWeekly || readonly) return;
    const request = listing.current;
    setLoadingWeekly(true);
    try {
      const next = await invoke<Weekly>({ action: "siteWeekly", site: root });
      if (listing.current !== request) return;
      setWeekly(next);
      if (next.totals) setLive(next.totals);
    } catch {
      if (listing.current === request) setWeekly({ state: "unavailable", items: [] });
    } finally {
      if (listing.current === request) setLoadingWeekly(false);
    }
  }
  function checkLive() {
    if (!data?.canReadLive || busy) return;
    const request = listing.current;
    void run(async () => {
      setChecking(true);
      try {
        const next = await invoke<LiveCheck>({ action: "siteLiveChecks", site: root });
        if (listing.current !== request) return;
        setOnline(next);
        if (next.stats) setLive(next.stats);
      } catch (error) {
        if (listing.current === request) setOnline(undefined);
        throw error;
      } finally { setChecking(false); }
    });
  }
  function refresh() {
    void run(async () => {
      const result = await invoke<Statistics>({ action: "siteStatistics", site: root });
      setLive(result);
      setNotice(l("已读取线上统计，选文时可按阅读量排序。", "Live counts loaded. Sort the post picker by views."));
    });
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!event.isComposing && !modal && dirty && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault(); inspect(true);
      }
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  });
  const health = checked ?? data?.health;
  const panel = value && data && { value, section, posts, builtins: data.builtins, origin: data.origin,
    tagAliases: data.tagAliases, builtRoutes: health?.output.routes, builtCount: health?.output.sitemap,
    liveMap: online, checkMap: data.canReadLive ? checkLive : undefined, checkingMap: checking, update, disabled: readonly };
  const summary = data && health && value && stats && { data, value, stats, live: !!live, health, go, busy, refresh };
  const found = (health?.errors.length ?? 0) + (health?.warnings.length ?? 0);
  return <section className="tool-page sm-shell" aria-label={l("站点管理", "Site manager")}>
    <header className="editor-bar">
      <button className="text-btn" onClick={() => view.show("editor")} disabled={locked}>
        <Icon name="back" size={16} />{l("返回编辑器", "Back to editor")}</button>
      <div className="sm-actions">
        {dirty ? <button className="text-btn" disabled={readonly} onClick={() => setModal("discard")}>{l("放弃修改", "Discard")}</button> :
          <button className="icon-btn" onClick={load} disabled={busy} title={l("重新读取站点", "Reload site")}
            aria-label={l("重新读取站点", "Reload site")}><Icon name="sync" size={17} /></button>}
        {!!data?.history.length && <button className="icon-btn" title={l("设置历史", "Settings history")} aria-label={l("设置历史", "Settings history")}
          onClick={() => setModal("history")} disabled={readonly || dirty}><Icon name="history" size={17} /></button>}
        <button className={"btn" + (dirty ? " primary" : "")} onClick={() => inspect(true)} disabled={readonly || !dirty}>
          <Icon name={dirty ? "save" : "check"} size={16} />{dirty ? l("核对并保存", "Review changes") :
            busy ? l("读取中", "Loading") : l("无待保存修改", "Up to date")}</button>
      </div>
    </header>
    <div className="sm-tabs">
      <nav aria-label={l("管理分区", "Site sections")}>{sections().map(([id, title]) =>
        <button key={id} aria-current={id === section ? "page" : undefined} onClick={() => go(id)}>{title}
          {id === "health" && !!found && <span>{found}</span>}</button>)}</nav>
      <select aria-label={l("切换管理分区", "Change site section")} value={section}
        onChange={e => go(e.target.value as SiteSection)}>{sections().map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select>
    </div>
    {error && <div role="alert" className="sm-alert">{error}</div>}
    {notice && <div role="status" className="sm-notice">{notice}<button className="icon-btn" onClick={() => setNotice("")}
      aria-label={l("关闭提示", "Dismiss")}><Icon name="close" size={15} /></button></div>}
    <div ref={scroll} className="tool-scroll"><div className="sm-content">
      {data && value && panel && summary ?
        <>
          <div className={section === "overview" ? "sm-title" : "sm-title sm-section"}>
            <div><h1>{section === "overview" ? value.seo.siteTitle || model.site?.name : sectionTitle(section)}</h1>
              <small title={model.site?.folder}>{data.origin.replace(/^https:\/\//, "")} · {shortPath(model.site?.folder)}</small></div>
            {section === "overview" && <div className="sm-actions">
              {data.remote && <button disabled={dirty || readonly} className="btn" title={data.remote.repository} onClick={reviewSync}>
                <Icon name="sync" size={15} />{l("核对 GitHub", "Check GitHub")}</button>}
              <button disabled={locked} className="btn" onClick={() => view.show("publish")}>
                <Icon name="send" size={15} />{l("发布中心", "Publishing")}</button>
            </div>}
          </div>
          {section === "overview" ? <Overview {...summary} /> :
            section === "health" ? <Diagnostics {...summary} online={online} checking={checking} checkLive={checkLive}
              pending={dirty && !checked} check={() => inspect(false)}
              open={locked ? undefined : view.openArticle} /> :
              section === "columns" ? <EditorialColumns key={generation} {...panel} /> :
              ["placements", "topics", "categories", "tags"].includes(section) ?
                <Editorial key={section + generation} {...panel} weekly={weekly} loadingWeekly={loadingWeekly}
                  initialArea={view.placementView} initialSlug={view.placementView ? model.edit?.urlSlug : undefined}
                  loadWeekly={data.canReadLive ? loadWeekly : undefined} /> : <ContentSettings key={section + generation} {...panel} />}
          {modal && <ReviewSettings mode={modal} close={() => setModal(undefined)} data={data} value={value} review={review}
            go={go} restore={restore} confirm={confirm} busy={readonly} sync={sync} adopt={adopt} />}
        </> : busy ? <p>{l("正在读取站点配置与文章…", "Reading settings and articles…")}</p> :
          <button className="btn" onClick={load}>{l("重试", "Retry")}</button>}
    </div></div>
  </section>;
}
