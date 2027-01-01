import { useId, useLayoutEffect, useRef, useState, type ReactNode, type ComponentType } from "react";
import { applyMarkdownTextareaEdit, insertMarkdownBlock, t } from "@zicode/studio-sdk";
import type { BlogWorkspace } from "./index";
import type { VisualEditor } from "./visualTypes";
import { BlogMarkdownEditor } from "./BlogMarkdownEditor";
import { TermField } from "./BlogTerms";
import { WriteDraft } from "./WriteDraft";
import { PullRecovery } from "./PullReadback";
import { ArticleArt, type ArtSelection } from "./ArticleArt";
import { ImageAltReview } from "./ImageAltReview";
import { LocalImage } from "./BlogImages";
import { BodyImages, BlogDraftPreview } from "./BlogDraftPreview";
import { BlogLinkCheck } from "./BlogLinkCheck";
import { PublishArticle } from "./PublishArticle";
import { DraftCopy } from "./DraftCopy";
import { draftNameConflict } from "./articleEdit";
import { IncomingLinks } from "./IncomingLinks";
import { Icon } from "./BlogIcon";
import type { View } from "./BlogLibrary";

export type MediaTools = {
  asset(site: string, name?: string): string | File | undefined;
  folder?: ReactNode;
  connected?: boolean;
  needsFolder?: boolean;
  ImagePicker?: ComponentType<{
    model: BlogWorkspace; kind: "body" | "cover"; selected: string; close(): void;
    apply(path: string, description: string): void;
  }>;
};

function Properties({ model, cover, view }: { model: BlogWorkspace; cover?(): void; view: View }) {
  const { site, edit, article, framework, field, busy, dirty, run, invoke } = model;
  if (!article || !edit || !site) return null;
  return <section className="properties" aria-label={t("Article properties")}>
    <label>{t("Article slug")}
      <input required readOnly={edit.original !== null} value={article.slug} placeholder="my-first-note"
        onChange={event => field("slug", event.target.value)} />
    </label>
    <label>{t("Publication date")}
      <input required={framework === "astro"} value={article.pubDate} placeholder="YYYY-MM-DD"
        onChange={event => field("pubDate", event.target.value)} />
    </label>
    <label className="wide">{t("Description")}
      <input value={article.description} onChange={event => field("description", event.target.value)}
        placeholder={t("A short introduction")} />
    </label>
    <TermField kind="categories" model={model} />
    <TermField kind="tags" model={model} />
    <div className="property-actions wide">
      {cover && <button className="text-btn" type="button" onClick={cover}><Icon name="image" size={15} />
        {article.heroImage ? t("Change cover") : t("Add cover")}</button>}
      {cover && article.heroImage && <button type="button" className="text-btn" onClick={() => field("heroImage", "")}>
        {t("Remove cover")}</button>}
      <label className="inline"><input type="checkbox" checked={article.draft} onChange={e => field("draft", e.target.checked)} />
        {t("Draft")}</label>
      <label className="inline"><input type="checkbox" checked={!!article.pinned} onChange={e => field("pinned", e.target.checked)} />
        {t("Pin article")}</label>
      <label className="inline"><input type="checkbox" checked={!!article.recommended} onChange={e => field("recommended", e.target.checked)} />
        {t("Recommend article")}</label>
      {site.siteSettings && view.placements && edit.original !== null && <>
        <button type="button" className="text-btn" onClick={() => view.placements?.("pinned")}>
          {t("Homepage pins")}<Icon name="right" size={15} />
        </button>
        <button type="button" className="text-btn" onClick={() => view.placements?.("featured")}>
          {t("Homepage recommendations")}<Icon name="right" size={15} />
        </button>
      </>}
      {model.picks !== null && edit.original !== null && <button type="button" className="text-btn"
        disabled={busy || dirty || (!model.recommended && article.draft)} onClick={() => void run(model.toggleHome)}>
        <Icon name="star" size={15} solid={model.recommended} />
        {t(model.recommended ? "Remove homepage recommendation" : "Feature on homepage")}
      </button>}
    </div>
    {(site.siteSettings || model.picks !== null) && <small className="wide">
      {t("Pin and recommend are article fields. Homepage settings are managed separately.")}
    </small>}
    {edit.original !== null && !dirty && <div className="wide">
      <IncomingLinks key={edit.path} site={site} path={edit.path} original={edit.original}
        invoke={invoke} run={run} refresh={model.refreshAfterWrite} />
    </div>}
  </section>;
}

