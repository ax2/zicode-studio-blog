import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType } from "react";
import { applyMarkdownTextareaEdit, insertMarkdownBlock, t } from "@zicode/studio-sdk";
import type { BlogWorkspace } from "./index";
import { BlogMarkdownEditor } from "./BlogMarkdownEditor";
import { BlogDraftPreview } from "./BlogDraftPreview";
import { BlogLinkCheck } from "./BlogLinkCheck";
import { DraftCopy } from "./DraftCopy";
import { IncomingLinks } from "./IncomingLinks";
import { Icon } from "./BlogIcon";
import type { View } from "./BlogLibrary";

export type MediaTools = {
  asset(site: string, name?: string): string | undefined;
  ImagePicker: ComponentType<{
    model: BlogWorkspace; kind: "body" | "cover"; selected: string; close(): void;
    apply(path: string, description: string): void;
  }>;
};

function Properties({ model, cover }: { model: BlogWorkspace; cover?(): void }) {
  const { site, edit, setEdit, article, framework, field, setDirty, busy, dirty, run, invoke } = model;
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
    {(["categories", "tags"] as const).map(key => <label key={key}>
      {key === "categories" ? t("Categories (comma separated)") : t("Tags (comma separated)")}
      <input value={edit[key]} title={t("Use double quotes around names containing commas.")}
        onChange={e => { setEdit({ ...edit, [key]: e.target.value }); setDirty(true); }} />
    </label>)}
    <div className="property-actions wide">
      {cover && <button className="text-btn" type="button" onClick={cover}><Icon name="image" size={15} />
        {article.heroImage ? t("Change cover") : t("Add cover")}</button>}
      {cover && article.heroImage && <button type="button" className="text-btn" onClick={() => field("heroImage", "")}>
        {t("Remove cover")}</button>}
      <label className="inline"><input type="checkbox" checked={article.draft} onChange={e => field("draft", e.target.checked)} />
        {t("Draft")}</label>
      {model.picks !== null && edit.original !== null && <button type="button" className="text-btn"
        disabled={busy || dirty || (!model.recommended && article.draft)} onClick={() => void run(model.toggleHome)}>
        <Icon name="star" size={15} solid={model.recommended} />
        {t(model.recommended ? "Remove homepage recommendation" : "Feature on homepage")}
      </button>}
    </div>
    {edit.original !== null && !dirty && <div className="wide">
      <IncomingLinks key={edit.path} site={site} path={edit.path} original={edit.original}
        invoke={invoke} run={run} refresh={model.refreshAfterWrite} />
    </div>}
  </section>;
}

