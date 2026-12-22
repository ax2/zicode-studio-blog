import { useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./index";

const fileStates = {
  missing: "Missing file",
  changed: "Changed file",
  added: "Added file",
  unreadable: "Unreadable path",
} as const;

const unavailable = {
  baselineUnavailable: "This record has no file-by-file baseline or verified folder identity.",
  targetUnavailable: "The original publication folder is unavailable, moved, or replaced.",
  outsideAuthorizedFolder: "Choose the original publication folder within its authorized parent.",
} as const;

type Report =
  | { status: keyof typeof unavailable }
  | {
      status: "compared";
      destination: string;
      complete: boolean;
      changes: Record<string, keyof typeof fileStates>;
    };

export function PublicationRecheck({
  publicationId,
  site,
  disabled,
  invoke,
  run,
}: {
  publicationId: number;
  site: string;
  disabled: boolean;
  invoke: Invoke;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const [report, setReport] = useState<Report | null>(null);
  const primary = useRef<HTMLButtonElement>(null);

  function check(action: "reviewLocalPublication" | "locateLocalPublication") {
    if (disabled) return;
    void run(async () => {
      if (action === "reviewLocalPublication") setReport(null);
      const result = await invoke<Report | null>({ action, site, publicationId });
      if (result) {
        if (action === "locateLocalPublication" && result.status === "compared") {
          primary.current?.focus();
        }
        setReport(result);
      }
    });
  }

  const canLocate =
    report?.status === "targetUnavailable" || report?.status === "outsideAuthorizedFolder";
  const changes = report?.status === "compared" ? Object.entries(report.changes) : [];

  return (
    <>
      <div className="blog-publish-actions">
        <button
          ref={primary}
          type="button"
          className="ui-button"
          aria-disabled={disabled || undefined}
          onClick={() => check("reviewLocalPublication")}
        >
          {t("Check published files (read-only)")}
        </button>
        {canLocate && (
          <button
            type="button"
            className="ui-button"
            aria-disabled={disabled || undefined}
            onClick={() => check("locateLocalPublication")}
          >
            {t("Locate within authorized folder")}
          </button>
        )}
      </div>
      <div className="blog-publication-review-status" role="status">
        {report?.status === "compared" && (
          <p>
            {t(
              !report.complete
                ? "The file check is incomplete."
                : changes.length
                  ? "Published files differ from this record."
                  : "Published files match this record.",
            )}
            <code translate="no">{report.destination}</code>
          </p>
        )}
        {report && report.status !== "compared" && <p>{t(unavailable[report.status])}</p>}
      </div>
      {changes.length > 0 && (
        <ul aria-label={t("Published file changes")}>
          {changes.map(([path, state]) => (
            <li key={path}>
              {t(fileStates[state])} · <code translate="no">{path}</code>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
