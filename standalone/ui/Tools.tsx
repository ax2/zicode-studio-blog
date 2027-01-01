import { showStudioSettings } from "../../sdk/standalone-settings";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Site } from "../../src";
import { ArticlesConfigTab } from "../../src/ArticlesConfigTab";
import { GitHubRelease } from "../../src/GitHubRelease";
import { readPullDivergence } from "../../src/messages";
import { ScheduledSync } from "../../src/ScheduledSync";
import { SiteDetails } from "../../src/SiteDetails";
import { SyncArticles } from "../../src/SyncArticles";
import { PullRecovery } from "../../src/PullReadback";
import { asset, explain, l } from "./api";
import { Icon } from "./Icon";
import type { View } from "./Library";
import { ToolPage } from "../../src/BlogTools";

const Publishing = lazy(() => import("./Publishing").then(module => ({ default: module.Publishing })));

type Props = { model: BlogWorkspace; view: View };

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
        if (m.root !== root || m.busy || m.readback.blocked || m.recovery || m.readback.pending || m.syncNeedsRefresh ||
            m.currentBuild?.active || document.hidden || document.querySelector("dialog[open]")) return;
        if (!window.dispatchEvent(new CustomEvent("studio:blog-before-sync", { detail: root, cancelable: true }))) return;
        void m.run(async () => {
          let message: string;
          try {
            const pull = option.mode === "pull" || option.mode === "both";
            const next = pull ? await m.readback.pull("scheduledPull") :
              await m.invoke<Site>({ action: "scheduledCheck", site: root });
            if (!pull) await m.loadSite(next);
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
  const { site, root, revision, edit, invoke, run, dirty, busy, reloadSync } = model;
  const [checked, setChecked] = useState<Check | null>(null);
  if (model.readback.pending) return <PullRecovery model={model} />;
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
    {model.syncNeedsRefresh ? <section className="notice blog-sync-recovery">
      <span>{t("Refresh Git status to check whether a local commit is waiting to be pushed.")}</span>
      <button type="button" className="btn" disabled={disabled} onClick={() => void run(reloadSync)}>{t("Refresh blog Git status")}</button>
    </section> : <section className="phase">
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
        <button className="btn" disabled={disabled || !!site.staged || model.readback.blocked} onClick={() => void run(async () => {
          setChecked(null);
          try { await model.readback.pull("pull"); }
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
    </section>}
    {model.pullDivergence && <section className="notice">
      <strong>{t(model.pullDivergence.message)}</strong>
      {model.pullDivergence.paths?.length ? <div>{t("Files changed in both branches")}
        <ul>{model.pullDivergence.paths.map(path => <li key={path}><bdi>{path}</bdi></li>)}</ul></div> :
        <p>{t(model.pullDivergence.paths === null ? "Studio could not compare the files changed on both branches." :
          "No shared file changes were found in this site.")}</p>}
      {model.pullDivergence.truncated && <p>{t("The file list is incomplete.")}</p>}
    </section>}
    {model.readback.blocked && <p className="notice">{t("Save the current article before syncing.")}</p>}
    {!model.syncNeedsRefresh && site.changedPaths.length === 0 && !site.pendingPush && <p className="hint">{l("工作区没有待同步的文件。", "No local changes to sync.")}</p>}
    {!model.syncNeedsRefresh && <SyncArticles key={JSON.stringify([root, revision, dirty, site.pendingReview?.reviewId])} site={site}
      activeArticle={edit?.original != null ? edit.path : null} disabled={disabled || !!site.staged || !!unpublished} invoke={invoke} run={run}
      reload={reloadSync} onPushed={async next => {
        setChecked(null);
        await model.pushed(next, github ? t("Changes pushed") : l("已同步到本地副本。", "Synced to the local replica."));
      }} />}
    {github && <GitHubRelease key={revision} site={root} disabled={disabled} invoke={invoke}
      needsSync={model.syncNeedsRefresh || site.pendingPush} hasLocalChanges={site.changedPaths.length > 0} />}
    <ScheduledSync local={!github} root={root} blocked={disabled || model.readback.blocked || !!model.recovery || model.syncNeedsRefresh}
      invoke={invoke} refresh={next => run(() => model.readback.refresh(next))} />
    <p className="hint">{l("定时检查仅在当前标签页可见且编辑器空闲时运行。不会自动提交或发布。", "Scheduled checks run while this tab is visible and idle. Commits and publications always require approval.")}</p>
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
      <button type="button" onClick={showStudioSettings}>{l("Studio 共享设置", "Studio settings")} · {l("模型别名", "Model aliases")}</button>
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
  const indicator = view.panel === "publish" ? undefined :
    model.site?.github && view.panel === "sync" ? "GitHub · HTTPS" : l("仅本机", "Local only");
  return <ToolPage model={model} view={view} asset={asset} indicator={indicator}>
    {view.panel === "sync" && <Sync model={model} />}
    {view.panel === "settings" && <Settings model={model} locale={locale} />}
    {view.panel === "publish" && <Suspense fallback={<p role="status">{l("正在打开发布中心…", "Opening publishing…")}</p>}>
      <Publishing model={model} openArticle={view.openArticle} />
    </Suspense>}
  </ToolPage>;
}
