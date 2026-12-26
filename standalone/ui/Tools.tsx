import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Site } from "../../src";
import { ArticlesConfigTab } from "../../src/ArticlesConfigTab";
import { editor } from "../../src/articleEdit";
import { GitHubRelease } from "../../src/GitHubRelease";
import { ImageUsage } from "../../src/ImageUsage";
import { readPullDivergence } from "../../src/messages";
import { PermalinkCheck } from "../../src/PermalinkCheck";
import { ScheduledSync } from "../../src/ScheduledSync";
import { SiteDetails } from "../../src/SiteDetails";
import { SyncArticles } from "../../src/SyncArticles";
import { TagAliases } from "../../src/TagAliases";
import { asset, explain, l } from "./api";
import { Icon } from "./Icon";
import type { View } from "./Library";

const Publishing = lazy(() => import("./Publishing").then(module => ({ default: module.Publishing })));

type Props = { model: BlogWorkspace; view: View };

async function reloadEditor(model: BlogWorkspace, next: Site) {
  if (model.dirty || next.root !== model.root || next.collection !== model.site?.collection) throw Error("blog_site_changed");
  const path = model.edit?.path;
  await model.loadSite(next);
  if (path) {
    if (!next.paths.includes(path)) model.setEdit(null);
    else {
      const text = await model.invoke<string>({ action: "read", site: model.root, path });
      model.setEdit(editor(path, text, model.framework));
    }
  }
}

export function useSchedule(model: BlogWorkspace) {
  const latest = useRef(model);
  latest.current = model;
  useEffect(() => {
    if (!model.root || !model.site?.gitAvailable) return;
    const root = model.root;
    let timer: ReturnType<typeof setInterval>;
    let version = 0;
    async function schedule() {
      const generation = ++version;
      clearInterval(timer);
      const [option] = await latest.current.invoke<{ mode: string; minutes: number }[]>({ action: "listSchedules", site: root });
      if (generation !== version || !option || option.mode === "off") return;
      timer = setInterval(() => {
        const m = latest.current;
        if (m.root !== root || m.busy || m.dirty || m.currentBuild?.active || document.hidden || document.querySelector("dialog[open]")) return;
        if (!window.dispatchEvent(new CustomEvent("studio:blog-before-sync", { detail: root, cancelable: true }))) return;
        void m.run(async () => {
          let message: string;
          try {
            const pull = option.mode === "pull" || option.mode === "both";
            const next = await m.invoke<Site>({ action: pull ? "scheduledPull" : "scheduledCheck", site: root });
            if (pull) await reloadEditor(m, next);
            else await m.loadSite(next);
            message = next.changedPaths.length || next.pendingPush ? l("本地有待同步的修改。", "There are local changes to review.") :
              next.direction === "behind" ? l("有更新可拉取。", "Updates available.") :
              next.direction === "diverged" ? l("两端分支有分歧。", "Branches diverged.") : l("已核对版本。", "Versions checked.");
          } catch (error) { message = explain(error); }
          m.setStatus(message);
          window.dispatchEvent(new CustomEvent("studio:blog-receipt", { detail: { root, message, persistent: false } }));
        });
      }, option.minutes * 60000);
    }
    const reset = () => { void schedule().catch(error => latest.current.setStatus(explain(error))); };
    reset();
    window.addEventListener("studio:blog-schedule-changed", reset);
    return () => { version++; clearInterval(timer); window.removeEventListener("studio:blog-schedule-changed", reset); };
  }, [model.root, model.site?.gitAvailable]);
}

type Check = {
  local: string; remote: string; branch: string; state: "current" | "ahead" | "behind" | "diverged";
  added: number; modified: number; deleted: number; clean: boolean; pending: boolean;
};

