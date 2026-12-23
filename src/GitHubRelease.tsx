import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./index";
import { messageForError } from "./messages";
type Receipt = { repository: string; branch: string; commit: string; workflows: string[] };
type Props = {
  site: string;
  invoke: Invoke;
  disabled: boolean;
  needsSync?: boolean;
  hasLocalChanges?: boolean;
};

export function GitHubRelease(props: Props) {
  return (
    <details className="blog-sync">
      <summary>{t("Publish with GitHub Actions")}</summary>
      {props.needsSync ? (
        <p>{t("Refresh Git status or finish the pending push before checking the release.")}</p>
      ) : (
        <ReleaseReview key={JSON.stringify([props.site, props.disabled])} {...props} />
      )}
    </details>
  );
}

function ReleaseReview({ site, invoke, disabled, hasLocalChanges }: Props) {
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function verify() {
    setBusy(true);
    setError("");
    setReceipt(null);
    try {
      setReceipt(await invoke<Receipt>({ action: "releaseReview", site }));
    } catch (e) {
      setError(t(messageForError(e)));
    } finally {
      setBusy(false);
    }
  }
  const base = receipt ? "https://github.com/" + receipt.repository : "";
  return (
    <>
      <p>{t("Checking the commit does not start or confirm a deployment.")}</p>
      <button
        type="button"
        className="ui-button"
        disabled={disabled || busy}
        onClick={() => void verify()}
      >
        {t("Verify pushed commit")}
      </button>
      {error && <p role="alert">{error}</p>}
      {receipt && (
        <section className="blog-release-review">
          <p>
            {receipt.repository} · {receipt.branch} ·{" "}
            <a target="_blank" rel="noreferrer" href={base + "/commit/" + receipt.commit}>
              {receipt.commit.slice(0, 12)}
            </a>
          </p>
          {hasLocalChanges && (
            <p role="status">{t("Local changes are not included in this commit. Review and push them before deploying updates.")}</p>
          )}
          <a href={base + "/commit/" + receipt.commit + "/checks"} target="_blank" rel="noreferrer">
            {t("View GitHub runs for this commit")}
          </a>
          {receipt.workflows.length > 0 ? (
            <>
              <p>
                {t(
                  "Check whether the push already triggered deployment. Before a manual run, confirm the workflow, branch and commit on GitHub.",
                )}
              </p>
              <ul>
                {receipt.workflows.map((file) => (
                  <li key={file}>
                    <a
                      target="_blank"
                      rel="noreferrer"
                      href={base + "/actions/workflows/" + encodeURIComponent(file)}
                    >
                      {file}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p>{t("This commit contains no GitHub Actions workflows.")}</p>
              <p>{t("Check the site's hosting settings or add a deployment workflow to the site repository.")}</p>
            </>
          )}
        </section>
      )}
    </>
  );
}
