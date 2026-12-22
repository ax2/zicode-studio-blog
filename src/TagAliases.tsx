import { useMemo, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke, Site } from "./index";
import { applyTags, reviewTags, type TagChange, validTag } from "./tag-alias";

type Props = {
  site: Site;
  busy: boolean;
  invoke: Invoke;
  run(work: () => Promise<void>): Promise<void>;
  refresh(updated: TagChange[]): Promise<void>;
};

export function TagAliases(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details className="blog-incoming blog-tag-alias" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{t("Merge tag aliases")}</summary>
      {open && <AliasReview {...props} />}
    </details>
  );
}

function AliasReview({ site, busy, invoke, run, refresh }: Props) {
  const tags = useMemo(() => [...new Set(site.paths.flatMap(path => site.catalog?.[path]?.tags ?? []))]
    .filter(Boolean).sort((a, b) => a.localeCompare(b)), [site]);
  const [alias, setAlias] = useState("");
  const [target, setTarget] = useState("");
  const [review, setReview] = useState<Awaited<ReturnType<typeof reviewTags>>>();
  const [selected, setSelected] = useState(new Set<string>());
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<{ updated: string[]; failed: boolean }>();
  const next = target.trim();
  function reset() {
    setReview(undefined);
    setSelected(new Set());
    setConfirming(false);
    setResult(undefined);
  }
  function preview() {
    reset();
    void run(async () => setReview(await reviewTags(site, alias, next, invoke)));
  }
  function apply() {
    const root = site.root;
    if (!root || !confirming || !review || !selected.size) return;
    void run(async () => {
      const changes = review.changes.filter(item => selected.has(item.path));
      const saved = await applyTags(root, changes, invoke);
      reset();
      setResult({ updated: saved.updated.map(item => item.path), failed: saved.failed });
      setAlias("");
      if (saved.updated.length) await refresh(saved.updated);
    });
  }
  return (
    <>
      <p>{t("Match this tag exactly across saved articles. Duplicate target tags will be merged.")}</p>
      <div className="blog-incoming-actions">
        <label>
          {t("Current tag")}
          <select value={alias} disabled={busy || confirming} onChange={event => { reset(); setAlias(event.target.value); }}>
            <option value="">{t("Choose a tag")}</option>
            {tags.map(tag => <option key={tag} value={tag} translate="no">{tag}</option>)}
          </select>
        </label>
        <label>
          {t("Replace with tag")}
          <input value={target} disabled={busy || confirming} onChange={event => { reset(); setTarget(event.target.value); }} />
        </label>
        <button type="button" className="ui-button" disabled={busy || confirming || !tags.includes(alias) || !validTag(alias, next)} onClick={preview}>
          {t("Preview tag changes")}
        </button>
      </div>
      {alias && target && !validTag(alias, next) && <small>{t("Enter one different tag without commas.")}</small>}
      {result && result.updated.length > 0 && <p role="status">{t("Local articles updated")} · {result.updated.join(", ")}</p>}
      {result?.failed && <p role="alert">{t("Article changed or could not be saved. Preview remaining tags again.")}</p>}
      {!!review?.skipped.length && <p role="alert">{t("Skipped articles. Check their tags manually.")} · {review.skipped.join(", ")}</p>}
      {!!review?.changes.length && <>
        <ul>
          {review.changes.map(item => (!confirming || selected.has(item.path)) && (
            <li key={item.path}>
              <label>
                <input type="checkbox" disabled={busy || confirming} checked={selected.has(item.path)}
                  onChange={event => {
                    const selection = new Set(selected);
                    if (event.target.checked) selection.add(item.path);
                    else selection.delete(item.path);
                    setSelected(selection);
                  }} />
                <span translate="no">
                  <strong>{item.path}</strong>
                  <del>{item.before.join(", ")}</del>
                  <ins>{item.after.join(", ")}</ins>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="blog-incoming-actions">
          {confirming ? <>
            <button type="button" className="ui-button" disabled={busy} onClick={() => setConfirming(false)}>{t("Cancel")}</button>
            <button type="button" className="ui-button ui-button--primary" disabled={busy} onClick={apply}>
              {t("Confirm local tag changes")} · {selected.size}
            </button>
          </> :
            <button type="button" className="ui-button" disabled={busy || !selected.size} onClick={() => setConfirming(true)}>
              {t("Review selected articles")} · {selected.size}
            </button>}
        </div>
      </>}
    </>
  );
}
