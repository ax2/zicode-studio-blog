import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Framework } from "./article";
import { articleSnapshot, draftCopyPath, type BlogEdit, type DraftTarget } from "./articleEdit";

export function DraftCopy({ edit, framework, onSave, onTargetChange, missing = false, disabled = false }: {
  edit: BlogEdit;
  framework: Framework;
  onSave: (target: DraftTarget) => void;
  onTargetChange?: () => void;
  missing?: boolean;
  disabled?: boolean;
}) {
  const [slug, setSlug] = useState("");
  const [topLevel, setTopLevel] = useState(false);
  const [expanded, setExpanded] = useState(false);
  let backup: string | undefined;
  if (expanded) {
    try { backup = articleSnapshot(edit, framework, "save").text; }
    catch { /* Keep the body accessible even while metadata is incomplete. */ }
  }
  const target = { copySlug: slug, topLevel };
  const path = draftCopyPath(edit, framework, target);
  return (
    <fieldset className="blog-draft-copy" aria-label={t("Save a draft copy")} disabled={disabled} onChange={onTargetChange}>
      <button type="button" className="text-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? t("Hide Markdown backup") : t("Show Markdown for manual backup")}
      </button>
      {(expanded || missing) && <textarea readOnly rows={5} aria-label={t(backup ? "Markdown with article properties" : "Markdown body only")}
        value={backup ?? edit.article.body} onFocus={event => event.target.select()} />}
      <p>{missing ? t("Save as a new local draft without the original URLs or aliases.") :
        t("The original keeps its URLs and aliases. The copy uses a new slug and is marked as a draft.")}</p>
      {edit.path.includes("/") && <label>
        <input type="checkbox" checked={topLevel} onChange={event => setTopLevel(event.target.checked)} />
        {t("Save in the top-level article folder")}
      </label>}
      {topLevel && <p role="status">{t("Check relative links and images after saving in a different folder.")}</p>}
      <div>
        <label>
          {t("New draft slug")}
          <input
            value={slug}
            aria-invalid={!!slug && !path}
            onChange={event => setSlug(event.target.value)}
            onKeyDown={event => {
              // Enter in the copy field must never submit the original article form.
              if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
            }}
          />
        </label>
        <button className={missing ? "ui-button ui-button--primary" : "ui-button"} type="button" disabled={!path} onClick={() => onSave(target)}>
          {t("Save a draft copy")}
        </button>
      </div>
      {path ? <code translate="no">{path}</code> : slug && <span>{t("Choose a different filename-safe draft slug.")}</span>}
    </fieldset>
  );
}
