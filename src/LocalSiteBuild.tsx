import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Framework } from "./article";
import { articleSnapshot, type BlogEdit } from "./articleEdit";
import type { Invoke } from "./index";
import { PermalinkCheck } from "./PermalinkCheck";
import { messageForError } from "./messages";

type Review = {
  id: string;
  engine: string;
  executable: string;
  source: string;
  configName: string;
  files: string[];
  previewArticle?: string;
  missingImages?: string[];
  dependencies?: {
    direct?: boolean;
    root: string;
    files: number;
    lockSha256: string;
    treeSha256: string;
  };
};

type Status = {
  id?: string;
  state: "idle" | "running" | "cancelling" | "completed" | "failed" | "cancelled";
  error: string | null;
  diagnostics: string;
  buildId: string | null;
  previewBuildId?: string | null;
  previewOnly?: boolean;
  missingImages?: string[];
  files: number | null;
};

// Build output uses terminal SGR colours; display the same text without control codes.
const terminalColors = new RegExp(`${String.fromCharCode(27)}\\[[0-9;:]*m`, "g");

const messages = {
  idle: "",
  running: "Building an isolated copy of the site…",
  cancelling: "Stopping the site build…",
  completed: "Build ready for local publication",
  failed: "The site build failed",
  cancelled: "The site build was cancelled",
};

