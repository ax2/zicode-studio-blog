import type { Framework } from "./article";

const divergenceCode = "blog_git_diverged";
const divergencePrefix = `${divergenceCode}:`;
const fastForwardMessage =
  "Studio could not fast-forward the current branch. Review it in Git before syncing again.";
const divergenceMessage =
  "The local and remote branches have separate commits. Review them in Git before syncing again.";
const divergencePathLimit = 20;

export type PullDivergence = { paths: string[] | null; truncated: boolean; message: string };

const messages: Record<string, string> = {
  blog_git_pulled_refresh: "Check the local files, then retry the refresh in Version sync.",
  blog_site_preview_markdown_only: "Use a Markdown article to build a draft site preview.",
  blog_site_preview_no_output: "Build the site locally to its default output folder to preview its pages.",
  blog_site_preview_unavailable: "The site preview is unavailable. Build the site again.",
  blog_build_unsupported_config:
    "Local Hugo builds require a simple JSON or TOML config and site layouts. Themes, modules, additional configs and custom paths use your external build tools.",
  blog_build_engine_unverified: "Choose the official Hugo 0.170.1 Windows x64 executable.",
  blog_build_local_required: "Move or copy the site to a local drive before building.",
  blog_build_review_changed: "Build inputs changed or the review expired. Review the build again.",
  blog_build_astro_unsupported: "Build Astro externally and publish its existing static files here.",
  blog_build_busy: "A site build is already running in this window.",
  blog_build_start_failed: "Studio could not start the verified Hugo executable.",
  blog_build_staging_failed: "Studio could not create the temporary build copy.",
  blog_build_timeout: "The local build timed out. See its log for details.",
  blog_build_cancelled: "The site build was cancelled",
  blog_build_no_homepage: "The local build did not produce a static homepage.",
  blog_build_failed: "The site build failed. See its log for details.",
  blog_publish_target:
    "Choose a local destination outside the blog folder with room for a new site folder.",
  blog_publish_changed:
    "The publication review expired or the output changed. Review the files again.",
  blog_publish_output_missing: "Build the site to its default output directory first.",
  blog_publish_output_invalid: "The build output could not be read or contains unsupported files.",
  blog_publish_output_limit: "The build output exceeds the local publication limit.",
  blog_publish_write_failed: "Local publication failed. Check the destination and try again.",
  blog_publish_history_unavailable:
    "Could not start the local publication record. Nothing was published.",
  blog_publish_failure_unrecorded:
    "Local publication failed. Could not save the final publication result.",
  blog_publish_record_unavailable: "This local publication record is unavailable.",
  blog_publish_review_unavailable: "Could not read the baseline for this publication.",
  blog_publish_historical_artifact_unavailable:
    "This historical artifact is unavailable or no longer matches the publication record.",
  blog_publish_historical_artifact_private:
    "This historical artifact contains dependency, credential, or Git paths and cannot be republished.",
  blog_asset_not_image:
    "An attachment does not match its image format. Check the file before syncing.",
  blog_article_retirement_required:
    "Remove published articles through the site's retirement workflow.",
  blog_asset_missing:
    "A referenced local image is missing from Git. Restore it or update the article.",
  blog_asset_referenced: "A deleted image is still referenced by this article.",
  blog_asset_too_large: "An image exceeds the 100 MiB GitHub file limit.",
  blog_file_changed: "The article changed on disk. Reopen it before saving.",
  blog_file_too_large: "This file exceeds the editor size limit.",
  blog_release_commit_mismatch: "Push the reviewed commit, then check GitHub again.",
  blog_git_dirty: "Save or commit local changes before pulling.",
  blog_git_index_busy: "Finish the staged changes in Git first.",
  blog_git_diverged: fastForwardMessage,
  blog_git_push_pending: "GitHub did not confirm the push. Check the connection and retry.",
  blog_git_push_diverged: "The local and GitHub branches differ. Review their history in Git before retrying.",
  blog_git_remote_unavailable: "Could not reach the GitHub remote. Check the connection and Git access before retrying.",
  blog_git_upstream: "The current branch has no matching GitHub upstream. Set its tracking branch in Git before retrying.",
  blog_git_retry_pending: "Push the pending blog commit first.",
  blog_git_unpublished: "There are other unpublished commits. Review them in Git.",
  blog_git_remote: "Choose a repository with a GitHub origin.",
  blog_git_branch: "Check out a local branch before syncing.",
  blog_git_refresh: "Refresh the blog directory and select changes again.",
  blog_git_no_selection: "Select at least one changed article.",
  blog_git_failed: "Git sync failed. Check the repository and GitHub credentials.",
  blog_git_commit_failed: "Git could not create the commit. Check the author settings and staged changes, then review the files again.",
  blog_git_timeout: "The Git operation timed out.",
  blog_git_unavailable: "Git is unavailable for this site.",
  blog_invalid_site: "Select the folder containing the Astro or Hugo configuration and article collection. Open the folder help to check the expected layout.",
  blog_hugo_yaml_required: "This Hugo article requires YAML front matter to edit it in Studio.",
  blog_site_changed: "The selected site changed. Open the folder again.",
  blog_invalid_path: "Choose a Markdown file in the blog collection.",
  blog_read_failed: "The article could not be read.",
  blog_file_busy: "Another app is using this article. Close it there and retry. Your draft is kept.",
  blog_file_readonly: "This article is read-only. Remove the read-only attribute or save a draft copy.",
  blog_folder_write_denied: "Cannot create a temporary file in the article folder. Check folder write access for the blog app.",
  blog_replace_denied: "Cannot replace the original. Check file locks and delete or rename permissions in this folder. Your draft is kept.",
  blog_disk_full: "The disk is full. Free up space and retry.",
  blog_write_failed: "The file could not be saved. Check its permissions.",
  blog_busy: "Another blog operation is running.",
  blog_select_site: "Choose a blog folder first.",
  blog_selection_unavailable: "The blog folder setting is unavailable.",
};
const astroBuildMessages: Record<string, string> = {
  blog_build_unsupported_config:
    "Local Astro builds require a static astro.config.mjs. Use external build tools for integrations, server adapters or custom paths.",
  blog_build_engine_unverified:
    "Choose the local Astro toolchain folder with the verified Bun 1.4.3 Windows x64 executable.",
  blog_build_dependency_unverified:
    "The Astro toolchain dependencies could not be verified. Check the lockfile and dependencies.",
  blog_build_start_failed: "Studio could not start the verified Astro toolchain.",
};

