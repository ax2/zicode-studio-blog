import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./index";
import { messageForError } from "./messages";
import { PublicationRecheck } from "./PublicationRecheck";

type Review = {
  confirmationId: string;
  source: string;
  destination: string;
  files: string[];
  totalBytes: number;
};
type Receipt = { destination: string; files: number; verified: boolean; historySaved: boolean };
type PublishRequest =
  | { action: "prepareLocalPublish"; buildId?: string }
  | { action: "prepareHistoricalPublish"; publicationId: number };
type Publication = {
  id: number;
  source: string;
  destination: string;
  digest: string;
  files: number;
  startedAt: string;
  completedAt: string | null;
  outcome: "pending" | "verified" | "unverified" | "failed";
  error: string | null;
};

const outcomes: Record<Publication["outcome"], string> = {
  pending: "Publication result not recorded. Check the destination.",
  verified: "Published and verified locally",
  unverified: "Published, but destination verification failed",
  failed: "Publication failed. No files were installed at the destination.",
};

export function LocalSitePublish({
  site,
  buildId,
  revision,
  disabled,
  dirty,
  invoke,
  run,
}: {
  site: string;
  buildId: string | null;
  revision: number;
  disabled: boolean;
  dirty: boolean;
  invoke: Invoke;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const [pending, setPending] = useState<{ review: Review; request: PublishRequest; revision: number } | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [history, setHistory] = useState<{ version: number; entries: Publication[] | null } | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const recent = history?.version === historyVersion ? history.entries : undefined;
  const review = pending?.review;
  const historical = pending?.request.action === "prepareHistoricalPublish";
  const reviewedBuild = pending?.request.action === "prepareLocalPublish" ? pending.request.buildId : undefined;
  const siteChanged = pending !== null && !historical && pending.revision !== revision;
  const stale = siteChanged || (reviewedBuild !== undefined && reviewedBuild !== buildId);
  const reviewPanel = useRef<HTMLElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (pending) reviewPanel.current?.focus();
  }, [pending]);

  useEffect(() => {
    let cancelled = false;
    void invoke<Publication[]>({ action: "listLocalPublications", site }).then(
      (entries) => {
        if (cancelled) return;
        setHistory({ version: historyVersion, entries });
      },
      () => {
        if (cancelled) return;
        setHistory({ version: historyVersion, entries: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [invoke, site, historyVersion]);

  function prepare(request: PublishRequest, button: HTMLButtonElement) {
    void run(async () => {
      setReceipt(null);
      const next = await invoke<Review | null>({ ...request, site });
      if (next) {
        origin.current = button;
        setPending({ review: next, request, revision });
      }
    });
  }
  function finish(confirm: boolean) {
    if (!review || (confirm && stale)) return;
    const confirmationId = review.confirmationId;
    void run(async () => {
      setPending(null);
      if (confirm) {
        try {
          setReceipt(await invoke<Receipt>({ action: "confirmLocalPublish", site, confirmationId }));
        } finally {
          setHistoryVersion((version) => version + 1);
        }
      } else {
        await invoke({ action: "cancelLocalPublish", site, confirmationId });
        origin.current?.focus();
      }
    });
  }

  return (
    <div className="blog-local-publish">
      {!review && (
        <div className="blog-publish-actions">
          {buildId && (
            <button
              type="button"
              className="ui-button"
              disabled={disabled || dirty}
              onClick={(event) =>
                prepare({ action: "prepareLocalPublish", buildId }, event.currentTarget)
              }
            >
              {t("Publish this build to a folder")}
            </button>
          )}
          <button
            type="button"
            className="ui-button"
            disabled={disabled || dirty}
            onClick={(event) => prepare({ action: "prepareLocalPublish" }, event.currentTarget)}
          >
            {t("Publish built site to a folder")}
          </button>
        </div>
      )}
      {review && (
        <section ref={reviewPanel} tabIndex={-1} aria-label={t("Review local site publication")}>
          <dl>
            <dt>{t(historical ? "Historical publication artifact" : "Build output")}</dt>
            <dd>
              <code translate="no">{review.source}</code>
            </dd>
            <dt>{t("New destination folder")}</dt>
            <dd>
              <code translate="no">{review.destination}</code>
            </dd>
          </dl>
          {!historical && <p>{t("The existing build may be older than the saved articles.")}</p>}
          <details>
            <summary>
              {t("Files to publish")} · {review.files.length} ·{" "}
              {Math.ceil(review.totalBytes / 1024)} KiB
            </summary>
            <ul>
              {review.files.map((file) => (
                <li key={file} translate="no">
                  {file}
                </li>
              ))}
            </ul>
          </details>
          {stale && (
            <p role="alert">
              {siteChanged
                ? t("The article or site changed. Cancel this review and review the build again.")
                : t("The selected build changed. Cancel this review and review the new build.")}
            </p>
          )}
          <div className="blog-publish-actions">
            <button
              type="button"
              className="ui-button"
              disabled={disabled}
              onClick={() => finish(false)}
            >
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="ui-button ui-button--primary"
              disabled={disabled || stale || (dirty && !historical)}
              onClick={() => finish(true)}
            >
              {t(historical ? "Confirm republishing" : "Confirm local publication")}
            </button>
          </div>
        </section>
      )}
      {receipt && (
        <p role="status">
          {t(
            receipt.verified
              ? "Published and verified locally"
              : "Published, but destination verification failed",
          )}
          {" · "}
          {receipt.files} · <code translate="no">{receipt.destination}</code>
          {receipt.historySaved === false && (
            <span> · {t("Could not save the final publication result.")}</span>
          )}
        </p>
      )}
      <details className="blog-publication-history">
        <summary>{t("Recent local publications")}</summary>
        {recent === undefined ? (
          <p>{t("Loading…")}</p>
        ) : recent === null ? (
          <p>{t("Could not read local publication history.")}</p>
        ) : recent.length === 0 ? (
          <p>{t("No local publications recorded.")}</p>
        ) : (
          <ol>
            {recent.map((entry) => {
              const timestamp = entry.completedAt ?? entry.startedAt;
              return (
                <li key={entry.id}>
                  <details>
                    <summary>
                      <time dateTime={timestamp}>{new Date(timestamp).toLocaleString()}</time>
                      {" · "}
                      {t(outcomes[entry.outcome])}
                    </summary>
                    <dl>
                      <dt>{t("Build output")}</dt>
                      <dd><code translate="no">{entry.source}</code></dd>
                      <dt>{t("Destination folder")}</dt>
                      <dd><code translate="no">{entry.destination}</code></dd>
                      <dt>{t("Build SHA-256")}</dt>
                      <dd><code translate="no">{entry.digest}</code></dd>
                      <dt>{t("Files reviewed")}</dt>
                      <dd>{entry.files}</dd>
                    </dl>
                    {entry.error && <p>{t(messageForError(entry.error))}</p>}
                    {(entry.outcome === "verified" || entry.outcome === "unverified") && (
                      <>
                        <PublicationRecheck
                          publicationId={entry.id}
                          site={site}
                          disabled={disabled}
                          invoke={invoke}
                          run={run}
                        />
                        <div className="blog-publish-actions">
                          <button
                            type="button"
                            className="ui-button"
                            aria-disabled={disabled || !!review || undefined}
                            onClick={(event) => {
                              if (disabled || review) return;
                              prepare(
                                { action: "prepareHistoricalPublish", publicationId: entry.id },
                                event.currentTarget,
                              );
                            }}
                          >
                            {t("Republish to a new folder")}
                          </button>
                        </div>
                      </>
                    )}
                  </details>
                </li>
              );
            })}
          </ol>
        )}
      </details>
    </div>
  );
}
