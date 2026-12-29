import { useEffect, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Site } from "./index";
import type { MediaTools } from "./BlogWriting";
import type { View } from "./BlogLibrary";
import { BuildAndPreview, ExportToFolder, ToolPage } from "./BlogTools";
import { Icon } from "./BlogIcon";
import { ArticlesConfigTab } from "./ArticlesConfigTab";
import { GitHubRelease } from "./GitHubRelease";
import { readPullDivergence } from "./messages";
import { ScheduledSync } from "./ScheduledSync";
import { SiteDetails } from "./SiteDetails";
import { sameSite } from "./siteIdentity";
import { SyncArticles } from "./SyncArticles";

type Props = { model: BlogWorkspace; isolated?: boolean };

function FolderHelp({ model, isolated }: Props) {
  const { root } = model;
  if (isolated) return null;
  return (
    <details className="blog-site-details blog-directory-help" open={!root || undefined}>
      <summary>{t("Which folder should I choose?")}</summary>
      <div>
        <p>{t("Choose the folder with the site configuration. If the site is inside a Git repository, choose the site folder inside it.")}</p>
        <ul>
          <li>{t("Astro uses astro.config.* and src/content/blog.")}</li>
          <li>{t("Hugo uses hugo.toml, hugo.yaml, hugo.yml or hugo.json and content/posts, content/post or content/blog.")}</li>
        </ul>
        <p>{t("Select the folder with the configuration above the article collection or generated output such as dist and public.")}</p>
      </div>
    </details>
  );
}

export function DesktopStart({ model, isolated }: Props) {
  return <div className="tool-page"><div className="tool-scroll"><div className="tool-content">
    <h1>{t("Blog")}</h1>
    {isolated ? <p>{t("The sample site is unavailable. Check the development host.")}</p> : <>
      <button className="btn primary" disabled={model.busy} onClick={() => model.choose()}>
        <Icon name="folder" />{t("Open a local site")}
      </button>
      <FolderHelp model={model} />
    </>}
  </div></div></div>;
}

function Settings({ model, isolated, sceneId }: Props & { sceneId: string }) {
  const { root, site, librarySettings, setLibrarySettings, publishing, setPublishing, updatePublishingRoute } = model;
  return <>
    {root && <section className="profile">
      <h2>{t("Site folder")}</h2>
      <code>{root}</code>
      {site?.collection && <p>{t("Collection")} · <code>{site.collection}</code></p>}
    </section>}
    <FolderHelp model={model} isolated={isolated} />
    {isolated ? <p className="hint">{t("Publishing settings are disabled for the isolated sample.")}</p> :
      <button type="button" className="btn" aria-expanded={publishing} onClick={() => {
        setPublishing(!publishing);
        updatePublishingRoute(!publishing && librarySettings);
      }}>{t("Publishing settings")}</button>}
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
  </>;
}

function Sync({ model, isolated }: Props) {
  const { site, root, invoke, busy, dirty, edit, editPosition, setEdit, setPreview, setStatus, run, loadSite,
    pullDivergence, setPullDivergence, revision, syncNeedsRefresh, reloadSync, pushed } = model;
  if (!site?.gitAvailable) return <p className="notice">{t("Git sync is unavailable. Check Git and the repository, then reopen this folder. You can still edit articles locally.")}</p>;
  const disabled = busy || dirty || !!model.currentBuild?.active;
  async function pull() {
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
    if (!site || !sameSite(site, next)) throw Error("blog_site_changed");
    editPosition.current = null;
    setPreview(false);
    setEdit(null);
    await loadSite(next);
    setStatus(t("Pulled latest articles"));
  }
  return <>
    {dirty && <p className="notice">{t("Save the current article before syncing.")}</p>}
    <div className="actions">
      <button className="btn" disabled={disabled} onClick={() => void run(pull)}>{t("Pull changes")}</button>
      {!syncNeedsRefresh && !site.pendingPush && <button className="btn" disabled={disabled} onClick={() => void run(reloadSync)}>
        {t("Refresh blog Git status")}
      </button>}
    </div>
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
    {syncNeedsRefresh ? (
      <section className="ui-panel blog-sync-recovery" aria-label={t("Sync articles to GitHub")}>
        <p>{t("Refresh Git status to check whether a local commit is waiting to be pushed.")}</p>
        <button type="button" className="ui-button" disabled={disabled} onClick={() => void run(reloadSync)}>
          {t("Refresh blog Git status")}
        </button>
      </section>
    ) : (
      <SyncArticles
        key={JSON.stringify([root, revision, edit?.path, dirty, site.pendingReview?.reviewId])}
        site={site}
        activeArticle={edit?.original != null ? edit.path : null}
        disabled={disabled}
        invoke={invoke}
        run={run}
        reload={reloadSync}
        onPushed={pushed}
      />
    )}
    {!isolated && site.gitAvailable && (
      <GitHubRelease
        key={JSON.stringify([root, revision])}
        site={root}
        invoke={invoke}
        disabled={busy || dirty || !!model.currentBuild?.active}
        needsSync={syncNeedsRefresh || site.pendingPush}
        hasLocalChanges={site.changedPaths.length > 0}
      />
    )}
    {site.changedPaths.length === 0 && !site.pendingPush && <p className="hint">{t("No local changes to sync.")}</p>}
  </>;
}

function Publishing({ model, isolated, view }: Props & { view: View }) {
  const { site, picks, siteOperationsId } = model;
  if (!site) return null;
  return <section className="blog-site-operations publishing" aria-labelledby={siteOperationsId}>
    <h2 id={siteOperationsId}>{t("Site operations")}</h2>
    {isolated && <p className="notice">{t("This isolated sample allows local checks only. External publishing is disabled.")}</p>}
    <SiteDetails homepage={site.defaultHomepage} recommendations={picks !== null} gitAvailable={site.gitAvailable}>
      {site.localPublishing ? <p>{t("Review the build, preview and export to a local folder below.")}</p> : undefined}
    </SiteDetails>
    {site.localPublishing && <>
      <BuildAndPreview model={model} visible={view.panel === "publish"} />
      <ExportToFolder model={model} />
    </>}
    {!isolated && site.gitAvailable && <button className="btn" onClick={() => view.show("sync")}>
      <Icon name="sync" />{t("Open GitHub release review in Version sync")}
    </button>}
  </section>;
}

export function DesktopTools({ model, view, sceneId, isolated, media }: Props & { view: View; sceneId: string; media?: MediaTools }) {
  const { root, site, invoke, run, busy, dirty, edit } = model;
  const sync = view.panel === "sync";
  // Keep build and publication reviews for the same site while the author edits.
  // Their revision guards invalidate old confirmations after edits or a save.
  const publish = view.panel === "publish";
  const [visited, setVisited] = useState(false);
  useEffect(() => { if (publish) setVisited(true); }, [publish]);
  return <ToolPage model={model} view={view} isolated={isolated} asset={media?.connected ? media.asset : undefined} folder={media?.folder}>
    {view.panel === "settings" && <Settings model={model} isolated={isolated} sceneId={sceneId} />}
    {(publish || visited) && <div hidden={!publish}>
      <Publishing model={model} isolated={isolated} view={view} />
    </div>}
    {sync && <Sync model={model} isolated={isolated} />}
    {root && site?.gitAvailable && <div hidden={!sync} className="schedule">
      <ScheduledSync root={root} blocked={busy || dirty || edit?.original === null || !!model.recovery || !!model.currentBuild?.active} invoke={invoke}
        refresh={next => run(() => model.refreshAfterSync(next))} />
    </div>}
  </ToolPage>;
}