export function Editor({ model, view, focus, toggleFocus, media, isolated }: {
  isolated?: boolean;
  model: BlogWorkspace; view: View; focus: boolean; toggleFocus(): void; media?: MediaTools;
}) {
  const { site, busy, article, edit, preview, dirty, recovery, recoveryError, run, save, field, conflict } = model;
  const { sourceMode, setSourceMode } = model;
  const visual = useRef<VisualEditor | null>(null);
  const [publish, setPublish] = useState(false);
  useLayoutEffect(() => setPublish(false), [view.panel, model.siteKey]);
  const [properties, setProperties] = useState(false);
  const [compact, setCompact] = useState(false);
  const [art, setArt] = useState<ArtSelection | null>(null);
  const [writing, setWriting] = useState(false);
  const artButton = useRef<HTMLButtonElement>(null);
  const [header, setHeader] = useState(true);
  const [picker, setPicker] = useState<{ kind: "body" | "cover"; start: number; end: number; visual?: VisualEditor; selected?: string }>();
  const formId = useId();
  const original = edit?.original;
  const path = edit?.path;
  const { editorView, siteKey } = model;
  const opened = useRef<{ siteKey: string; path?: string } | null>(null);
  const ImagePicker = media?.ImagePicker;
  function mode(source: boolean) {
    setSourceMode(source);
    if (preview) model.togglePreview();
  }
  const coverName = article?.heroImage ?? site?.catalog?.[path ?? ""]?.heroImage;
  const cover = media?.asset(model.root, coverName);
  useLayoutEffect(() => {
    // A save can change the original text without switching documents.
    if (opened.current?.siteKey === siteKey && opened.current.path === path) return;
    if (opened.current?.path) setPublish(false);
    opened.current = { siteKey, path };
    setProperties(original === null);
    setArt(null);
    setWriting(false);
    setPicker(undefined);
    setHeader(true);
    setCompact(false);
    if (editorView.current) editorView.current.scrollTop = 0;
  }, [editorView, siteKey, path, original]);

  if (model.readback.pending && view.panel === "editor") return <div className="editor empty"><PullRecovery model={model} /></div>;
  if (!article || !edit || !site) return <div className="editor empty">
    {busy ? <p role="status">{t("Loading article…")}</p> : <>
      <Icon name="book" size={38} />
      <h2>{site?.paths.length ? t("Choose an article") : t("Write your first article")}</h2>
      <button className="btn primary" disabled={!model.root} onClick={view.create}><Icon name="add" />{t("Start an article")}</button>
    </>}
  </div>;
  const coverImage = cover && <figure className="cover">
    <div role={preview ? undefined : "button"} tabIndex={preview ? undefined : 0}
      aria-label={preview ? undefined : t("Update cover")} title={preview ? undefined : t("Update cover")}
      onClick={() => { if (!preview && !busy) setArt({ target: "cover" }); }}
      onKeyDown={event => {
        if (!preview && !busy && ["Enter", " "].includes(event.key)) { event.preventDefault(); setArt({ target: "cover" }); }
      }}>
      <LocalImage source={cover} alt={t("Article cover")} eager fallback={<small>{t("Image unavailable")} · {coverName}</small>} />
    </div>
    {!preview && <button className="icon-btn" type="button" onClick={() => setHeader(false)}
      aria-label={t("Hide cover")} title={t("Hide cover")}><Icon name="close" size={16} /></button>}
  </figure>;
  const count = article.body.replace(/\s/g, "").length;
  const duration = Math.max(1, Math.ceil(count / (document.documentElement.lang === "en" ? 1000 : 390)));
  return <section className="editor blog-editor" aria-label={t("Article editor")}>
    <header className="editor-bar">
      <button className="icon-btn back-list" onClick={view.backToList} aria-label={t("Article list")}><Icon name="back" /></button>
      <button className="icon-btn focus-btn" aria-controls={model.articleListId} aria-expanded={!focus} onClick={toggleFocus} title={focus ? t("Exit focus") : t("Focus mode")}
        aria-label={focus ? t("Exit focus") : t("Focus mode")}><Icon name={focus ? "shrink" : "panel"} /></button>
      <span className="save-state">{busy ? <span className="spinner" /> : dirty ? <i className="dirty-dot" /> : <Icon name={original === null ? "draft" : "checks"} size={17} />}
        {busy ? t("Working") : dirty ? t("Unsaved changes") : original === null ? t("New draft") : t("Saved locally")}</span>
      <div className="bar-actions">
        <div className="editor-mode" role="group" aria-label={t("Editing mode")}>
          <button type="button" aria-label={t("Visual editor")} aria-pressed={!sourceMode && !preview}
            disabled={busy} onClick={() => mode(false)}>{t("Visual")}</button>
          <button type="button" aria-label={t("Markdown source")} aria-pressed={sourceMode && !preview}
            disabled={busy} onClick={() => mode(true)}>{t("Source")}</button>
        </div>
        <button className="text-btn preview-toggle" aria-pressed={preview} aria-label={t("Markdown preview")} onClick={model.togglePreview}>
          <Icon name={preview ? "draft" : "preview"} />{preview ? t("Edit") : t("Preview")}
        </button>
        <button className="btn save-btn" type="submit" aria-label={t("Save article")} form={formId} disabled={busy || !dirty} title="Ctrl + S">
          <Icon name="save" size={16} />{t("Save article")}
        </button>
        <button className="btn primary" aria-expanded={publish} disabled={busy} onClick={() => setPublish(!publish)}>
          <Icon name="send" size={16} />{t("Publish article")}
        </button>
      </div>
    </header>

    {writing && <WriteDraft model={model} close={() => setWriting(false)} />}
    {art && <ArticleArt selection={art} key={JSON.stringify([siteKey, path])} model={model} close={() => {
      setArt(null);
      artButton.current?.focus({ preventScroll: true });
    }} />}
    {publish && <PublishArticle key={JSON.stringify([model.siteKey, model.edit?.path])}
      model={model} view={view} isolated={isolated} close={() => setPublish(false)} />}
    <form className="paper" id={formId} ref={model.editorView}
      onInvalid={() => { setCompact(false); setProperties(true); }}
      onSubmit={event => { event.preventDefault(); void run(() => save()); }}>
      <div className="page-content">
        {!preview && recovery && !dirty && <div className="notice">
          {t("A local recovery copy is available.")}
          <button className="btn" type="button" disabled={busy} onClick={model.restore}>{t("Restore local copy")}</button>
        </div>}
        {recoveryError && <p role="status">{t("Local recovery storage is unavailable.")}</p>}
        {view.panel === "editor" && media?.needsFolder && (preview || !compact) && media.folder}
        {!preview && !compact && !focus && header && coverImage}
        <fieldset className="write" disabled={busy || preview} hidden={preview}>
          <div className="title-panel" hidden={compact}>
            <input className="article-title" aria-label={t("Title")} required value={article.title} onChange={e => field("title", e.target.value)}
              placeholder={t("Article title")} />
            <div className="meta">
              {article.draft && <em className="draft-chip">{t("Draft")}</em>}
              {article.pubDate && <span><Icon name="calendar" size={15} />{article.pubDate.slice(0, 10)}</span>}
              {edit.categories && <span><Icon name="folder" size={15} />{edit.categories}</span>}
              {edit.tags && <span className="tag-text"><Icon name="tag" size={15} />{edit.tags}</span>}
              {original === null && !article.body && !recovery && <button className="text-btn" type="button"
                onClick={() => setWriting(true)}><Icon name="draft" size={15} />{t("AI writing")}</button>}
              <button ref={artButton} type="button" className="text-btn art-open" onClick={() => {
                // Keep the open dialog visible if the host narrows to one pane.
                if (view.mobile === "list") view.show("editor");
                setArt({});
              }}>
                <Icon name="image" size={15} />{t("AI images")}
              </button>
              {!header && <button type="button" className="text-btn" onClick={() => setHeader(true)}>{t("Show cover")}</button>}
              <button type="button" className="text-btn properties-btn" aria-expanded={properties} onClick={() => setProperties(value => !value)}>
                {t("Properties")}<Icon name="down" size={14} />
              </button>
            </div>
            {properties && <Properties model={model} view={view} cover={ImagePicker ? () => setPicker({ kind: "cover", start: 0, end: 0 }) : undefined} />}
          </div>
          {conflict && edit.original !== null && <DraftCopy edit={edit} framework={model.framework}
            onTargetChange={() => { if (model.status === t(draftNameConflict)) model.setStatus(""); }}
            onSave={target => void run(() => save(target))} />}
          <BlogMarkdownEditor textarea={model.markdown}
            visual={{ documentKey: JSON.stringify([siteKey, path]), source: sourceMode, editor: visual, locked: busy || preview,
              image: name => media?.asset(model.root, name),
              updateImage: position => setArt({ target: "body", position }),
              fallback() {
                setSourceMode(true);
                model.setStatus(t("Visual editing unavailable. Switched to Markdown source with your last draft."));
              },
            }} value={article.body} onChange={body => field("body", body)}
            insertImage={ImagePicker ? () => {
              if (!sourceMode) {
                const editor = visual.current;
                if (editor) setPicker({ kind: "body", start: 0, end: 0, visual: editor, selected: editor.selected() });
                return;
              }
              const input = model.markdown.current;
              if (input) setPicker({ kind: "body", start: input.selectionStart, end: input.selectionEnd });
            } : undefined}
            formatIcon={name => <Icon name={name} size={18} />}
            illustrations={!preview && <BodyImages key={JSON.stringify([siteKey, path])} site={model.root} media={media} body={article.body}
              updateImage={position => setArt({ target: "body", position })} />}
            extraTools={<><button type="button" aria-expanded={!compact} onClick={() => setCompact(!compact)}
              aria-label={t(compact ? "Show title and properties" : "Hide title and properties")}
              title={t(compact ? "Show title and properties" : "Hide title and properties")}>
              <Icon name="down" size={17} />
            </button><button type="button" onClick={toggleFocus} aria-label={focus ? t("Leave focus mode") : t("Focus writing")}
              title={focus ? t("Leave focus mode") : t("Focus writing")}><Icon name={focus ? "shrink" : "focus"} size={17} /></button></>} />
        </fieldset>
        {preview && <section className="preview">
          <BlogDraftPreview title={article.title} body={article.body} site={model.root} media={media} cover={coverImage} />
          <ImageAltReview body={article.body} onLocate={model.onLocate} />
          <BlogLinkCheck site={site} source={edit.path || (article.slug || "untitled") + ".md"} article={article}
            sourceSlug={edit.urlSlug || article.slug} customUrl={edit.customUrl} invoke={model.invoke} onLocate={model.onLocate} />
        </section>}
      </div>
    </form>
    {picker && ImagePicker && <ImagePicker model={model} kind={picker.kind} selected={picker.selected ?? article.body.slice(picker.start, picker.end)}
      close={() => setPicker(undefined)}
      apply={(name, alt) => {
        if (picker.kind === "cover") {
          field("heroImage", name);
          setHeader(true);
          return;
        }
        if (picker.visual) {
          if (visual.current !== picker.visual || sourceMode) throw Error("blog_file_changed");
          picker.visual.format("image", name, alt);
          return;
        }
        const input = model.markdown.current;
        if (!input || input.value !== article.body) throw Error("blog_file_changed");
        const caption = alt.replace(/[\\\[\]]/g, "\\$&");
        const src = name.trim().replace(/[\s()<>\\]/g, ch => "%" + ch.charCodeAt(0).toString(16).padStart(2, "0"));
        const next = "![" + caption + "](" + src + ")";
        const change = insertMarkdownBlock(input.value, picker.start, picker.end, { next, cursor: next.length });
        applyMarkdownTextareaEdit(input, change, body => field("body", body));
      }} />}
    <footer className="editor-foot"><span><i />{t(sourceMode ? "Markdown text" : "Visual editor")}</span>
      <span>{count.toLocaleString()} {t("characters")}</span><span>{t("About {minutes} min read").replace("{minutes}", String(duration))}</span>
      <span title={edit.path}>{edit.path || t("New article")}</span>
    </footer>
  </section>;
}
