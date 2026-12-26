import { useRef, useState } from "react";
import { l } from "../api";
import { Icon } from "../Icon";
import { ContentPreview } from "./ContentPreview";
import { localRoute, pagePath } from "./ContentTargets";
import type { PanelProps, StaticPage } from "./types";

const reserved = new Set([
  "blog", "topics", "software", "apps", "private", "novel", "novels", "en", "images", "heroes", "featured",
  "uploads", "assets", "fonts", "og", "thumbs", "image-gallery", "software-assets", "404", "index", "api",
]);

function uniqueSlug(base: string, used: Set<string>) {
  const stem = base.slice(0, 70).replace(/-+$/, "") || "new-page";
  let slug = stem;
  for (let i = 2; used.has(slug) || reserved.has(slug); i++) slug = stem + "-" + i;
  return slug;
}

export function ContentPages({ value, update, builtins, origin }: PanelProps) {
  const { pages } = value;
  const originals = new Set(builtins.map(page => page.slug));
  const used = new Set(pages.map(page => page.slug));
  const entries = [...pages, ...builtins.filter(page => !used.has(page.slug))];
  const [query, setQuery] = useState("");
  const [selected, select] = useState(0);
  const [preview, setPreview] = useState(false);
  const [confirm, setConfirm] = useState(false);
  // A reserved template name cannot turn a new page into an override, even mid-keystroke.
  const [collisions, setCollisions] = useState<Record<number, string>>({});
  const titleInput = useRef<HTMLInputElement>(null);
  const index = entries[selected] ? selected : 0;
  const page = entries[index];
  const template = index >= pages.length;
  const override = page && !template && originals.has(page.slug);
  const slug = page?.slug || collisions[index] || "";
  const route = "/" + slug;
  const menuCount = [...value.menu.header, ...value.menu.footer].filter(item => localRoute(item.href, origin) === route).length;
  const seoCount = value.seo.rules.filter(rule => localRoute(rule.path, origin) === route).length;
  const matches = entries.map((entry, i) => ({ entry, i })).filter(({ entry }) =>
    [entry.title, entry.slug, entry.description, entry.body].some(part => part.toLowerCase().includes(query.trim().toLowerCase())));
  const slugError = !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 80
    ? l("请用小写字母、数字和单个连字符，最多 80 个字符。", "Use lowercase letters, digits and single hyphens, up to 80 characters.")
    : originals.has(slug) && !override
      ? l("该地址属于内建页，请换一个地址或从内建页开始自定义。", "This path belongs to a template. Choose another or customize the template.")
      : !override && reserved.has(slug) ? l("这个地址由站点保留。", "The site reserves this path.")
      : pages.some((other, i) => i !== index && other.slug === slug) ? l("地址已被其他页面使用。", "Another page already uses this path.") : "";
  function choose(next: number) {
    select(next);
    setConfirm(false);
    setPreview(false);
  }
  function append(entry: StaticPage) {
    update({ pages: [...pages, entry] });
    setQuery("");
    choose(pages.length);
    requestAnimationFrame(() => titleInput.current?.select());
  }
  function create(source?: StaticPage) {
    const base = source && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.slug) ? source.slug.slice(0, 60).replace(/-+$/, "") + "-copy" : "new-page";
    append({
      slug: uniqueSlug(base, new Set([...used, ...originals])),
      title: source ? source.title.slice(0, 112) + l(" 副本", " copy") : l("未命名页面", "Untitled page"),
      body: source?.body || "", description: source?.description || "", hidden: true, noindex: !!source?.noindex,
    });
  }
  function edit(patch: Partial<StaticPage>) {
    if (template) return;
    setConfirm(false);
    update({ pages: pages.map((entry, i) => i === index ? { ...entry, ...patch } : entry) });
  }
  function changeSlug(next: string) {
    const conflict = originals.has(next);
    setCollisions({ ...collisions, [index]: conflict ? next : "" });
    edit({ slug: conflict ? "" : next });
  }
  function remove() {
    const next = pages.filter((_, i) => i !== index);
    const remaining = builtins.filter(item => !next.some(other => other.slug === item.slug));
    const nextCollisions: Record<number, string> = {};
    pages.forEach((_, i) => {
      if (i !== index && collisions[i]) nextCollisions[i > index ? i - 1 : i] = collisions[i];
    });
    setCollisions(nextCollisions);
    update({ pages: next });
    setQuery("");
    choose(override ? next.length + remaining.findIndex(item => item.slug === page.slug) : Math.max(index - 1, 0));
  }

  return <div className="cs-stack">
    <div className="cs-bar">
      <label className="cs-search"><Icon name="search" size={16} />
        <input type="search" aria-label={l("搜索页面", "Search pages")} placeholder={l("搜索页面或正文", "Search pages or body")}
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <small>{matches.length} / {entries.length}</small>
      <button type="button" className="btn primary" onClick={() => create()}><Icon name="add" size={16} />{l("新建页面", "New page")}</button>
    </div>

    {entries.length === 0 ? <p className="cs-empty">{l("从新建页面开始。新页面默认下线。", "Create a page to begin. New pages start offline.")}</p>
    : <div className="cs-split">
      <div className="cs-list cs-scroll" role="group" aria-label={l("页面列表", "Page list")}>
        {matches.map(({ entry, i }) =>
          <button type="button" className="cs-choice" key={i} aria-pressed={index === i} onClick={() => choose(i)}>
            <span><b>{entry.title || l("未命名", "Untitled")}</b>{entry.hidden && <small className="cs-off">{l("下线", "Offline")}</small>}</span>
            <span><code>{pagePath(entry)}</code>{originals.has(entry.slug) && <small>{i >= pages.length ? l("内建", "Built-in") : l("覆盖", "Custom")}</small>}</span>
          </button>)}
        {!matches.length && <p className="cs-empty">{l("没有匹配的页面", "No matching pages")}</p>}
      </div>

      <div className="cs-stack">
        <div className="cs-bar">
          {template ? <button type="button" className="btn" onClick={() => append({ ...page })}>
            <Icon name="draft" size={16} />{l("自定义页面", "Customize page")}
          </button> : <div className="cs-segment">
            <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>{l("编辑", "Edit")}</button>
            <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>{l("预览", "Preview")}</button>
          </div>}
          <button type="button" className="text-btn cs-last" onClick={() => create(page)}>
            <Icon name="copy" size={16} />{l("复制页面", "Duplicate page")}
          </button>
        </div>
        {template && <p className="cs-note">{l("以下为内建模板的纯文本参考。自定义后会用 Markdown 替代模板内容，可随时恢复。",
          "This is a plain-text reference. Customizing replaces the template with Markdown. You can restore it anytime.")}</p>}
        {template || preview ? <>
          <ContentPreview page={page} plain={template} />
          {!template && <small>{l("简化预览仅显示文本、排版和链接名称，不加载外部资源。", "Text-only preview with formatting and link labels. No external media is loaded.")}</small>}
        </> : <>
          <label className="cs-field">{l("页面标题", "Page title")}
            <input ref={titleInput} value={page.title} maxLength={120} required onChange={event => edit({ title: event.target.value })} />
          </label>
          <label className="cs-field">{l("页面地址", "Page slug")}
            <input value={slug} readOnly={override} required maxLength={80} spellCheck={false}
              aria-invalid={!!slugError} onChange={event => changeSlug(event.target.value)} />
          </label>
          {slugError ? <small role="alert" className="cs-error">{slugError}</small> : <code className="cs-subline">{pagePath(page)}</code>}
          <label className="cs-field">{l("页面摘要", "Page description")}
            <textarea value={page.description} maxLength={600} rows={2} onChange={event => edit({ description: event.target.value })} />
          </label>
          <label className="cs-field">{l("Markdown 正文", "Markdown body")}
            <textarea className="cs-body" value={page.body} maxLength={60000} rows={11} onChange={event => edit({ body: event.target.value })} />
          </label>
        </>}

        {!template && <>
          {slug && (menuCount > 0 || seoCount > 0) && <p className="cs-note">
            {l("引用此地址的菜单项", "Menu references")} · {menuCount}　{l("SEO 规则", "SEO rules")} · {seoCount}
            <small>{l("更名、下线或删除不会自动修改这些引用，请一并检查。", "Renaming, unpublishing or deleting will not rewrite these references. Review them before publishing.")}</small>
          </p>}
          <div className="cs-bar">
            <label><input type="checkbox" checked={!page.hidden} onChange={event => edit({ hidden: !event.target.checked })} />{l("上线页面", "Publish page")}</label>
            <label><input type="checkbox" checked={page.noindex} onChange={event => edit({ noindex: event.target.checked })} />{l("禁止索引", "No indexing")} (noindex)</label>
          </div>
          <div className="cs-danger">
            {confirm ? <div className="cs-bar" role="group" aria-label={l("确认移除", "Confirm removal")}>
              <small>{override ? l("移除自定义内容，恢复原始模板？", "Remove custom content and restore the original template?")
                : l("删除这个页面及正文？请同步检查菜单链接。", "Delete this page and its content? Check any menu links.")}</small>
              <button type="button" className="btn" onClick={() => setConfirm(false)}>{l("取消", "Cancel")}</button>
              <button type="button" className="btn cs-error" onClick={remove}>{override ? l("确认恢复", "Confirm restore") : l("确认删除", "Confirm delete")}</button>
            </div> : <button type="button" className="text-btn cs-error" onClick={() => setConfirm(true)}>
              {override ? l("恢复内建模板", "Restore template") : l("删除页面", "Delete page")}
            </button>}
          </div>
        </>}
      </div>
    </div>}
  </div>;
}
