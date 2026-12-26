import { useRef, useState } from "react";
import { l } from "../api";
import { Icon } from "../Icon";
import { destinations, TargetPicker, validLink } from "./ContentTargets";
import { pathKey, type Target } from "./map-targets";
import { SitemapPanel } from "./SitemapPanel";
import type { PanelProps, SeoRule, SeoSettings } from "./types";

function alternate(origin: string, href: string, rule?: SeoRule) {
  if (!rule?.canonical) return false;
  try { return new URL(rule.canonical, origin).href !== new URL(href, origin).href; }
  catch { return true; }
}

function localPath(path: string) {
  return path.startsWith("/") && validLink(path) && !/[?#]/.test(path);
}

function url(origin: string, path: string) {
  return path.startsWith("/") ? origin.replace(/\/+$/, "") + path : path;
}

export function ContentSeo(props: PanelProps) {
  const { value, update, origin } = props;
  const { seo } = value;
  const { rules } = seo;
  const [cursor, select] = useState(0);
  const pathInput = useRef<HTMLInputElement>(null);
  const index = rules[cursor] ? cursor : 0;
  const active = rules[index];
  const lookup = new Map<string, Target>();
  for (const target of destinations(props)) {
    if (!localPath(target.href)) continue;
    const key = pathKey(target.href);
    if (!lookup.has(key) || lookup.get(key)?.direct) lookup.set(key, target);
  }
  const targets = [...lookup.values()];
  const overrides = new Map(rules.filter(entry => localPath(entry.path)).map(entry => [pathKey(entry.path), entry]));
  const chosen = active && lookup.get(pathKey(active.path));
  const duplicate = active && rules.some((entry, i) => i !== index && pathKey(entry.path) === pathKey(active.path));
  const pathError = active && (!localPath(active.path) || duplicate);
  const canonicalError = !!active?.canonical && (!validLink(active.canonical) || active.canonical.includes("#"));
  const snippetTitle = active?.title || (active && active.path !== "/" && chosen?.title) || seo.siteTitle;
  const snippetText = active?.description || chosen?.description || seo.description;
  const snippetUrl = url(origin, active?.canonical || active?.path || "/");
  const excluded = chosen?.noindex || active?.noindex;
  const sitemap = Array.from(lookup.entries()).filter(([key, entry]) =>
    !entry.noindex && !overrides.get(key)?.noindex && !alternate(origin, entry.href, overrides.get(key)));

  function write(patch: Partial<SeoSettings>) {
    update({ seo: { ...seo, ...patch } });
  }
  function change(patch: Partial<SeoRule>) {
    write({ rules: rules.map((entry, i) => i === index ? { ...entry, ...patch } : entry) });
  }
  function add(path = targets.find(target => !overrides.has(pathKey(target.href)))?.href || "") {
    write({ rules: [...rules, { path, title: "", description: "", canonical: "", noindex: false }] });
    select(rules.length);
  }
  function edit(path: string) {
    const existing = rules.findIndex(rule => pathKey(rule.path) === pathKey(path));
    if (existing === -1) add(path);
    else select(existing);
    requestAnimationFrame(() => {
      pathInput.current?.focus({ preventScroll: true });
      pathInput.current?.scrollIntoView?.({ block: "center" });
    });
  }
  function remove() {
    write({ rules: rules.filter((_, i) => i !== index) });
    select(Math.max(0, index - 1));
  }
  return <div className="cs-stack">
    <div className="cs-columns">
      <div className="cs-stack">
        <h3>{l("站点信息", "Site identity")}</h3>
        <label className="cs-field">{l("站点标题", "Site title")}
          <input value={seo.siteTitle} maxLength={120} onChange={event => write({ siteTitle: event.target.value })} />
        </label>
        <label className="cs-field">{l("站点摘要", "Site description")}
          <textarea rows={3} maxLength={600} value={seo.description} onChange={event => write({ description: event.target.value })} />
        </label>
        <label className="cs-field">{l("权威作者或机构", "Author or organization")}
          <input value={seo.author} maxLength={120} onChange={event => write({ author: event.target.value })} />
        </label>
      </div>
      <div className="cs-stack">
        <h3>{l("生成式搜索可读性", "Generative search readability")}</h3>
        <label className="cs-field">{l("结构化摘要", "Structured summary")}
          <textarea maxLength={4000} rows={5} value={seo.summary}
            placeholder={l("本站由谁维护、覆盖哪些主题、有哪些可引用的一手资料？", "Who maintains the site? Which topics and first-hand sources does it cover?")}
            onChange={event => write({ summary: event.target.value })} />
        </label>
        <label><input type="checkbox" checked={seo.llms} onChange={event => write({ llms: event.target.checked })} />
          {l("生成 llms.txt", "Generate llms.txt")}
        </label>
        <div className="cs-note">
          <strong>{seo.siteTitle || l("缺少站点标题", "Site title missing")}</strong>
          <small>{seo.author || l("未填写作者", "Author missing")}</small>
          <p className="cs-plain">{seo.summary || seo.description || l("需要提供站点介绍。", "Add an introduction to the site.")}</p>
          <small>{seo.llms ? l("摘要预览 · 发布后检查 /llms.txt", "Summary preview · Check /llms.txt after publishing")
            : l("当前不生成 llms.txt", "llms.txt generation is off")}</small>
        </div>
      </div>
    </div>

    <div className="cs-bar cs-divider">
      <h3>{l("单页 SEO", "Page overrides")} · {rules.length}</h3>
      <button type="button" className="btn cs-last" onClick={() => add()}><Icon name="add" size={16} />{l("添加规则", "Add rule")}</button>
    </div>
    <div className="cs-columns">
      {active && <div className="cs-stack">
        <label className="cs-field">{l("当前规则", "Selected rule")}
          <select value={index} onChange={event => select(Number(event.target.value))}>
            {rules.map((entry, i) => <option key={i} value={i}>{entry.path || l("未指定地址", "No path")} {entry.noindex ? "· noindex" : ""}</option>)}
          </select>
        </label>
        <label className="cs-field">{l("站内路径", "Page path")}
          <input ref={pathInput} required maxLength={1024} spellCheck={false} value={active.path} aria-invalid={pathError}
            onChange={event => change({ path: event.target.value })} placeholder="/about/" />
        </label>
        {pathError && <small role="alert" className="cs-error">{duplicate
          ? l("该地址已有规则。", "A rule already exists for this path.")
          : l("请输入以 / 开头、不含查询参数和锚点的站内路径。", "Use a root-relative path without a query or fragment.")}</small>}
        <TargetPicker key={index} targets={targets} onPick={target => change({ path: target.href })} />
        <label className="cs-field">{l("覆盖标题", "Title override")}
          <input value={active.title} maxLength={120} placeholder={l("留空沿用默认值", "Inherit by default")} onChange={event => change({ title: event.target.value })} />
        </label>
        <label className="cs-field">{l("覆盖摘要", "Description override")}
          <textarea value={active.description} rows={3} maxLength={600} placeholder={l("留空沿用默认值", "Inherit by default")}
            onChange={event => change({ description: event.target.value })} />
        </label>
        <label className="cs-field">{l("规范链接", "Canonical URL")}
          <input maxLength={1024} value={active.canonical} placeholder={url(origin, active.path)} spellCheck={false}
            aria-invalid={canonicalError} onChange={event => change({ canonical: event.target.value })} />
        </label>
        {canonicalError && <small className="cs-error" role="alert">{l("仅允许站内地址或 HTTPS 链接。", "Use a root-relative path or HTTPS URL.")}</small>}
        <div className="cs-bar">
          <label><input type="checkbox" checked={active.noindex} onChange={event => change({ noindex: event.target.checked })} />{l("禁止索引", "No indexing")} (noindex)</label>
          <button type="button" className="text-btn cs-error cs-last" onClick={remove}>{l("移除规则", "Remove rule")}</button>
        </div>
      </div>}
      <div className="cs-stack">
        <div className="cs-panel">
          <h3>{l("搜索摘要预览", "Search snippet preview")}</h3>
          <code>{snippetUrl}</code>
          <strong className="cs-snippet">{snippetTitle || l("缺少标题", "Title missing")}</strong>
          <p>{snippetText || l("缺少摘要", "Description missing")}</p>
          <small>{l("标题", "Title")} {Array.from(snippetTitle).length} · {l("摘要", "Description")} {Array.from(snippetText).length} {l("字", "characters")}</small>
        </div>
        {excluded && <p className="cs-note">{chosen?.noindex ? l("页面自身已禁止索引。", "This page itself disallows indexing.")
          : l("此规则已禁止索引，站点地图预览会排除该页。", "This rule excludes the page from the sitemap preview.")}</p>}
        {active && !canonicalError && !excluded && alternate(origin, chosen?.href || active.path, active) &&
          <p className="cs-note">{l("规范链接指向其他地址，站点地图将排除此页。", "The canonical URL points elsewhere. This page is excluded from the sitemap.")}</p>}
        {!active && <small>{l("添加规则可覆盖单页标题、摘要、规范链接和索引设置。", "Add a rule to customize titles, descriptions, canonical URLs and indexing.")}</small>}
      </div>
    </div>

    <SitemapPanel panel={props} draft={sitemap} lookup={lookup} overrides={overrides} edit={edit} />
  </div>;
}
