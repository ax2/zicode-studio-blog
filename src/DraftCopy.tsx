import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Framework } from "./article";
import { draftCopyPath, type BlogEdit } from "./articleEdit";

export function DraftCopy({ edit, framework, onSave }: {
  edit: BlogEdit;
  framework: Framework;
  onSave: (slug: string) => void;
}) {
  const [slug, setSlug] = useState("");
  const path = draftCopyPath(edit, framework, slug);
  return (
    <div className="blog-draft-copy" role="group" aria-label={t("Save a draft copy")}>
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
    </div>
  );
}
