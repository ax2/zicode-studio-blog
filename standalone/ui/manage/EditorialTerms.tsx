import { useMemo, useState } from "react";
import { Icon } from "../Icon";
import { l } from "../api";
import { Confirm, Directory, moveItem, Reorder, Search, useDirectory, Visibility } from "./EditorialControls";
import { EditorialPosts } from "./EditorialPosts";
import { emptyTerm, indexTerms, type TermKind } from "./term-index";
import type { PanelProps, Placement, Term } from "./types";
const limitKey = (kind: TermKind) => kind === "tags" ? "popularTagLimit" : "popularCategoryLimit";
const popularLimit = (placement: Placement, kind: TermKind) => placement[limitKey(kind)] ?? (kind === "tags" ? 14 : 8);

export function TermLimit({ kind, placement, update }: {
  kind: TermKind; placement: Placement; update: PanelProps["update"];
}) {
  const name = kind === "tags" ? l("热门标签数", "Popular tag count") : l("热门分类数", "Popular category count");
  return <label>{name}
    <select value={popularLimit(placement, kind)} aria-label={name}
      onChange={e => update({ placements: { ...placement, [limitKey(kind)]: Number(e.target.value) } })}>
      <option value={0}>{l("0 · 隐藏", "0 · Hide")}</option>
      {Array.from({ length: 30 }, (_, i) => <option key={i + 1}>{i + 1}</option>)}
    </select>
  </label>;
}

