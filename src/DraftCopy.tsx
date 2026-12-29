import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Framework } from "./article";
import { articleSnapshot, draftCopyPath, type BlogEdit } from "./articleEdit";

export function DraftCopy({ edit, framework, onSave }: {
  edit: BlogEdit;
  framework: Framework;
  onSave: (slug: string) => void;
}) {
  const [slug, setSlug] = useState("");
  const [expanded, setExpanded] = useState(false);
  let backup: string | undefined;
  if (expanded) {
    try { backup = articleSnapshot(edit, framework, "save").text; }
    catch { /* Keep the body accessible even while metadata is incomplete. */ }
  }
  const path = draftCopyPath(edit, framework, slug);
  return (
    <fieldset className="blog-draft-copy" aria-label={t("Save a draft copy")}>
      <button type="button" className="text-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {t("Show Markdown for manual backup")}
      </button>
      {expanded && <textarea readOnly rows={5} aria-label={t(backup ? "Markdown with article properties" : "Markdown body only")}
        value={backup ?? edit.article.body} onFocus={event => event.target.select()} />}
      <p>{t("The original keeps its URLs and aliases. The copy uses a new slug and is marked as a draft.")}</p>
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
        <button className="ui-button" type="button" disabled={!path} onClick={() => onSave(slug)}>
          {t("Save a draft copy")}
        </button>
      </div>
      {path ? <code translate="no">{path}</code> : slug && <span>{t("Choose a different filename-safe draft slug.")}</span>}
    </fieldset>
  );
}
