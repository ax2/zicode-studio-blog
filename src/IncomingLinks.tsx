import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import { applyIncoming, type Review, reviewIncoming, validRoute } from "./incoming-references";
import type { Invoke, Site } from "./index";

type Props = {
  site: Site;
  path: string;
  original: string;
  invoke: Invoke;
  run(work: () => Promise<void>): Promise<void>;
  refresh(site: Site): Promise<void>;
};

export function IncomingLinks({ site, path, original, invoke, run, refresh }: Props) {
  const [proposed, setProposed] = useState("");
  const [review, setReview] = useState<Review>();
  const [selected, setSelected] = useState(new Set<number>());
  const [confirming, setConfirming] = useState(false);
  const [stale, setStale] = useState(false);
  const [updated, setUpdated] = useState<string[]>([]);
  function reset() {
    setReview(undefined);
    setSelected(new Set());
    setConfirming(false);
    setStale(false);
    setUpdated([]);
  }
  function preview() {
    reset();
    void run(async () => {
      try {
        setReview(await reviewIncoming(site, path, original, proposed, invoke));
      } catch {
        setStale(true);
      }
    });
  }
  function apply() {
    if (!review || !confirming || !selected.size) return;
    void run(async () => {
      const result = await applyIncoming(site, original, review, selected, invoke);
      reset();
      setUpdated(result.updated);
      setStale(result.stale);
      if (result.updated.length) await refresh(await invoke<Site>({ action: "list" }));
    });
  }
  const blocked = review && (review.collision || review.unreadable.length > 0);
  return (
    <details className="blog-incoming" onToggle={event => { if (!event.currentTarget.open) reset(); }}>
      <summary>{t("Review incoming links before changing the address")}</summary>
      <p>{t("Only selected links in other saved articles will change. This article will not move.")}</p>
      <div className="blog-incoming-actions">
        <label>
          {t("New site path")}
          <input value={proposed} placeholder="/blog/new-address" spellCheck={false} disabled={confirming}
            onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
            onChange={event => { reset(); setProposed(event.target.value); }} />
        </label>
        <button type="button" className="ui-button" disabled={!validRoute(proposed) || confirming} onClick={preview}>
          {t("Preview link changes")}
        </button>
      </div>
      {proposed && !validRoute(proposed) && <small>{t("Use a site path starting with / without queries or fragments.")}</small>}
      {updated.length > 0 && <p role="status">{t("Local articles updated")} · {updated.join(", ")}</p>}
      {stale && <p role="alert">{t("Files changed or could not be checked. Review the remaining links again.")}</p>}
      {review && (
        <>
          {review.collision && <p role="alert">{t("Another article already uses this path.")}</p>}
          {review.unreadable.length > 0 && <p role="alert">{t("Could not check")} · {review.unreadable.join(", ")}</p>}
          {!review.changes.length && <p role="status">{t("No matching incoming links found.")}</p>}
          {review.changes.length > 0 && (
            <>
              {!confirming && <p role="status">{t("Incoming references")} · {review.changes.length}</p>}
              <ul>
                {review.changes.map((item, i) => (!confirming || selected.has(i)) && (
                  <li key={`${item.file}:${item.offset}`}>
                    <label>
                      <input type="checkbox" checked={selected.has(i)} disabled={blocked || confirming || item.start < 0}
                        onChange={event => {
                          const next = new Set(selected);
                          if (event.target.checked) next.add(i);
                          else next.delete(i);
                          setSelected(next);
                        }} />
                      <span>
                        <strong translate="no">{item.file}</strong> · {t("Body line")} {item.line}
                        <del translate="no">{item.before}</del>
                        {item.start < 0 ? <small>{t("Ambiguous or indirect link. Check manually.")}</small> :
                          <ins translate="no">{item.after}</ins>}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {confirming ? (
                <div className="blog-incoming-actions">
                  <strong>{t("Selected links")} · {selected.size}</strong>
                  <button type="button" className="ui-button" onClick={() => setConfirming(false)}>{t("Cancel")}</button>
                  <button type="button" className="ui-button ui-button--primary" onClick={apply}>
                    {t("Confirm local link updates")}
                  </button>
                </div>
              ) : (
                <button type="button" className="ui-button" disabled={!selected.size || blocked} onClick={() => setConfirming(true)}>
                  {t("Review selected links")} · {selected.size}
                </button>
              )}
            </>
          )}
        </>
      )}
    </details>
  );
}