export function LocalSiteBuild({
  site,
  framework,
  dirty,
  disabled,
  invoke,
  run,
  onBuild,
  revision = 0,
  previewDraft,
  missingImagesHint,
  localTheme = false,
  fixedTool = false,
}: {
  site: string;
  framework: Framework;
  dirty: boolean;
  disabled: boolean;
  invoke: Invoke;
  run: (action: () => Promise<void>, buildFramework: Framework) => Promise<void>;
  onBuild: (id: string | null, active: boolean, previewId: string | null) => void;
  revision?: number;
  previewDraft?: BlogEdit;
  missingImagesHint?: string;
  localTheme?: boolean;
  fixedTool?: boolean;
}) {
  const [pending, setPending] = useState<{ review: Review; draft?: BlogEdit; revision: number } | null>(null);
  const review = pending?.review;
  const direct = !!review?.dependencies?.direct;
  const [trusted, setTrusted] = useState(false);
  const [preparing, setPreparing] = useState(false);
  // Every edit creates a new BlogEdit, including when a dirty draft stays dirty.
  const stale = pending !== null &&
    (pending.revision !== revision || (pending.draft !== undefined && pending.draft !== previewDraft));
  // Keep an in-progress build cancellable, but never offer results from a
  // previous local revision while waiting for the new status to arrive.
  const localRevision = localTheme || fixedTool ? revision : 0;
  const [observed, setObserved] = useState<{ value: Status; revision: number } | null>(null);
  const active = observed?.value.state === "running" || observed?.value.state === "cancelling";
  const status = observed && (active || observed.revision === localRevision) ? observed.value : null;
  const missing = review ? review.missingImages : status?.missingImages;
  const updates = useRef(0);
  const [refreshError, setRefreshError] = useState(false);
  const engine = framework === "astro" ? "Astro" : "Hugo";
  const files = review
    ? review.files.includes(review.configName)
      ? review.files
      : [review.configName, ...review.files]
    : [];
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const atStart = updates.current;
      try {
        const next = await invoke<Status>({ action: `${framework}BuildStatus`, site });
        if (!stopped) {
          // A start or cancellation reply supersedes a poll already in flight.
          if (atStart !== updates.current) {
            if (active) timer = setTimeout(refresh, 450);
            return;
          }
          setObserved({ value: next, revision: localRevision });
          onBuild(next.buildId, next.state === "running" || next.state === "cancelling", next.previewBuildId ?? null);
          setRefreshError(false);
          if (next.state === "running" || next.state === "cancelling") {
            timer = setTimeout(refresh, 450);
          }
        }
      } catch {
        if (!stopped) {
          if (atStart === updates.current) setRefreshError(true);
          if (active) timer = setTimeout(refresh, 1000);
        }
      }
    };
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, framework, invoke, onBuild, site, localRevision]);

  function applyStatus(next: Status) {
    updates.current++;
    setRefreshError(false);
    setObserved({ value: next, revision: localRevision });
    onBuild(next.buildId, next.state === "running" || next.state === "cancelling", next.previewBuildId ?? null);
  }
  function finish(confirm: boolean) {
    if (!review || (confirm && (stale || (direct && !trusted)))) return;
    const confirmationId = review.id;
    void run(async () => {
      setPending(null);
      if (confirm) {
        applyStatus(await invoke<Status>({ action: `start${engine}Build`, site, confirmationId,
          ...(direct && { confirmDirect: true }) }));
      } else {
        await invoke({ action: `discard${engine}Build`, site, confirmationId });
      }
    }, framework);
  }

  function prepare(draft?: typeof previewDraft) {
    setTrusted(false);
    void run(async () => {
      setPreparing(true);
      try {
        const snapshot = draft && articleSnapshot(draft, framework, "preview");
        const review = await invoke<Review | null>({
          action: `prepare${engine}Build`,
          site,
          ...(snapshot && { ...snapshot, previewDraft: true }),
        });
        if (review) setPending({ review, draft, revision });
      } finally {
        setPreparing(false);
      }
    }, framework);
  }

  return (
    <section className="blog-local-publish" aria-label={t("Build site locally")}>
      {!dirty && !review && !active && (
        <PermalinkCheck key={JSON.stringify([site, revision])} site={site} framework={framework} invoke={invoke} disabled={disabled} />
      )}
      {preparing && <p role="status">{t("Checking site files and build tools…")}</p>}
      {missingImagesHint && !!missing?.length && !preparing && (
        <div role="alert">
          <strong>{missingImagesHint}</strong>
          <ul>{missing.map(path => <li key={path}><code translate="no">{path}</code></li>)}</ul>
        </div>
      )}
      {!review && !active && !preparing && (
        <>
          <button
            type="button"
            className="ui-button"
            disabled={disabled || dirty}
            onClick={() => prepare()}
          >
            {localTheme || fixedTool ? t("Review and build site") : framework === "astro"
              ? t("Choose Astro toolchain and review build")
              : t("Choose Hugo and review build")}
          </button>
          {previewDraft && (
            <button type="button" className="ui-button" disabled={disabled} onClick={() => prepare(previewDraft)}>
              {t("Review current article for site preview")}
            </button>
          )}
          {!localTheme && !fixedTool && framework === "astro" && (
            <>
              <p>
                {t(
                  "Choose a local Astro toolchain folder containing bun.exe, bun.lock and node_modules.",
                )}
              </p>
              <p>{t("Build Astro externally and publish its existing static files here.")}</p>
            </>
          )}
        </>
      )}
      {review && (
        <>
          <dl>
            <dt>{t("Builder")}</dt>
            <dd>
              <code translate="no">
                {review.engine} · {review.executable}
              </code>
            </dd>
            <dt>{t("Source site")}</dt>
            <dd>
              <code translate="no">
                {review.source} · {review.configName}
              </code>
            </dd>
          </dl>
          <p>
            {t(
              "The build reads a copy of the listed site files and saves the result to Studio’s temporary local storage.",
            )}
          </p>
          {review.previewArticle && !stale && (
            <p>
              {t("This preview build includes the current article draft. Its files cannot be published from Studio.")}
              {" "}<code translate="no">{review.previewArticle}</code>
            </p>
          )}
          <p>
            {direct ? t("Direct Astro builds run site code as your Windows user. It can access files and the network.") :
            localTheme ? t("The local theme uses Markdown and local images. Site scripts are not executed.") : framework === "astro"
              ? t("Astro runs offline with read-only dependencies.")
              : t("Hugo HTTP requests and external commands are disabled.")}
          </p>
          {review.dependencies && (
            <details>
              <summary>
                {t("Reviewed dependency files")} · {review.dependencies.files}
              </summary>
              <dl>
                <dt>{t("Dependency folder")}</dt>
                <dd>
                  <code translate="no">{review.dependencies.root}</code>
                </dd>
                <dt>{t("Lockfile SHA-256")}</dt>
                <dd>
                  <code translate="no">{review.dependencies.lockSha256}</code>
                </dd>
                <dt>{t("Local dependency tree SHA-256")}</dt>
                <dd>
                  <code translate="no">{review.dependencies.treeSha256}</code>
                </dd>
              </dl>
              <p>
                {t(
                  "The lockfile and pinned tools are verified. The tree SHA-256 identifies the selected local dependency copy.",
                )}
              </p>
            </details>
          )}
          <details>
            <summary>
              {t("Files to build")} · {files.length}
            </summary>
            <ul>
              {files.map((file) => (
                <li key={file} translate="no">
                  {file}
                </li>
              ))}
            </ul>
          </details>
          {stale && <p role="alert">{t("The article or site changed. Cancel this review and review the build again.")}</p>}
          {direct && <label className="inline approve">
            <input type="checkbox" checked={trusted} disabled={disabled || stale}
              onChange={event => setTrusted(event.target.checked)} />
            {t("I trust this site and approve running Astro directly for this build.")}
          </label>}
          <div className="blog-publish-actions">
            <button
              type="button"
              className="ui-button"
              disabled={disabled}
              onClick={() => finish(false)}
            >
              {t("Cancel build review")}
            </button>
            <button
              type="button"
              className="ui-button ui-button--primary"
              disabled={disabled || stale || (direct && !trusted) || (dirty && !review.previewArticle)}
              onClick={() => finish(true)}
            >
              {review.previewArticle || missing?.length ? t("Confirm preview build") : t("Confirm local build")}
            </button>
          </div>
        </>
      )}
      {!preparing && !review && status && status.state !== "idle" && (
        <p role="status">
          {t(status.error
            ? messageForError(status.error, framework)
            : status.state === "running" && (localTheme || fixedTool)
              ? "Building a local copy of the site…"
              : status.state === "completed" && status.previewOnly
              ? "Site preview build is ready"
              : messages[status.state])}
        </p>
      )}
      {refreshError && <p role="status">{t("Could not refresh the site build status.")}</p>}
      {active && status?.id && (
        <button
          type="button"
          className="ui-button"
          disabled={disabled || status.state === "cancelling"}
          onClick={() =>
            void run(async () => {
              applyStatus(
                await invoke<Status>({
                  action: `cancel${engine}Build`,
                  site,
                  confirmationId: status.id,
                }),
              );
            }, framework)
          }
        >
          {t("Cancel local build")}
        </button>
      )}
      {status?.diagnostics && (
        <details>
          <summary>{t("Build output log")}</summary>
          <pre className="blog-build-log">{status.diagnostics.replace(terminalColors, "")}</pre>
        </details>
      )}
    </section>
  );
}
