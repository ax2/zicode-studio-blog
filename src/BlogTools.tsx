import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace } from "./index";
import type { View } from "./BlogLibrary";
import type { MediaTools } from "./BlogWriting";
import { AuthoringSettings } from "./AuthoringSettings";
import { LocalImage } from "./BlogImages";
import { useTerms } from "./BlogTerms";
import { Icon } from "./BlogIcon";
import { editor } from "./articleEdit";
import { ImageUsage } from "./ImageUsage";
import { PermalinkCheck } from "./PermalinkCheck";
import { TagAliases } from "./TagAliases";
import { BlogSitePreview } from "./BlogSitePreview";
import { PublishArticle } from "./PublishArticle";
import { LocalSiteBuild } from "./LocalSiteBuild";
import { LocalSitePublish } from "./LocalSitePublish";

type Props = { model: BlogWorkspace; view: View };

function Tags({ model, view }: Props) {
  const { site, dirty, busy, invoke, run, framework } = model;
  const tags = useTerms(site, "tags");
  if (!site) return null;
  return <>
    <div className="tag-cloud">{tags.map(([name, count]) =>
      <button className="btn" key={name} onClick={() => view.browse("articles", name)}><Icon name="tag" size={15} />{name}<small>{count}</small></button>)}</div>
    {!tags.length && <p>{t("Add tags in article properties.")}</p>}
    {dirty ? <p>{t("Save before merging tags.")}</p> :
      <TagAliases site={site} invoke={invoke} busy={busy} run={run} refresh={async updated => {
        const current = updated.find(item => item.path === model.edit?.path);
        if (current) model.setEdit(editor(current.path, current.text, framework));
        await model.refreshAfterWrite();
      }} />}
    <PermalinkCheck key={model.revision} site={model.root} framework={framework} invoke={invoke} disabled={busy || dirty} />
  </>;
}

function Images({ model, view, asset }: Props & { asset?: MediaTools["asset"] }) {
  const { site } = model;
  if (site?.imageUsage === false) return <p className="hint">
    {t("This sample has no local image directory. Open a site folder to check image references.")}
  </p>;
  return <>
    <ImageUsage key={JSON.stringify([model.revision, model.dirty])} site={model.root} invoke={model.invoke} disabled={model.busy || model.dirty} />
    <h3>{t("Article covers")}</h3>
    {asset ? <>
      <div className="image-grid">{site?.paths.map(path => {
        const item = site.catalog?.[path];
        const src = asset(model.root, item?.heroImage);
        return src ? <button key={path} onClick={() => view.openArticle(path)}><LocalImage source={src} alt="" />
          <span>{item?.title || path}</span></button> : null;
      })}</div>
      {!site?.paths.some(path => site.catalog?.[path]?.heroImage) && <p>{t("No local covers yet.")}</p>}
    </> : <p className="hint">{t("This host can check image references. Select the image folder for previews or use the standalone app to import images.")}</p>}
  </>;
}

function ArticlePublishing({ model, view, isolated }: Props & { isolated?: boolean }) {
  const [review, setReview] = useState(false);
  return <section className="publish-current">
    <header>
      <h2>{t("Single article")}</h2>
      {model.edit && model.article && !review &&
        <button type="button" className="btn primary" disabled={model.busy} onClick={() => setReview(true)}>
          <Icon name="send" size={16} />{t("Publish article")}
        </button>}
    </header>
    {!model.edit || !model.article ? <p>{t("Select an article in the editor to publish it here.")}</p> : <>
      {!review && <strong>{model.article.title || t("New draft")}</strong>}
      {model.framework === "astro" && model.site?.github && !isolated &&
        <p className="hint">{t("With incremental builds enabled, body-only edits can reuse unchanged pages. Other changes may require a full build.")}</p>}
      {review && <PublishArticle key={JSON.stringify([model.siteKey, model.edit?.path])} model={model}
        view={view} isolated={isolated} close={() => setReview(false)} />}
    </>}
  </section>;
}

