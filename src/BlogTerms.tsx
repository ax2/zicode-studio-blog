import { useMemo } from "react";
import { t } from "@zicode/studio-sdk";
import type { BlogWorkspace, Site } from "./index";
import { formatTerms, parseTerms } from "./articleTerms";

type Kind = "categories" | "tags";

export function useTerms(site: Site | null | undefined, key: Kind) {
  return useMemo(() => {
    const terms = new Map<string, number>();
    for (const entry of Object.values(site?.catalog ?? {})) {
      for (const name of new Set(entry[key] ?? [])) if (name) terms.set(name, (terms.get(name) ?? 0) + 1);
    }
    return [...terms].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  }, [site?.catalog, key]);
}

export function TermField({ model, kind }: { model: BlogWorkspace; kind: Kind }) {
  const all = useTerms(model.site, kind);
  const { edit } = model;
  if (!edit) return null;
  const category = kind === "categories";
  let selected: string[] | undefined;
  try { selected = parseTerms(edit[kind], category ? edit.article.category : edit.article.tags); }
  catch { /* Preserve partial quotes while typing. */ }
  function change(value: string) {
    if (!edit) return;
    model.setEdit({ ...edit, [kind]: value });
    model.setDirty(true);
  }
  const remaining = all.filter(([term]) => !selected?.includes(term));
  return <div className="term-field">
    <label>{category ? t("Categories (comma separated)") : t("Tags (comma separated)")}
      <input value={edit[kind]} title={t("Use double quotes around names containing commas.")}
        onChange={event => change(event.target.value)} />
    </label>
    {selected ? <>
      {!!selected.length && <div className="chosen-terms">{[...new Set(selected)].map(name =>
        <button type="button" key={name} aria-label={t("Remove {term}").replace("{term}", name)}
          onClick={() => change(formatTerms(selected.filter(term => term !== name)))}>{name} ×</button>)}</div>}
      {!!remaining.length && <select aria-label={category ? t("Add existing category") : t("Add existing tag")} value=""
        onChange={event => change(formatTerms([...selected, event.target.value]))}>
        <option value="" disabled>{category ? t("Add existing category") : t("Add existing tag")}</option>
        {remaining.map(([term, count]) => <option key={term} value={term}>{term} · {count}</option>)}
      </select>}
    </> : <small>{t("Check the double quotes in categories and tags.")}</small>}
  </div>;
}
