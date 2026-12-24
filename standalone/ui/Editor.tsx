import { useEffect, useId, useState } from "react";
import { applyMarkdownTextareaEdit, insertMarkdownBlock, t } from "@zicode/studio-sdk";
import { LocalImageSource } from "../../sdk/ReadOnlyMarkdown";
import type { BlogWorkspace } from "../../src";
import { BlogMarkdownEditor } from "../../src/BlogMarkdownEditor";
import { BlogDraftPreview } from "../../src/BlogDraftPreview";
import { BlogLinkCheck } from "../../src/BlogLinkCheck";
import { DraftCopy } from "../../src/DraftCopy";
import { IncomingLinks } from "../../src/IncomingLinks";
import { Icon } from "./Icon";
import { ImagePicker } from "./ImagePicker";
import { asset, l } from "./api";
import type { View } from "./Library";

function Properties({ model, cover }: { model: BlogWorkspace; cover(): void }) {
  const { site, edit, setEdit, article, framework, field, setDirty, busy, dirty, run, invoke } = model;
  if (!article || !edit || !site) return null;
  return <section className="properties" aria-label={l("文章属性", "Article properties")}>
    <label>{l("文章标识", "Slug")}
      <input required readOnly={edit.original !== null} value={article.slug} placeholder="my-first-note"
        onChange={event => field("slug", event.target.value)} />
    </label>
    <label>{t("Publication date")}
      <input required={framework === "astro"} value={article.pubDate} placeholder="YYYY-MM-DD"
        onChange={event => field("pubDate", event.target.value)} />
    </label>
    <label className="wide">{t("Description")}
      <input value={article.description} onChange={event => field("description", event.target.value)}
        placeholder={l("添加一段简短介绍", "A short introduction")} />
    </label>
    {(["categories", "tags"] as const).map(key => <label key={key}>
      {key === "categories" ? t("Categories (comma separated)") : t("Tags (comma separated)")}
      <input value={edit[key]} title={t("Use double quotes around names containing commas.")}
        onChange={e => { setEdit({ ...edit, [key]: e.target.value }); setDirty(true); }} />
    </label>)}
    <div className="property-actions wide">
      <button className="text-btn" type="button" onClick={cover}><Icon name="image" size={15} />
        {article.heroImage ? l("更换封面", "Change cover") : l("添加封面", "Add cover")}</button>
      {article.heroImage && <button type="button" className="text-btn" onClick={() => field("heroImage", "")}>
        {l("移除封面", "Remove cover")}</button>}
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

export function Editor({ model, view, focus, toggleFocus }: {
  model: BlogWorkspace; view: View; focus: boolean; toggleFocus(): void;
}) {
  const { site, busy, article, edit, preview, dirty, recovery, recoveryError, run, save, field, conflict } = model;
  const [properties, setProperties] = useState(false);
  const [missingCover, setMissingCover] = useState(false);
  const [header, setHeader] = useState(true);
  const [picker, setPicker] = useState<{ kind: "body" | "cover"; start: number; end: number }>();
  const formId = useId();
  const original = edit?.original;
  const path = edit?.path;
  const cover = asset(model.root, article?.heroImage ?? site?.catalog?.[path ?? ""]?.heroImage);
  useEffect(() => {
    setProperties(original === null);
    setPicker(undefined);
    setHeader(true);
    if (model.editorView.current) model.editorView.current.scrollTop = 0;
  }, [model.root, path]);
  useEffect(() => setMissingCover(false), [cover]);

  if (!article || !edit || !site) return <div className="editor empty">
    {busy ? <p role="status">{l("正在读取文章…", "Loading article…")}</p> : <>
      <Icon name="book" size={38} />
      <h2>{site?.paths.length ? l("选择一篇文章", "Choose an article") : l("写下第一篇文章", "Write your first article")}</h2>
      <button className="btn primary" disabled={!site} onClick={view.create}><Icon name="add" />{t("New article")}</button>
    </>}
  </div>;
  const count = article.body.replace(/\s/g, "").length;
  const duration = Math.max(1, Math.ceil(count / (document.documentElement.lang === "en" ? 1000 : 390)));
  return <section className="editor" aria-label={l("文章编辑器", "Article editor")}>
    <header className="editor-bar">
      <button className="icon-btn back-list" onClick={() => view.browse(view.filter)} aria-label={t("Article list")}><Icon name="back" /></button>
      <button className="icon-btn focus-btn" onClick={toggleFocus} title={focus ? l("退出专注模式", "Exit focus") : l("专注写作", "Focus mode")}
        aria-label={focus ? l("退出专注模式", "Exit focus") : l("专注写作", "Focus mode")}><Icon name={focus ? "shrink" : "panel"} /></button>
      <span className="save-state">{busy ? <span className="spinner" /> : dirty ? <i className="dirty-dot" /> : <Icon name="checks" size={17} />}
        {busy ? l("处理中", "Working") : dirty ? t("Unsaved changes") : l("已保存到本地", "Saved locally")}</span>
      <div className="bar-actions">
        <button className="text-btn preview-toggle" aria-pressed={preview} onClick={model.togglePreview}>
          <Icon name={preview ? "draft" : "preview"} />{preview ? l("编辑", "Edit") : l("预览", "Preview")}
        </button>
        <button className="btn save-btn" type="submit" form={formId} disabled={busy || !dirty} title="Ctrl + S">
          <Icon name="save" size={16} />{t("Save")}
        </button>
        <button className="btn primary" onClick={() => view.show("publish")}><Icon name="send" size={16} />{l("发布", "Publish")}</button>
      </div>
    </header>

    <form className="paper" id={formId} ref={model.editorView}
      onSubmit={event => { event.preventDefault(); void run(() => save()); }}>
      <div className="page-content">
        {!preview && recovery && !dirty && <div className="notice">
          {t("A local recovery copy is available.")}
          <button className="btn" type="button" disabled={busy} onClick={model.restore}>{t("Restore local copy")}</button>
        </div>}
        {recoveryError && <p role="alert">{t("Local recovery storage is unavailable.")}</p>}
        {!preview && !focus && cover && !missingCover && header &&
          <figure className="cover"><img src={cover} alt="" onError={() => setMissingCover(true)} />
            <button className="icon-btn" type="button" onClick={() => setHeader(false)}
              aria-label={l("收起封面", "Hide cover")} title={l("收起封面", "Hide cover")}><Icon name="close" size={16} /></button>
          </figure>}
        <fieldset className="write" disabled={busy || preview} hidden={preview}>
          <input className="article-title" aria-label={t("Title")} required value={article.title} onChange={e => field("title", e.target.value)}
            placeholder={l("输入文章标题", "Article title")} />
          <div className="meta">
            {article.draft && <em className="draft-chip">{t("Draft")}</em>}
            {article.pubDate && <span><Icon name="calendar" size={15} />{article.pubDate.slice(0, 10)}</span>}
            {edit.categories && <span><Icon name="folder" size={15} />{edit.categories}</span>}
            {edit.tags && <span className="tag-text"><Icon name="tag" size={15} />{edit.tags}</span>}
            {!header && <button type="button" className="text-btn" onClick={() => setHeader(true)}>{l("显示封面", "Show cover")}</button>}
            <button type="button" className="text-btn properties-btn" aria-expanded={properties} onClick={() => setProperties(value => !value)}>
              {l("文章属性", "Properties")}<Icon name="down" size={14} />
            </button>
          </div>
          {properties && <Properties model={model} cover={() => setPicker({ kind: "cover", start: 0, end: 0 })} />}
          {conflict && edit.original !== null && <DraftCopy edit={edit} framework={model.framework} onSave={slug => void run(() => save(slug))} />}
          <BlogMarkdownEditor textarea={model.markdown} value={article.body} onChange={body => field("body", body)}
            insertImage={() => {
              const input = model.markdown.current;
              if (input) setPicker({ kind: "body", start: input.selectionStart, end: input.selectionEnd });
            }}
            formatIcon={name => <Icon name={name} size={18} />}
            extraTools={<button type="button" onClick={toggleFocus} aria-label={focus ? l("退出专注", "Leave focus mode") : l("全屏编辑", "Focus writing")}
              title={focus ? l("退出专注", "Leave focus mode") : l("全屏编辑", "Focus writing")}><Icon name={focus ? "shrink" : "focus"} size={17} /></button>} />
        </fieldset>
        {preview && <section className="preview">
          <BlogLinkCheck site={site} source={edit.path || (article.slug || "untitled") + ".md"} article={article}
            sourceSlug={edit.urlSlug || article.slug} customUrl={edit.customUrl} invoke={model.invoke} onLocate={model.onLocate} />
          <LocalImageSource.Provider value={name => asset(model.root, name)}>
            <BlogDraftPreview title={article.title} body={article.body} onLocate={model.onLocate} />
          </LocalImageSource.Provider>
        </section>}
      </div>
    </form>
    {picker && <ImagePicker model={model} kind={picker.kind} selected={article.body.slice(picker.start, picker.end)}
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
    <footer className="editor-foot"><span><i />Markdown</span>
      <span>{count.toLocaleString()} {l("字", "characters")}</span><span>{l("约 ", "")}{duration}{l(" 分钟阅读", " min read")}</span>
      <span title={edit.path}>{edit.path || l("新文章", "New article")}</span>
    </footer>
  </section>;
}