export function ToolPage({ model, view, asset, folder, indicator, children, isolated }: Props & {
  isolated?: boolean;
  asset?: MediaTools["asset"]; folder?: ReactNode; indicator?: string; children?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  // A tag review and an incoming-link review may target the same article.
  // Keep both selections alive so each confirmation rechecks the original files.
  const tags = view.panel === "tags";
  const [visitedTags, setVisitedTags] = useState(false);
  useLayoutEffect(() => { if (tags) setVisitedTags(true); }, [tags]);
  useLayoutEffect(() => {
    if (view.panel !== "editor" && scroller.current) scroller.current.scrollTop = 0;
  }, [view.panel]);
  const title = {
    tags: model.site?.siteSettings ? t("Source tags") : t("Tags"),
    images: t("Images"), sync: t("Version sync"),
    settings: t("Settings"), publish: t("Publishing"), editor: "", manage: "",
  }[view.panel];
  return <section className="tool-page" hidden={view.panel === "editor"}>
    <header className="editor-bar"><button className="text-btn" onClick={() => view.show("editor")}>
      <Icon name="back" size={16} />{t("Back to editor")}</button>
      {indicator && <span className="local-indicator">{indicator}</span>}
    </header>
    <div className="tool-scroll" ref={scroller}><div className="tool-content">
      <h1>{title}</h1>
      {view.panel === "publish" && <ArticlePublishing key={JSON.stringify([model.siteKey, model.edit?.path])}
        model={model} view={view} isolated={isolated} />}
      {(tags || visitedTags) && <div hidden={!tags}><Tags model={model} view={view} /></div>}
      {view.panel === "images" && folder}
      {view.panel === "images" && <Images model={model} view={view} asset={asset} />}
      {view.panel === "settings" && model.models && <button type="button" className="text-btn" onClick={()=>model.models?.openSettings()}>{t("Model settings")}</button>}
      {view.panel === "settings" && model.root && <AuthoringSettings key={model.siteKey} site={model.siteKey} />}
      {children}
    </div></div>
  </section>;
}

export function BuildAndPreview({ model, simulation, standalone = false, visible = true }: {
  model: BlogWorkspace; simulation?: boolean; standalone?: boolean; visible?: boolean;
}) {
  const { root, site, busy, dirty, run, revision, edit, previewBuildId, framework } = model;
  const output = site?.defaultHomepage?.status === "found";
  return <>
    {dirty && <p className="notice">{t("Preview this draft now. Save the article before building a release.")}</p>}
    <section className="phase">
      <h2>{simulation && <span>1</span>}{t("Build and preview")}</h2>
      <p className="hint">{!standalone ?
        t("Build locally with Studio. Previewing a draft leaves publication files unchanged.") : site?.directAstro ?
        t("Direct Astro builds are enabled. Only build a trusted site with your Windows permissions.") : site?.nativeBuilder ?
        t("Building with your selected tool and site templates. Check that drafts and private files are excluded.") :
        t("The built-in theme excludes draft and offline articles. Draft previews stay separate.")}</p>
      {site?.framework && <LocalSiteBuild site={root} framework={framework} run={run} dirty={dirty} disabled={busy} invoke={model.invoke}
        revision={revision} onBuild={model.registerBuild} previewDraft={edit && !edit.path.endsWith(".mdx") ? edit : undefined}
        missingImagesHint={t("Preview only. Restore these missing images or correct their paths, then rebuild.")}
        fixedTool={standalone && site?.nativeBuilder} localTheme={standalone && !site?.nativeBuilder} />}
      {visible && (!standalone || previewBuildId || output) && <BlogSitePreview publishing={standalone} key={previewBuildId} site={root} buildId={previewBuildId} invoke={model.invoke} />}
    </section>
  </>;
}

export function ExportToFolder({ model }: { model: BlogWorkspace }) {
  const { root, revision, busy, dirty, run, currentBuild: build } = model;
  return (
    <details className="export-area">
      <summary>{t("Export to a folder and recheck past exports")}</summary>
      <LocalSitePublish site={root} buildId={build?.previewId ? null : build?.id ?? null} revision={revision}
        disabled={busy || !!build?.active} dirty={dirty} invoke={model.invoke} run={run} />
    </details>
  );
}