function errorCode(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function isSiteRelative(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length <= 1_024 &&
    !/[\\:<>|"*?\p{Cc}\p{Cf}]/u.test(path) &&
    path.split("/").every((part) => {
      const segment = part.trimEnd();
      return segment.length > 0 && !/^(?:\.{1,2}|\.git)$/i.test(segment);
    })
  );
}

export function readPullDivergence(error: unknown): PullDivergence | null {
  const code = errorCode(error);
  if (code !== divergenceCode && !code.startsWith(divergencePrefix)) return null;
  const unavailable = { paths: null, truncated: false, message: fastForwardMessage };
  if (code === divergenceCode || code.length > 32_768) return unavailable;
  try {
    const details = JSON.parse(code.slice(divergencePrefix.length));
    if (!Array.isArray(details?.paths) || typeof details.truncated !== "boolean") {
      return unavailable;
    }
    const candidates: unknown[] = details.paths.slice(0, divergencePathLimit);
    const safePaths = candidates.filter(isSiteRelative);
    if (candidates.length && !safePaths.length) return unavailable;
    return {
      paths: [...new Set(safePaths)],
      message: divergenceMessage,
      truncated:
        details.truncated ||
        details.paths.length > divergencePathLimit ||
        safePaths.length !== candidates.length,
    };
  } catch {
    return unavailable;
  }
}

export function messageForError(error: unknown, buildFramework?: Framework) {
  const code = errorCode(error);
  if (buildFramework === "astro" && astroBuildMessages[code]) return astroBuildMessages[code];
  if (code.startsWith(divergencePrefix)) return fastForwardMessage;
  return messages[code] ?? code;
}
