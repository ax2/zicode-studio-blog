import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke, Request, Site } from "./index";

export type Review = { reviewId: string; paths: string[]; deletions: string[]; sizes?: Record<string, number> };
type Props = {
  site: Site;
  activeArticle: string | null;
  disabled: boolean;
  invoke: Invoke;
  run: (action: () => Promise<void>) => Promise<void>;
  reload: () => Promise<void>;
  onPushed: (site: Site | null) => Promise<void>;
};

// Only the explicit post-push signal confirms the write without a fresh listing.
export async function pushReviewed(invoke: Invoke, selection: Omit<Request, "action">) {
  try {
    const next = await invoke<Site>({ ...selection, action: "push" });
    if (!next?.root) throw Error("blog_site_changed");
    return next;
  } catch (error) {
    if (error instanceof Error && error.message === "blog_git_pushed_refresh") return null;
    throw error;
  }
}

export function filename(key: string, collection = "src/content/blog") {
  if (key === "@homepagePicks") return "src/lib/homepagePicks.ts";
  if (key.startsWith("@asset/")) return key.slice(7);
  return `${collection}/${key}`;
}

export function SyncArticles({
  site,
  activeArticle,
  disabled,
  invoke,
  run,
  reload,
  onPushed,
}: Props) {
  const [approved, setApproved] = useState(false);
  const [owners, setOwners] = useState<string[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [deletions, setDeletions] = useState<string[]>([]);
  const choices = [...new Set([...site.changedPaths, ...(activeArticle ? [activeArticle] : [])])];
  const root = site.root ?? "";
  const title = t(site.localReplica ? "Sync with local replica" : "Sync articles to GitHub");
  if (!root || !site.gitAvailable || (!choices.length && !site.pendingPush)) return null;

  function select(owner: string, enabled: boolean) {
    setApproved(false);
    setOwners(enabled ? [...owners, owner] : owners.filter((x) => x !== owner));
    setReview(null);
    setDeletions([]);
  }
  async function preview() {
    setReview(null);
    setDeletions([]);
    setApproved(false);
    setReview(await invoke<Review>({ action: "preview", site: root, paths: owners }));
  }
  async function push() {
    const confirmationId = site.pendingPush ? site.pendingReview?.reviewId : review?.reviewId;
    if (!approved || !confirmationId) return;
    setApproved(false);
    let next: Site | null;
    try {
      next = await pushReviewed(invoke, {
        site: root,
        owners: site.pendingPush ? [] : owners,
        paths: site.pendingPush ? [] : (review?.paths ?? []),
        deletions: site.pendingPush ? [] : deletions,
        confirmationId,
      });
    } catch (error) {
      try {
        await reload();
      } catch {
        // The original error explains why sync stopped. The user can retry the status check.
      }
      throw error;
    }
    await onPushed(next);
  }
  const authorization = (
    <label>
      <input
        type="checkbox"
        checked={approved}
        disabled={disabled}
        onChange={(e) => setApproved(e.target.checked)}
      />
      {t(site.localReplica ? "I approve syncing these files to the local replica." : "I approve this push and any deployment it triggers.")}
    </label>
  );
  if (site.pendingPush) {
    const retry = site.pendingReview;
    return (
      <section className="ui-panel blog-sync-recovery" aria-label={title}>
        <strong>{t("Local commit saved · waiting to push")}</strong>
        <p>{t("Retry sends the existing commit.")}</p>
        {retry?.reviewId && retry.repository ? (
          <>
            <p translate="no"><bdi>{retry.repository}</bdi> · <bdi>{retry.branch}</bdi> · {retry.commit.slice(0, 12)}</p>
            {authorization}
          </>
        ) : (
          <p>{t("Refresh Git status to check the push target before retrying.")}</p>
        )}
        <button type="button" className="ui-button" disabled={disabled} onClick={() => void run(reload)}>
          {t("Refresh blog Git status")}
        </button>
        <button
          type="button"
          className="ui-button ui-button--secondary"
          disabled={disabled || !approved || !retry?.reviewId || !retry.repository}
          onClick={() => void run(push)}
        >
          {t("Retry push")}
        </button>
      </section>
    );
  }
  return (
    <details className="blog-sync">
      <summary>{title}</summary>
      <fieldset disabled={disabled}>
        {choices.map((owner) => (
          <label key={owner}>
            <input
              type="checkbox"
              checked={owners.includes(owner)}
              onChange={(e) => select(owner, e.target.checked)}
            />
            {owner === "@homepagePicks" ? filename(owner, site.collection) : owner}
          </label>
        ))}
        <button className="ui-button" disabled={!owners.length} onClick={() => void run(preview)}>
          {t("Review files to sync")}
        </button>
        {review && (
          <section aria-label={t("Files to sync")}>
            <ul>
              {review.paths.map((key) => (
                <li key={key}>
                  {review.deletions.includes(key) ? (
                    <label>
                      <input
                        type="checkbox"
                        checked={deletions.includes(key)}
                        onChange={(e) =>
                          setDeletions(
                            e.target.checked
                              ? [...deletions, key]
                              : deletions.filter((k) => k !== key),
                          )
                        }
                      />
                      {t("Confirm deletion")} · {filename(key, site.collection)}
                    </label>
                  ) : (
                    <>
                      {filename(key, site.collection)}
                      {review.sizes?.[key] !== undefined && (
                        <small> · {Math.ceil(review.sizes[key] / 1024)} KiB</small>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
            {!review.paths.length && <p>{t("No changes to sync for these articles")}</p>}
            {!!review.paths.length && (
              <p>{t(site.standalone ? "Finish any staged changes first. Only reviewed files will be committed." :
                "Git will stage the files on disk, replacing any staged versions of the selected files.")}</p>
            )}
            {authorization}
            <button
              className="ui-button"
              disabled={
                !approved ||
                !review.paths.length ||
                !review.reviewId || review.deletions.some((k) => !deletions.includes(k))
              }
              onClick={() => void run(push)}
            >
              {t(site.localReplica ? "Commit and sync locally" : "Commit and push selected changes")}
            </button>
          </section>
        )}
      </fieldset>
    </details>
  );
}