function Sync({ model }: { model: BlogWorkspace }) {
  const { site, root, revision, edit, invoke, run, loadSite, dirty, busy, reloadSync } = model;
  const [checked, setChecked] = useState<Check | null>(null);
  if (!site?.gitAvailable) return <p>{l("关联的目录默认只在本机编辑。要启用 GitHub 同步，请按使用说明在启动时指定已信任的仓库。", "Linked folders are local by default. To enable GitHub sync, choose a trusted checkout at startup as described in the guide.")}</p>;
  const github = !!site.github;
  const disabled = busy || dirty || !!model.currentBuild?.active;
  const unpublished = site.localReplica && site.direction === "ahead" && !site.pendingPush;
  const latest = checked && checked.local === site.head && (!site.localReplica || checked.remote === site.replicaHead) ? checked : null;
  const statuses = { current: l("两端提交一致", "Commits match"), ahead: l("本地领先", "Local ahead"),
    behind: l("有更新可拉取", "Updates available"), diverged: l("分支有分歧", "Branches diverged") };
  return <>
    <div className="notice"><Icon name="sync" />{github ?
      l("已启用 GitHub HTTPS 同步。推送可能触发这个仓库的发布流程，请先核对仓库、分支和文件。", "GitHub HTTPS is enabled. A push may deploy this site. Review the repository, branch and files first.") :
      l("仅与本机的 Git 副本同步，不连接 GitHub，也不会触发发布。", "Sync uses a private local Git replica. No GitHub access or deployment.")}</div>
    <section className="phase">
      <h2>{l("版本状态", "Version status")}</h2>
      <dl>
        <dt>{l("本地提交", "Local commit")}</dt><dd><code title={site.head}>{site.branch || "main"} · {site.head?.slice(0, 12)}</code></dd>
        <dt>{github ? "GitHub" : l("接收端副本", "Replica")}</dt>
        <dd><code>{github ? site.repository || l("请检查 HTTPS 远端设置", "Check the HTTPS remote") : "main"}
          {(latest?.remote || site.replicaHead) && " · " + (latest?.remote || site.replicaHead)?.slice(0, 12)}</code></dd>
      </dl>
      {site.staged && <p role="alert">{l("暂存区有变化，请先在 Git 中处理。", "Finish staged changes first.")}</p>}
      {unpublished && <p role="alert">{l("存在工作台以外的提交。请先核对 Git 历史，不能将它作为上次同步的重试。", "There are commits outside this review. Check Git history before syncing.")}</p>}
      {site.direction === "diverged" && <p role="alert">{l("两端有不同提交，请先检查分支。", "Branches diverged. Review both histories.")}</p>}
      <div className="actions">
        <button className="btn" disabled={disabled} onClick={() => void run(async () => { setChecked(null); await reloadSync(); })}>{t("Refresh blog Git status")}</button>
        <button className="btn" disabled={disabled} onClick={() => void run(async () => {
          setChecked(null);
          const result = await invoke<Check>({ action: "checkRemote", site: root });
          await reloadSync();
          setChecked(result);
        })}>{github ? l("检查 GitHub 更新", "Check GitHub") : l("核对同步提交", "Check synced commit")}</button>
        <button className="btn" disabled={disabled || !!site.staged} onClick={() => void run(async () => {
          setChecked(null);
          try { await reloadEditor(model, await invoke<Site>({ action: "pull", site: root })); }
          catch (error) {
            const conflict = readPullDivergence(error);
            if (!conflict) throw error;
            model.setPullDivergence(conflict);
            model.setStatus(t(conflict.message));
            return;
          }
          model.setStatus(github ? l("已从 GitHub 拉取。", "Pulled from GitHub.") : l("已从本地副本拉取。", "Pulled from the local replica."));
        })}>{github ? l("从 GitHub 拉取", "Pull from GitHub") : l("从副本拉取", "Pull from replica")}</button>
      </div>
      {latest && <p role="status">{statuses[latest.state]} · <code>{latest.remote.slice(0, 12)}</code> ·
        {" "}{l("新增", "Added")} {latest.added} · {l("修改", "Modified")} {latest.modified} · {l("删除", "Deleted")} {latest.deleted}</p>}
    </section>
    {model.pullDivergence && <section className="notice">
      <strong>{t(model.pullDivergence.message)}</strong>
      {model.pullDivergence.paths?.length ? <div>{t("Files changed in both branches")}
        <ul>{model.pullDivergence.paths.map(path => <li key={path}><bdi>{path}</bdi></li>)}</ul></div> :
        <p>{t(model.pullDivergence.paths === null ? "Studio could not compare the files changed on both branches." :
          "No shared file changes were found in this site.")}</p>}
      {model.pullDivergence.truncated && <p>{t("The file list is incomplete.")}</p>}
    </section>}
    {dirty && <p className="notice">{l("保存当前文章后再同步。", "Save the current article before syncing.")}</p>}
    {site.changedPaths.length === 0 && !site.pendingPush && <p className="hint">{l("工作区没有待同步的文件。", "No local changes to sync.")}</p>}
    {!model.syncNeedsRefresh && <SyncArticles key={JSON.stringify([root, revision, dirty, site.pendingReview?.reviewId])} site={site}
      activeArticle={edit?.original != null ? edit.path : null} disabled={disabled || !!site.staged || !!unpublished} invoke={invoke} run={run}
      reload={reloadSync} onPushed={async next => {
        setChecked(null);
        if (github) await model.pushed(next);
        else { await loadSite(next); model.setStatus(l("已同步到本地副本。", "Synced to the local replica.")); }
      }} />}
    {github && <GitHubRelease key={revision} site={root} disabled={disabled} invoke={invoke}
      needsSync={model.syncNeedsRefresh || site.pendingPush} hasLocalChanges={site.changedPaths.length > 0} />}
    <ScheduledSync local={!github} root={root} blocked={disabled} invoke={invoke} refresh={next => run(() => loadSite(next))} />
    <p className="hint">{l("定时检查仅在当前标签页可见且编辑器空闲时运行。不会自动提交或发布。", "Scheduled checks run while this tab is visible and idle. Commits and publications always require approval.")}</p>
  </>;
}