export function Editor({ model, view, focus, toggleFocus, media }: {
  model: BlogWorkspace; view: View; focus: boolean; toggleFocus(): void; media?: MediaTools;
}) {
  const { site, busy, article, edit, preview, dirty, recovery, recoveryError, run, save, field, conflict } = model;
  const [properties, setProperties] = useState(false);
  const [failedCover, setFailedCover] = useState<string>();
  const [header, setHeader] = useState(true);
  const [picker, setPicker] = useState<{ kind: "body" | "cover"; start: number; end: number }>();
  const formId = useId();
  const original = edit?.original;
  const path = edit?.path;
  const { editorView, siteKey } = model;
  const opened = useRef<{ siteKey: string; path?: string } | null>(null);
  const ImagePicker = media?.ImagePicker;
  const cover = media?.asset(model.root, article?.heroImage ?? site?.catalog?.[path ?? ""]?.heroImage);
  useLayoutEffect(() => {
    // A save can change the original text without switching documents.
    if (opened.current?.siteKey === siteKey && opened.current.path === path) return;
    opened.current = { siteKey, path };
    setProperties(original === null);
    setPicker(undefined);
    setHeader(true);
    if (editorView.current) editorView.current.scrollTop = 0;
  }, [editorView, siteKey, path, original]);
  useEffect(() => {
    if (failedCover && failedCover !== cover) setFailedCover(undefined);
  }, [cover, failedCover]);

  if (!article || !edit || !site) return <div className="editor empty">
    {busy ? <p role="status">{t("Loading article…")}</p> : <>
      <Icon name="book" size={38} />
      <h2>{site?.paths.length ? t("Choose an article") : t("Write your first article")}</h2>
      <button className="btn primary" disabled={!model.root} onClick={view.create}><Icon name="add" />{t("Start an article")}</button>
    </>}
  </div>;
  const count = article.body.replace(/\s/g, "").length;
  const duration = Math.max(1, Math.ceil(count / (document.documentElement.lang === "en" ? 1000 : 390)));
  return <section className="editor blog-editor" aria-label={t("Article editor")}>
    <header className="editor-bar">
      <button className="icon-btn back-list" onClick={() => view.browse(view.filter, model.query)} aria-label={t("Article list")}><Icon name="back" /></button>
      <button className="icon-btn focus-btn" aria-controls={model.articleListId} aria-expanded={!focus} onClick={toggleFocus} title={focus ? t("Exit focus") : t("Focus mode")}
        aria-label={focus ? t("Exit focus") : t("Focus mode")}><Icon name={focus ? "shrink" : "panel"} /></button>
      <span className="save-state">{busy ? <span className="spinner" /> : dirty ? <i className="dirty-dot" /> : <Icon name={original === null ? "draft" : "checks"} size={17} />}
        {busy ? t("Working") : dirty ? t("Unsaved changes") : original === null ? t("New draft") : t("Saved locally")}</span>
      <div className="bar-actions">
        <button className="text-btn preview-toggle" aria-pressed={preview} aria-label={t("Markdown preview")} onClick={model.togglePreview}>
          <Icon name={preview ? "draft" : "preview"} />{preview ? t("Edit") : t("Preview")}
        </button>
        <button className="btn save-btn" type="submit" aria-label={t("Save article")} form={formId} disabled={busy || !dirty} title="Ctrl + S">
          <Icon name="save" size={16} />{t("Save article")}
        </button>
        <button className="btn primary" onClick={() => view.show("publish")}><Icon name="send" size={16} />{t("Publish")}</button>
      </div>
    </header>

    <form className="paper" id={formId} ref={model.editorView}
      onInvalid={() => setProperties(true)}
      onSubmit={event => { event.preventDefault(); void run(() => save()); }}>
      <div className="page-content">
        {!preview && recovery && !dirty && <div className="notice">
          {t("A local recovery copy is available.")}
          <button className="btn" type="button" disabled={busy} onClick={model.restore}>{t("Restore local copy")}</button>
        </div>}
        {recoveryError && <p role="status">{t("Local recovery storage is unavailable.")}</p>}
        {!preview && !focus && cover && failedCover !== cover && header &&
          <figure className="cover"><img key={cover} src={cover} alt="" onError={() => setFailedCover(cover)} />
            <button className="icon-btn" type="button" onClick={() => setHeader(false)}
              aria-label={t("Hide cover")} title={t("Hide cover")}><Icon name="close" size={16} /></button>
          </figure>}
        <fieldset className="write" disabled={busy || preview} hidden={preview}>
          <input className="article-title" aria-label={t("Title")} required value={article.title} onChange={e => field("title", e.target.value)}
            placeholder={t("Article title")} />
          <div className="meta">
            {article.draft && <em className="draft-chip">{t("Draft")}</em>}
            {article.pubDate && <span><Icon name="calendar" size={15} />{article.pubDate.slice(0, 10)}</span>}
            {edit.categories && <span><Icon name="folder" size={15} />{edit.categories}</span>}
            {edit.tags && <span className="tag-text"><Icon name="tag" size={15} />{edit.tags}</span>}
            {!header && <button type="button" className="text-btn" onClick={() => setHeader(true)}>{t("Show cover")}</button>}
            <button type="button" className="text-btn properties-btn" aria-expanded={properties} onClick={() => setProperties(value => !value)}>
              {t("Properties")}<Icon name="down" size={14} />
            </button>
          </div>
          {properties && <Properties model={model} cover={ImagePicker ? () => setPicker({ kind: "cover", start: 0, end: 0 }) : undefined} />}
          {conflict && edit.original !== null && <DraftCopy edit={edit} framework={model.framework} onSave={slug => void run(() => save(slug))} />}
          <BlogMarkdownEditor textarea={model.markdown} value={article.body} onChange={body => field("body", body)}
            insertImage={ImagePicker ? () => {
              const input = model.markdown.current;
              if (input) setPicker({ kind: "body", start: input.selectionStart, end: input.selectionEnd });
            } : undefined}
            formatIcon={name => <Icon name={name} size={18} />}
            extraTools={<button type="button" onClick={toggleFocus} aria-label={focus ? t("Leave focus mode") : t("Focus writing")}
              title={focus ? t("Leave focus mode") : t("Focus writing")}><Icon name={focus ? "shrink" : "focus"} size={17} /></button>} />
        </fieldset>
        {preview && <section className="preview">
          <BlogLinkCheck site={site} source={edit.path || (article.slug || "untitled") + ".md"} article={article}
            sourceSlug={edit.urlSlug || article.slug} customUrl={edit.customUrl} invoke={model.invoke} onLocate={model.onLocate} />
          <BlogDraftPreview title={article.title} body={article.body} onLocate={model.onLocate} />
        </section>}
      </div>
    </form>
    {picker && ImagePicker && <ImagePicker model={model} kind={picker.kind} selected={article.body.slice(picker.start, picker.end)}
      close={() => setPicker(undefined)}
      apply={(name, alt) => {
        if (picker.kind === "cover") {
          field("heroImage", name);
          setHeader(true);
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
    <footer className="editor-foot"><span><i />{t("Markdown text")}</span>
      <span>{count.toLocaleString()} {t("characters")}</span><span>{t("About {minutes} min read").replace("{minutes}", String(duration))}</span>
      <span title={edit.path}>{edit.path || t("New article")}</span>
    </footer>
  </section>;
}