function invalidPath(name: string) {
  return name.trim() !== name || name.length > 120 || new TextEncoder().encode(name).length > 240 ||
    /[\p{Cc}\p{Cf}<>:"/\\|?*#%]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name);
}

function unique(items: string[]) {
  return [...new Set(items)];
}

function Merge({ choices, target, merge }: {
  choices: Term[]; target: Term; merge: (source: Term) => void;
}) {
  const [query, search] = useState("");
  const [candidate, choose] = useState("");
  const results = choices.filter(t => t.name.toLowerCase().includes(query.trim().toLowerCase()));
  const source = results.find(t => t.name === candidate);
  if (!choices.length) return null;
  return <details className="ed-merge">
    <summary>{l("合并其他名称", "Merge another name")}</summary>
    <Search label={l("搜索合并来源", "Find a name to merge")} value={query}
      onChange={s => { search(s); choose(""); }} />
    <select aria-label={l("合并来源", "Merge source")} value={candidate} onChange={e => choose(e.target.value)}>
      <option value="">{results.length ? l("选择要合并的名称", "Choose a name") : l("没有匹配项", "No matches")}</option>
      {results.map((t, i) => <option value={t.name} key={i}>{t.name}</option>)}
    </select>
    {source && <Confirm key={source.name + target.name} action={l("合并", "Merge")}
      note={l("将「", "Merge “") + source.name + l("」并入「", "” into “") + target.name +
        l("」，保留全部来源和关联文章，展示设置以当前项为准。", "”. Keep all sources and articles, using the current display settings.")}
      onConfirm={() => { merge(source); choose(""); search(""); }} />}
  </details>;
}

export function EditorialTerms({ value, posts, update, kind, tagAliases }: PanelProps & { kind: TermKind }) {
  const configured = value[kind];
  const name = kind === "tags" ? l("标签", "Tag") : l("分类", "Category");
  const state = useDirectory();
  const catalog = useMemo(() => indexTerms(kind, posts, configured, tagAliases), [kind, posts, configured, tagAliases]);
  const { originals, canonical } = catalog;
  const terms = useMemo(() => {
    const automatic = catalog.automatic.map(source => emptyTerm(source, [source]))
      .sort((a, b) => originals.get(b.name)!.posts.size - originals.get(a.name)!.posts.size || a.name.localeCompare(b.name));
    return [...configured, ...automatic];
  }, [catalog, originals, configured]);
  const index = Math.min(state.index, terms.length - 1);
  const term = terms[index];
  const managed = index >= 0 && index < configured.length;
  const linked = useMemo(() => terms.map(catalog.members), [catalog, terms]);
  const sources = term ? catalog.sources(term) : [];
  const variants = catalog.spellings(sources);
  const alias = term && catalog.alias(term.name);
  const entries = terms.map((t, i) => ({
    name: t.name, search: [t.name, ...t.sources, ...catalog.spellings(catalog.sources(t)), t.description].join(" "),
    count: new Set([...linked[i], ...t.posts]).size, featured: t.featured, hidden: t.hidden,
  }));
  const save = (items: Term[]) => update({ [kind]: items });
  function create() {
    let n = 1;
    const next = () => l("新", "New ") + name + " " + n;
    while (terms.some(t => t.name === next()) || originals.has(next())) n++;
    save([emptyTerm(next()), ...configured]);
    state.focus(0, "create");
  }
  function replace(next: Term, remove?: Term) {
    const list = managed ? configured.map((t, i) => i === index ? next : t) : [...configured, next];
    const result = remove ? list.filter(t => t !== remove) : list;
    save(result);
    if (remove || !managed) state.focus(result.indexOf(next));
  }
  function change(patch: Partial<Term>) { replace({ ...term, ...patch }); }
  const title = term?.name.trim();
  const duplicate = term && terms.some(t => t !== term &&
    (canonical(t.name) === canonical(title) || catalog.sources(t).includes(canonical(title))));
  const badPath = !!term && invalidPath(term.name);
  const invalid = !title || title === "私密" || duplicate || badPath;
  return <div className="ed-layout">
    <div className="ed-term-list">
      <Directory name={name} entries={entries} state={{ ...state, index }} create={create} />
      <div className="ed-limits">
        <TermLimit kind={kind} placement={value.placements} update={update} />
        {popularLimit(value.placements, kind) === 0 && <small>
          {l("热门区已隐藏，保留已选条目及其顺序。", "The popular section is hidden. Selections and ordering are preserved.")}
        </small>}
      </div>
    </div>
    {!term ? <div className="ed-welcome">
      <h3>{l("还没有", "No ") + name}</h3>
      <p>{l("可直接新建，也可在文章中填写后自动汇总。", "Create one here or assign one in an article.")}</p>
    </div> : <div className="ed-detail">
      <div className="ed-line">
        <h3>{name + l("设置", " settings")} <span className="ed-count">{entries[index].count} {l("篇", "articles")}</span></h3>
        {managed ? <Reorder name={term.name} index={index} count={configured.length} move={to => {
          save(moveItem(configured, index, to));
          state.focus(to);
        }} /> : <button type="button" className="btn" onClick={() => change({})}>
          <Icon name="sort" size={15} />{l("加入手动排序", "Add to manual order")}
        </button>}
      </div>
      <label className="ed-field">{l("显示名称", "Display name")}
        <input ref={state.titleRef} value={term.name} aria-label={l("显示名称", "Display name")}
          maxLength={120} aria-invalid={invalid} onChange={e => change({ name: e.target.value })} />
        {invalid && <small className="ed-alert">{duplicate ? l("名称已被占用，请改名或合并", "Name taken. Rename or merge instead.")
          : badPath ? l("显示名称不能用作页面路径。保存前请改名，例如将 CI/CD 改为 CI-CD。原名可保留为文章来源。",
            "Rename this display name before saving. For example, use CI-CD for CI/CD. The original name can remain as a source.")
          : l("请填写名称，不能使用「私密」", "Provide a name other than the reserved private marker.")}</small>}
      </label>
      <label className="ed-field">{l("简介", "Description")}
        <textarea value={term.description} rows={2} maxLength={600} onChange={e => change({ description: e.target.value })} />
      </label>
      <div className="ed-term-switches">
        <Visibility item={term} label={l("热门", "Popular ") + name}
          change={patch => change(patch.featured && term.excludePopular ? { ...patch, excludePopular: false } : patch)} />
        <label><input type="checkbox" checked={!!term.excludePopular} onChange={e => change({
          excludePopular: e.target.checked, featured: e.target.checked ? false : term.featured,
        })} />{l("仅排除热门", "Exclude from popular only")}</label>
      </div>
      {term.excludePopular && !term.hidden && <small>{l("仍在全部列表和文章页显示，不参与热门排行。",
        "Still visible in the full list and on articles. Excluded from popular rankings.")}</small>}
      <div className="ed-source">
        <div className="ed-line"><strong>{l("原文名称", "Original names")}</strong>
          <small>{l("显示设置不改写原文。", "Display settings leave articles unchanged.")}</small>
        </div>
        {sources.length ? <div className="ed-chips">
          {sources.map(source => <span key={source}>{source}
            {sources.length > 1 && source !== canonical(title) &&
              <button type="button" className="icon-btn" aria-label={l("拆出", "Separate") + " · " + source}
                title={l("恢复为单独条目", "Restore as a separate item")}
                onClick={() => change({ sources: term.sources.filter(s => canonical(s) !== source) })}><Icon name="close" size={14} /></button>}
          </span>)}
        </div> : <small>{l("自定义条目，可在下方手动关联文章。", "Custom entry. Link articles below.")}</small>}
        {variants.some(spelling => !sources.includes(spelling)) && <small>
          {l("原文写法", "Source spellings")} · {variants.join(" / ")}
        </small>}
        {alias && <small>{l("固定标签路径", "Stable tag path")} · <code>/blog/tag/{encodeURIComponent(alias.slug)}/</code></small>}
        <Merge key={index} choices={terms.filter(t => t !== term && !!t.name.trim() && t.name.trim() !== "私密")}
          target={term} merge={source => replace({
            ...term, sources: unique([...sources, ...catalog.sources(source)]), posts: unique([...term.posts, ...source.posts]),
          }, source)} />
      </div>
      <EditorialPosts key={state.session} posts={posts} selected={term.posts} inherited={linked[index]}
        empty={l("原文归属自动保留，可在此补充其他文章。", "Articles from original names are kept. Add more here.")}
        onChange={slugs => change({ posts: slugs })} />
      {managed && <Confirm key={"reset:" + state.session + term.name} action={sources.length ? l("恢复原文设置", "Restore originals") : l("删除", "Delete ") + name}
        note={l("移除「", "Remove “") + term.name +
          l("」的展示设置和手动关联？原文不变。", "” settings and manual links? Original articles are kept.")}
        onConfirm={() => {
          save(configured.filter((_, i) => i !== index));
          state.focus(0, "remove");
        }} />}
    </div>}
  </div>;
}