function Tags({ model, view }: Props) {
  const { site, dirty, busy, invoke, run, framework } = model;
  if (!site) return null;
  const tags = new Map<string, number>();
  for (const item of Object.values(site.catalog ?? {})) {
    for (const tag of new Set(item.tags)) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  return <>
    <div className="tag-cloud">{[...tags].sort((a, b) => b[1] - a[1]).map(([name, count]) =>
      <button className="btn" key={name} onClick={() => view.browse("articles", name)}><Icon name="tag" size={15} />{name}<small>{count}</small></button>)}</div>
    {!tags.size && <p>{l("在文章属性中添加标签。", "Add tags in article properties.")}</p>}
    {dirty ? <p>{l("请先保存文章再合并标签。", "Save before merging tags.")}</p> :
      <TagAliases site={site} invoke={invoke} busy={busy} run={run} refresh={async updated => {
        const current = updated.find(item => item.path === model.edit?.path);
        if (current) model.setEdit(editor(current.path, current.text, framework));
        await model.refreshAfterWrite();
      }} />}
    <PermalinkCheck site={model.root} framework={framework} invoke={invoke} disabled={busy || dirty} />
  </>;
}

function Images({ model, view }: Props) {
  const { site } = model;
  return <>
    <ImageUsage key={model.revision} site={model.root} invoke={model.invoke} disabled={model.busy || model.dirty} />
    <h3>{l("文章封面", "Article covers")}</h3>
    <div className="image-grid">{site?.paths.map(path => {
      const item = site.catalog?.[path];
      const src = asset(model.root, item?.heroImage);
      return src ? <button key={path} onClick={() => view.openArticle(path)}><img loading="lazy" src={src} alt="" />
        <span>{item?.title || path}</span></button> : null;
    })}</div>
    {!site?.paths.some(path => site.catalog?.[path]?.heroImage) && <p>{l("还没有本地封面图片。", "No local covers yet.")}</p>}
  </>;
}

function Settings({ model, locale }: { model: BlogWorkspace; locale(language: string): void }) {
  const { root, site } = model;
  const [library, setLibrary] = useState(model.librarySettings);
  return <>
    <div className="profile">
      <h2>{site?.name}</h2>
      <dl><dt>{l("站点目录", "Site folder")}</dt><dd><code>{site?.folder}</code></dd>
        <dt>{l("文章目录", "Collection")}</dt><dd><code>{site?.collection}</code></dd>
      </dl>
      <label>{l("界面语言", "Language")}<select value={document.documentElement.lang} onChange={event => locale(event.target.value)}>
        <option value="zh-CN">简体中文</option><option value="en">English</option>
      </select></label>
    </div>
    <SiteDetails homepage={site?.defaultHomepage} recommendations={model.picks !== null} gitAvailable={site?.gitAvailable}>
      <p>{l("前往发布中心构建、导出或验证本机模拟站点。", "Open Publishing to build, export or verify the local site.")}</p>
    </SiteDetails>
    <details className="profile" open={model.librarySettings || undefined}>
      <summary>{t("Publishing settings")}</summary>
      <label>{t("Publishing profile")}<select value={library ? "library" : "site"} onChange={e => setLibrary(e.target.value === "library")}>
        <option value="site">{site?.name}</option><option value="library">{t("Articles library")}</option></select></label>
      <ArticlesConfigTab key={String(library)} sceneId="standalone" siteRoot={library ? "" : root} localOnly />
    </details>
  </>;
}

export function Tools({ model, view, locale }: Props & { locale(language: string): void }) {
  const title = {
    tags: model.site?.siteSettings ? l("原文标签", "Source tags") : l("标签管理", "Tags"),
    images: l("图片资源", "Images"), sync: l("版本同步", "Version sync"),
    settings: l("设置", "Settings"), publish: l("发布中心", "Publishing"), editor: "", manage: "",
  }[view.panel];
  return <section className="tool-page">
    <header className="editor-bar"><button className="text-btn" onClick={() => view.show("editor")}>
      <Icon name="back" size={16} />{l("返回编辑器", "Back to editor")}</button>
      {view.panel !== "publish" && <span className="local-indicator">{model.site?.github && view.panel === "sync" ? "GitHub · HTTPS" : l("仅本机", "Local only")}</span>}
    </header>
    <div className="tool-scroll"><div className="tool-content">
      <h1>{title}</h1>
      {view.panel === "tags" && <Tags model={model} view={view} />}
      {view.panel === "images" && <Images model={model} view={view} />}
      {view.panel === "sync" && <Sync model={model} />}
      {view.panel === "settings" && <Settings model={model} locale={locale} />}
      {view.panel === "publish" && <Suspense fallback={<p role="status">{l("正在打开发布中心…", "Opening publishing…")}</p>}>
        <Publishing model={model} openArticle={view.openArticle} />
      </Suspense>}
    </div></div>
  </section>;
}
