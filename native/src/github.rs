//! HTTPS-only GitHub integration adapted from ZiCode Studio Desktop 47c8d521 (MIT).
//! Enabled by the launcher for an explicitly selected Git checkout only.
use super::{assets, site};
use crate::process_command::{new_command, working_directory};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};
use tokio::io::AsyncReadExt;

const PROTOCOLS: &str = "https";

pub(super) struct Status {
    pub changed: Vec<String>,
    pub staged: bool,
    pub pending: bool,
    pub pending_review: Option<PendingReview>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PendingReview {
    review_id: String,
    repository: Option<String>,
    branch: String,
    commit: String,
}

fn retry_id(
    root: &Path,
    name: &str,
    oid: &str,
    origin: &(String, String),
) -> Result<String, String> {
    let encoded =
        serde_json::to_vec(&("retry", root, name, oid, origin)).map_err(|_| "blog_git_refresh")?;
    Ok(format!("{:x}", Sha256::digest(encoded)))
}

// A worker owns one explicitly selected checkout for its entire lifetime.
// A request, an ordinary folder selection or a parent .git cannot opt it in.
static NESTED: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

pub(super) fn bind_checkout(root: &Path, selected: &Path) -> Result<(), String> {
    if root == selected {
        return Ok(());
    }
    if root != selected.join("astro-site")
        || root.join(".git").try_exists().unwrap_or(true)
        || site::Layout::at(root)? != site::Layout::Astro
    {
        return Err("blog_git_unavailable".into());
    }
    NESTED
        .set(selected.to_owned())
        .map_err(|_| "blog_git_unavailable".into())
}

fn checkout(root: &Path) -> &Path {
    match NESTED.get() {
        Some(parent) if root == parent.join("astro-site") => parent,
        _ => root,
    }
}

fn git_command(root: &Path, args: &[&str]) -> Command {
    let mut cmd = new_command("git");
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            cmd.env_remove(key);
        }
    }
    cmd.current_dir(working_directory(root))
        .args([
            "--literal-pathspecs",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "submodule.recurse=false",
            "-c",
            "push.followTags=false",
            "-c",
            "remote.origin.mirror=false",
            "-c",
            "http.followRedirects=false",
            "-c",
            "http.sslVerify=true",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env(
            "GIT_CEILING_DIRECTORIES",
            working_directory(checkout(root).parent().unwrap_or(root)),
        )
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_ALLOW_PROTOCOL", PROTOCOLS)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    cmd
}

fn run(root: &Path, args: &[&str]) -> Result<String, String> {
    execute(git_command(root, args))
}

fn execute(cmd: Command) -> Result<String, String> {
    let output = tokio::runtime::Handle::current()
        .block_on(async {
            tokio::time::timeout(
                Duration::from_secs(90),
                tokio::process::Command::from(cmd)
                    .kill_on_drop(true)
                    .output(),
            )
            .await
        })
        .map_err(|_| "blog_git_timeout")?
        .map_err(|_| "blog_git_unavailable")?;
    if !output.status.success() {
        return Err("blog_git_failed".into());
    }
    String::from_utf8(output.stdout).map_err(|_| "blog_git_failed".into())
}

async fn diagnostic_output(root: &Path, args: &[&str], limit: usize) -> Option<Vec<u8>> {
    let mut child = tokio::process::Command::from(git_command(root, args))
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()?
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .ok()?;
    (bytes.len() <= limit && child.wait().await.ok()?.success()).then_some(bytes)
}

fn diagnostic_commit(bytes: &[u8]) -> Option<&str> {
    let id = std::str::from_utf8(bytes).ok()?.trim();
    (matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(id)
}

fn changed_display_paths(bytes: &[u8]) -> (BTreeSet<&str>, bool) {
    let mut paths = BTreeSet::new();
    let mut incomplete = false;
    for entry in bytes.split_inclusive(|byte| *byte == 0) {
        let path = entry
            .strip_suffix(&[0])
            .and_then(|path| std::str::from_utf8(path).ok())
            .filter(|path| {
                path.len() <= 512
                    && !path.contains(['\\', ':', '<', '>', '|', '"', '*', '?'])
                    && !path.chars().any(char::is_control)
                    && path.split('/').all(|part| {
                        let part = part.trim_end();
                        !matches!(part, "" | "." | "..") && !part.eq_ignore_ascii_case(".git")
                    })
            });
        if let Some(path) = path {
            paths.insert(path);
        } else {
            incomplete = true;
        }
    }
    (paths, incomplete)
}

async fn divergence_details(root: &Path, local: &str) -> Option<serde_json::Value> {
    const MAX_DIFF_BYTES: usize = 128 * 1024;
    const MAX_DISPLAY_PATHS: usize = 20;

    let remote = diagnostic_output(root, &["rev-parse", "--verify", "FETCH_HEAD"], 128).await?;
    let remote = diagnostic_commit(&remote)?;
    let base = diagnostic_output(root, &["merge-base", "--all", local, remote], 256).await?;
    let base = diagnostic_commit(&base)?;
    if base == local || base == remote {
        return None;
    }

    // --relative scopes this to the selected site even inside a larger checkout.
    let diff = |head| {
        let args = [
            "diff",
            "--relative",
            "--name-only",
            "--no-renames",
            "--no-ext-diff",
            "-z",
            base,
            head,
            "--",
            ".",
        ];
        async move { diagnostic_output(root, &args, MAX_DIFF_BYTES).await }
    };
    let (left, right) = tokio::join!(diff(local), diff(remote));
    let left = left?;
    let right = right?;
    let (left, left_incomplete) = changed_display_paths(&left);
    let (right, right_incomplete) = changed_display_paths(&right);
    let mut paths: Vec<_> = left
        .intersection(&right)
        .copied()
        .take(MAX_DISPLAY_PATHS + 1)
        .collect();
    let truncated = left_incomplete || right_incomplete || paths.len() > MAX_DISPLAY_PATHS;
    paths.truncate(MAX_DISPLAY_PATHS);
    Some(serde_json::json!({"paths": paths, "truncated": truncated}))
}

fn pull_divergence(root: &Path, local: &str) -> String {
    let details = tokio::runtime::Handle::current().block_on(async {
        tokio::time::timeout(Duration::from_secs(3), divergence_details(root, local))
            .await
            .ok()
            .flatten()
    });
    match details {
        Some(details) => format!("blog_git_diverged:{details}"),
        None => "blog_git_diverged".into(),
    }
}

fn head(root: &Path) -> Result<String, String> {
    let id = run(root, &["rev-parse", "--verify", "HEAD"])?;
    Ok(id.trim().into())
}

fn pending_ref(branch: &str) -> String {
    format!("refs/zicode/blog-pending/{branch}")
}

fn branch(root: &Path) -> Result<String, String> {
    let name = run(root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map_err(|_| "blog_git_branch")?;
    Ok(name.trim().into())
}

fn pending(root: &Path, branch: &str) -> Option<String> {
    run(root, &["rev-parse", "--verify", &pending_ref(branch)])
        .ok()
        .map(|v| v.trim().into())
}

fn commit_paths(root: &Path, oid: &str) -> Result<String, String> {
    run(
        root,
        &[
            "diff-tree",
            "--no-commit-id",
            "-r",
            "--no-renames",
            "--name-only",
            "-z",
            oid,
        ],
    )
}

fn pending_belongs_to_site(
    root: &Path,
    layout: site::Layout,
    prefix: &str,
    oid: &str,
) -> Result<bool, String> {
    let paths = commit_paths(root, oid)?;
    Ok(!paths.is_empty()
        && paths.split_terminator('\0').all(|path| {
            let Some(relative) = path.strip_prefix(prefix) else {
                return false;
            };
            if key(layout, prefix, path).is_none()
                && !(layout == site::Layout::Astro && assets::is_blog_asset(relative))
            {
                return false;
            }
            // A repository may contain two blog folders, including a blog inside another.
            // A renamed/deleted file can still be attributed through its existing site layout.
            let Ok(candidate) = site::checked(root, relative, true) else {
                return false;
            };
            !candidate
                .ancestors()
                .skip(1)
                .take_while(|parent| *parent != root)
                .any(|parent| site::Layout::at(parent).is_ok())
        }))
}

fn records(root: &Path) -> Result<Vec<(String, String)>, String> {
    let raw = run(
        root,
        &[
            "status",
            "--porcelain=v1",
            "--no-renames",
            "--untracked-files=all",
            "-z",
        ],
    )?;
    raw.split_terminator('\0')
        .map(|entry| {
            let status = entry.get(..2).ok_or("blog_git_failed")?;
            let path = entry.get(3..).ok_or("blog_git_failed")?;
            Ok((status.to_owned(), path.to_owned()))
        })
        .collect()
}

fn key(layout: site::Layout, prefix: &str, path: &str) -> Option<String> {
    let local = path.strip_prefix(prefix)?;
    if Some(local) == layout.picks() {
        return Some("@homepagePicks".into());
    }
    let key = local.strip_prefix(layout.collection())?.strip_prefix('/')?;
    layout.relative(key).ok().map(|_| key.to_owned())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReviewedPreview {
    #[serde(flatten)]
    plan: assets::Preview,
    repository: String,
    branch: String,
    review_id: String,
}

type ReviewedBlobs = BTreeMap<String, Option<String>>;

fn reviewed_blobs(root: &Path, plan: &assets::Preview) -> Result<ReviewedBlobs, String> {
    let layout = site::Layout::at(root)?;
    let mut blobs = BTreeMap::new();
    let mut files = Vec::new();
    for item in &plan.paths {
        let file = match item.strip_prefix(assets::PREFIX) {
            Some(file) => file.to_owned(),
            None => layout.relative(item)?,
        };
        if plan.deletions.contains(item) {
            blobs.insert(file, None);
        } else {
            files.push(file);
        }
    }
    for chunk in files.chunks(16) {
        let mut args = vec!["hash-object", "--"];
        args.extend(chunk.iter().map(String::as_str));
        let output = run(root, &args)?;
        let ids: Vec<_> = output.lines().collect();
        if ids.len() != chunk.len() {
            return Err("blog_git_refresh".into());
        }
        for (file, id) in chunk.iter().zip(ids) {
            let blob = diagnostic_commit(id.as_bytes()).ok_or("blog_git_refresh")?;
            blobs.insert(file.clone(), Some(blob.to_owned()));
        }
    }
    Ok(blobs)
}

fn review_origin(root: &Path) -> Result<(String, String), String> {
    Ok((
        run(root, &["remote", "get-url", "--all", "origin"]).map_err(|_| "blog_git_remote")?,
        run(root, &["remote", "get-url", "--push", "--all", "origin"])
            .map_err(|_| "blog_git_remote")?,
    ))
}

fn review_id(
    root: &Path,
    name: &str,
    local: &str,
    origin: &(String, String),
    blobs: &ReviewedBlobs,
) -> Result<String, String> {
    let encoded =
        serde_json::to_vec(&(root, name, local, origin, blobs)).map_err(|_| "blog_git_refresh")?;
    Ok(format!("{:x}", Sha256::digest(encoded)))
}

#[cfg(test)]
fn preview(root: &Path, owners: &[String]) -> Result<assets::Preview, String> {
    plan(root, &records(root)?, owners)
}

pub(super) fn reviewed_preview(root: &Path, owners: &[String]) -> Result<ReviewedPreview, String> {
    let name = branch(root)?;
    let local = head(root)?;
    let origin = review_origin(root)?;
    let plan = plan(root, &records(root)?, owners)?;
    let blobs = reviewed_blobs(root, &plan)?;
    if origin.0 != origin.1 {
        return Err("blog_git_remote".into());
    }
    Ok(ReviewedPreview {
        repository: github_repository(&origin.1)
            .ok_or("blog_git_remote")?
            .into(),
        branch: name.clone(),
        review_id: review_id(root, &name, &local, &origin, &blobs)?,
        plan,
    })
}

fn verify_reviewed_commit(root: &Path, oid: &str, expected: &ReviewedBlobs) -> Result<(), String> {
    let prefix = run(root, &["rev-parse", "--show-prefix"])?;
    let prefix = prefix.trim_end_matches(['\r', '\n']);
    let files: Vec<_> = expected.keys().map(String::as_str).collect();
    for chunk in files.chunks(16) {
        let mut args = vec!["ls-tree", "--full-name", "-rz", oid, "--"];
        args.extend_from_slice(chunk);
        let tree = run(root, &args)?;
        let mut actual = BTreeMap::new();
        for entry in tree.split_terminator('\0') {
            let (object, path) = entry.split_once('\t').ok_or("blog_git_unpublished")?;
            let path = path.strip_prefix(prefix).ok_or("blog_git_unpublished")?;
            let blob = object
                .strip_prefix("100644 blob ")
                .or_else(|| object.strip_prefix("100755 blob "))
                .ok_or("blog_git_unpublished")?;
            actual.insert(path, blob);
        }
        if chunk
            .iter()
            .any(|file| actual.get(file).copied() != expected[*file].as_deref())
        {
            return Err("blog_git_unpublished".into());
        }
    }
    Ok(())
}

fn plan(
    root: &Path,
    changes: &[(String, String)],
    owners: &[String],
) -> Result<assets::Preview, String> {
    let prefix = run(root, &["rev-parse", "--show-prefix"])?;
    let prefix = prefix.trim_end_matches(['\r', '\n']);
    let layout = site::Layout::at(root)?;
    ensure_unstaged(changes)?;
    let mut plan = assets::Preview::default();
    let mut images = assets::ArticleImages::default();
    for owner in owners {
        let file = layout.relative(owner)?;
        if let Some((state, _)) = changes
            .iter()
            .find(|(_, name)| name.strip_prefix(prefix) == Some(file.as_str()))
        {
            if state.contains('D') {
                return Err("blog_article_retirement_required".into());
            }
            plan.paths.insert(owner.clone());
        }
        if layout == site::Layout::Astro && owner != "@homepagePicks" {
            images.include(root, owner)?;
        }
    }
    images.validate_directories(root)?;
    for (state, name) in changes {
        let Some(file) = name.strip_prefix(prefix) else {
            continue;
        };
        if !images.includes(file) {
            continue;
        }
        let deleted = state.contains('D');
        let key = format!("{}{file}", assets::PREFIX);
        if let Some(bytes) = assets::checked_size(root, file, deleted)? {
            if deleted {
                return Err("blog_git_refresh".into());
            }
            plan.sizes.insert(key.clone(), bytes);
        } else {
            if images.references.contains(file) {
                return Err("blog_asset_referenced".into());
            }
            plan.deletions.insert(key.clone());
        }
        plan.paths.insert(key);
    }
    // An unchanged reference may be omitted by sparse checkout. Confirm it is
    // in the Git index rather than forcing a download or trusting a local file.
    let mut tracked = Vec::new();
    for file in &images.references {
        site::checked(root, file, true)?;
        if !plan.paths.contains(&format!("{}{file}", assets::PREFIX)) {
            tracked.push(file.as_str());
        }
    }
    for chunk in tracked.chunks(32) {
        let mut args = vec!["ls-files", "--stage", "--error-unmatch", "-z", "--"];
        args.extend_from_slice(chunk);
        let entries = run(root, &args).map_err(|_| "blog_asset_missing")?;
        for entry in entries.split_terminator('\0') {
            let info = entry.split_once('\t').ok_or("blog_git_refresh")?.0;
            if !(info.starts_with("100644 ") || info.starts_with("100755 "))
                || !info.ends_with(" 0")
            {
                return Err("blog_invalid_path".into());
            }
        }
    }
    Ok(plan)
}

pub(super) fn tracking_changes(
    root: &Path,
    layout: site::Layout,
) -> Option<(Vec<String>, Vec<String>)> {
    const MAX_DIFF_BYTES: usize = 128 * 1024;
    tokio::runtime::Handle::current().block_on(async {
        tokio::time::timeout(Duration::from_secs(3), async {
            let local = diagnostic_output(root, &["rev-parse", "--verify", "HEAD"], 128).await?;
            let local = diagnostic_commit(&local)?;
            let remote =
                diagnostic_output(root, &["rev-parse", "--verify", "@{upstream}"], 128).await?;
            let remote = diagnostic_commit(&remote)?;
            if local == remote {
                return Some((Vec::new(), Vec::new()));
            }
            let base =
                diagnostic_output(root, &["merge-base", "--all", local, remote], 256).await?;
            let base = diagnostic_commit(&base)?;
            let diff = |head| async move {
                diagnostic_output(
                    root,
                    &[
                        "diff",
                        "--relative",
                        "--name-only",
                        "--no-renames",
                        "--no-ext-diff",
                        "-z",
                        base,
                        head,
                        "--",
                        ".",
                    ],
                    MAX_DIFF_BYTES,
                )
                .await
            };
            let (local, remote) = tokio::join!(diff(local), diff(remote));
            let prefix = format!("{}/", layout.collection());
            let article_paths = |bytes: &[u8]| {
                changed_display_paths(bytes)
                    .0
                    .into_iter()
                    .filter_map(|name| {
                        let key = name.strip_prefix(&prefix)?;
                        layout.relative(key).ok().map(|_| key.to_owned())
                    })
                    .collect::<Vec<_>>()
            };
            Some((article_paths(&local?), article_paths(&remote?)))
        })
        .await
        .ok()
        .flatten()
    })
}

pub(super) fn status(root: &Path) -> Result<Status, String> {
    let layout = site::Layout::at(root)?;
    let prefix = run(root, &["rev-parse", "--show-prefix"])?;
    let prefix = prefix.trim_end_matches(['\r', '\n']);
    let records = records(root)?;
    let staged = ensure_unstaged(&records).is_err();
    let changed = records
        .into_iter()
        .filter_map(|(_, file)| key(layout, prefix, &file))
        .collect();
    let name = branch(root)?;
    let pending = match pending(root, &name) {
        Some(oid) if pending_belongs_to_site(root, layout, prefix, &oid)? => Some(oid),
        _ => None,
    };
    let pending_review = if let Some(oid) = &pending {
        // Keep the recovery state even when origin was removed or misconfigured.
        if let Ok(origin) = review_origin(root) {
            Some(PendingReview {
                review_id: retry_id(root, &name, oid, &origin)?,
                repository: github_repository(&origin.1).map(str::to_owned),
                branch: name,
                commit: oid.clone(),
            })
        } else {
            None
        }
    } else {
        None
    };
    Ok(Status {
        changed,
        staged,
        pending: pending.is_some(),
        pending_review,
    })
}

fn github_remote(value: &str) -> bool {
    let url = value.trim_end_matches(['\r', '\n']);
    ["https://github.com/"].iter().any(|prefix| {
        url.strip_prefix(prefix).is_some_and(|rest| {
            let mut parts = rest.split('/');
            let safe = |part: &str| {
                !part.is_empty()
                    && part != "."
                    && part != ".."
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
            };
            parts.next().is_some_and(safe)
                && parts.next().is_some_and(safe)
                && parts.next().is_none()
        })
    })
}

fn sync_branch(root: &Path) -> Result<String, String> {
    let (fetch, push) = review_origin(root)?;
    if fetch != push || !github_remote(&fetch) {
        return Err("blog_git_remote".into());
    }
    let name = branch(root)?;
    require_upstream(root, &name)?;
    Ok(name)
}

pub(super) fn check_remote(root: &Path) -> Result<serde_json::Value, String> {
    let name = sync_branch(root)?;
    run(
        root,
        &[
            "fetch",
            "--no-tags",
            "origin",
            &format!("refs/heads/{name}"),
        ],
    )?;
    let remote = run(root, &["rev-parse", "--verify", "FETCH_HEAD"])?;
    let remote = remote.trim();
    let local = head(root)?;
    let base = run(root, &["merge-base", &local, remote]).map_err(|_| "blog_git_diverged")?;
    let state = if local == remote {
        "current"
    } else if base.trim() == local {
        "behind"
    } else if base.trim() == remote {
        "ahead"
    } else {
        "diverged"
    };
    let changes = run(
        root,
        &[
            "diff",
            "--name-status",
            "--no-renames",
            "-z",
            base.trim(),
            remote,
            "--",
        ],
    )?;
    let mut counts = [0usize; 3];
    let mut entries = changes.split_terminator('\0');
    while let (Some(status), Some(_path)) = (entries.next(), entries.next()) {
        counts[match status {
            "A" => 0,
            "D" => 2,
            _ => 1,
        }] += 1;
    }
    Ok(
        serde_json::json!({"local":local,"remote":remote,"branch":name,"state":state,
        "added":counts[0],"modified":counts[1],"deleted":counts[2],"clean":records(root)?.is_empty(),
        "pending":pending(root,&name).as_deref()==Some(local.as_str())}),
    )
}

pub(super) fn release_review(root: &Path) -> Result<serde_json::Value, String> {
    let branch = sync_branch(root)?;
    let origin = run(root, &["remote", "get-url", "--all", "origin"])?;
    let repository = github_repository(&origin).ok_or("blog_git_remote")?;
    review_pushed_commit(root, repository, &branch)
}

fn github_repository(origin: &str) -> Option<&str> {
    let origin = origin.trim_end();
    let repository = ["https://github.com/"]
        .iter()
        .find_map(|prefix| origin.strip_prefix(prefix))
        .filter(|_| github_remote(origin))?;
    Some(repository.strip_suffix(".git").unwrap_or(repository))
}

fn review_pushed_commit(
    root: &Path,
    repository: &str,
    branch: &str,
) -> Result<serde_json::Value, String> {
    let commit = head(root)?;
    let reference = format!("refs/heads/{branch}");
    let published = run(root, &["ls-remote", "--heads", "origin", &reference])
        .map_err(|_| "blog_git_remote_unavailable")?;
    if published.split_whitespace().next() != Some(commit.as_str()) {
        return Err("blog_release_commit_mismatch".into());
    }
    let tree = run(
        root,
        &[
            "ls-tree",
            "--full-tree",
            "-rz",
            &commit,
            "--",
            ".github/workflows",
        ],
    )?;
    let workflows: Vec<_> = tree
        .split_terminator('\0')
        .filter_map(|row| row.split_once('\t'))
        .filter(|(meta, _)| meta.starts_with("100644 blob ") || meta.starts_with("100755 blob "))
        .filter_map(|(_, path)| path.strip_prefix(".github/workflows/"))
        .filter(|name| !name.contains('/') && (name.ends_with(".yml") || name.ends_with(".yaml")))
        .collect();
    Ok(
        serde_json::json!({"repository":repository, "branch":branch, "commit":commit,"workflows":workflows}),
    )
}

fn require_upstream(root: &Path, name: &str) -> Result<(), String> {
    let upstream = run(root, &["rev-parse", "--abbrev-ref", "@{upstream}"])
        .map_err(|_| "blog_git_upstream")?;
    if upstream.trim() != format!("origin/{name}") {
        return Err("blog_git_upstream".into());
    }
    Ok(())
}

fn ensure_unstaged(changes: &[(String, String)]) -> Result<(), String> {
    if changes
        .iter()
        .any(|(state, _)| !state.starts_with([' ', '?']) || state.contains('U'))
    {
        return Err("blog_git_index_busy".into());
    }
    Ok(())
}

fn commit_selected(
    root: &Path,
    local: &str,
    name: &str,
    expected: &ReviewedBlobs,
) -> Result<String, String> {
    if expected.is_empty() {
        return Err("blog_git_no_selection".into());
    }
    // Acquire Git's normal lock *before* re-reading status. The remote check may have
    // taken long enough for another editor to stage a different version of this very file.
    let index = checkout(root).join(".git/index");
    let lock = checkout(root).join(".git/index.lock");
    std::fs::File::create_new(&lock).map_err(|_| "blog_git_index_busy")?;
    let result = (|| {
        ensure_unstaged(&records(root)?)?;
        if head(root)? != local || branch(root)? != name {
            return Err("blog_git_refresh".into());
        }
        for marker in [
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-merge",
            "rebase-apply",
            "sequencer",
        ] {
            if checkout(root).join(".git").join(marker).exists() {
                return Err("blog_git_index_busy".into());
            }
        }
        // Stage only in the private copy. Failed validation or commit leaves the real index untouched.
        std::fs::copy(&index, &lock).map_err(|_| "blog_git_index_busy")?;
        let staged = |args: &[&str]| {
            let mut cmd = git_command(root, args);
            cmd.env("GIT_INDEX_FILE", working_directory(&lock));
            execute(cmd)
        };
        let paths: Vec<_> = expected.keys().map(String::as_str).collect();
        for chunk in paths.chunks(16) {
            let mut args = vec!["add", "--"];
            for path in chunk {
                site::checked(root, path, true)?;
                args.push(path);
            }
            staged(&args)?;
        }
        let files = staged(&[
            "diff",
            "--cached",
            "--no-relative",
            "--no-renames",
            "--name-only",
            "-z",
            local,
        ])?;
        let prefix = run(root, &["rev-parse", "--show-prefix"])?;
        let prefix = prefix.trim_end_matches(['\r', '\n']);
        let actual = files
            .split_terminator('\0')
            .map(|path| path.strip_prefix(prefix).ok_or("blog_git_refresh"))
            .collect::<Result<BTreeSet<_>, _>>()?;
        if actual != paths.iter().copied().collect() {
            return Err("blog_git_refresh".into());
        }
        let tree = staged(&["write-tree"])?;
        verify_reviewed_commit(root, tree.trim(), expected).map_err(|_| "blog_git_refresh")?;
        if head(root)? != local || branch(root)? != name {
            return Err("blog_git_refresh".into());
        }
        // Do not pass --only here: Git would re-read the working files after verification.
        staged(&["commit", "-m", "Update blog content"]).map_err(|_| "blog_git_commit_failed")?;
        let oid = head(root)?;
        let base = run(root, &["rev-parse", &format!("{oid}^")])?;
        let committed_tree = run(root, &["rev-parse", &format!("{oid}^{{tree}}")])?;
        if base.trim() != local || committed_tree.trim() != tree.trim() {
            return Err("blog_git_unpublished".into());
        }
        std::fs::rename(&lock, &index).map_err(|_| "blog_git_unpublished")?;
        Ok(oid)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&lock);
    }
    result
}

pub(super) fn sync(
    root: &Path,
    action: &str,
    selection: Vec<String>,
    owners: Vec<String>,
    deletions: Vec<String>,
    confirmation_id: Option<&str>,
) -> Result<(), String> {
    let name = sync_branch(root)?;
    sync_reviewed(
        root,
        &name,
        action,
        selection,
        &owners,
        &deletions,
        confirmation_id,
    )
}

fn sync_reviewed(
    root: &Path,
    name: &str,
    action: &str,
    selection: Vec<String>,
    owners: &[String],
    deletions: &[String],
    confirmation_id: Option<&str>,
) -> Result<(), String> {
    let branch_ref = format!("refs/heads/{name}");
    let local = head(root)?;
    let pending = pending(root, name);
    if let Some(oid) = &pending {
        let layout = site::Layout::at(root)?;
        let prefix = run(root, &["rev-parse", "--show-prefix"])?;
        if !pending_belongs_to_site(root, layout, prefix.trim_end_matches(['\r', '\n']), oid)? {
            return Err("blog_git_unpublished".into());
        }
    }
    if action == "pull" {
        if !records(root)?.is_empty() {
            return Err("blog_git_dirty".into());
        }
        run(root, &["fetch", "--no-tags", "origin", &branch_ref])?;
        if pending.is_some() && pending.as_deref() != Some(local.as_str()) {
            return Err("blog_git_unpublished".into());
        }
        run(root, &["merge-base", "--is-ancestor", &local, "FETCH_HEAD"])
            .map_err(|_| pull_divergence(root, &local))?;
        run(
            root,
            &["merge", "--ff-only", "--no-overwrite-ignore", "FETCH_HEAD"],
        )
        .map_err(|_| "blog_git_diverged")?;
        if let Some(oid) = pending {
            run(root, &["update-ref", "-d", &pending_ref(name), &oid])?;
        }
        return Ok(());
    }
    let verify_retry = |oid: &str| -> Result<(), String> {
        let current = retry_id(root, name, oid, &review_origin(root)?)?;
        if confirmation_id != Some(current.as_str()) || branch(root)? != name {
            return Err("blog_git_refresh".into());
        }
        Ok(())
    };
    if let Some(oid) = &pending {
        if selection.is_empty() {
            verify_retry(oid)?;
        }
    }
    let review = if pending.is_none() {
        let origin = review_origin(root)?;
        let changes = records(root)?;
        let latest = plan(root, &changes, owners)?;
        if latest.paths != selection.iter().cloned().collect()
            || latest.deletions != deletions.iter().cloned().collect()
        {
            return Err("blog_git_refresh".into());
        }
        let blobs = reviewed_blobs(root, &latest)?;
        let current = review_id(root, name, &local, &origin, &blobs)?;
        if confirmation_id != Some(current.as_str()) {
            return Err("blog_git_refresh".into());
        }
        Some((origin, blobs))
    } else {
        None
    };
    let remote = run(root, &["ls-remote", "--heads", "origin", &branch_ref])
        .map_err(|_| "blog_git_remote_unavailable")?;
    let remote = remote
        .split_whitespace()
        .next()
        .ok_or("blog_git_upstream")?;
    let reference = pending_ref(name);
    let oid = if let Some(oid) = pending {
        if oid != local {
            return Err("blog_git_unpublished".into());
        }
        let mut published = oid == remote;
        if !published {
            if !selection.is_empty() {
                return Err("blog_git_retry_pending".into());
            }
            let base = run(root, &["rev-parse", &format!("{oid}^")])?;
            if base.trim() != remote {
                // The server may have accepted the push before the client lost its reply.
                // Check the advertised commit by OID without moving the local branch,
                // its remote-tracking ref, or the FETCH_HEAD used by a separate pull.
                run(
                    root,
                    &[
                        "fetch",
                        "--no-tags",
                        "--no-prune",
                        "--no-write-fetch-head",
                        "--refmap=",
                        "origin",
                        &branch_ref,
                    ],
                )
                .map_err(|_| "blog_git_remote_unavailable")?;
                run(root, &["merge-base", "--is-ancestor", &oid, remote])
                    .map_err(|_| "blog_git_push_diverged")?;
                published = true;
            }
        }
        if selection.is_empty() {
            // The remote check can block while another client changes the checkout.
            verify_retry(&oid)?;
            if head(root)? != oid || self::pending(root, name).as_ref() != Some(&oid) {
                return Err("blog_git_refresh".into());
            }
        }
        if published {
            run(root, &["update-ref", "-d", &reference, &oid])?;
            if selection.is_empty() {
                return Ok(());
            }
            return Err("blog_git_refresh".into());
        }
        oid
    } else {
        if local != remote {
            return Err("blog_git_push_diverged".into());
        }
        let (origin, blobs) = review.as_ref().ok_or("blog_git_refresh")?;
        if &review_origin(root)? != origin || branch(root)? != name {
            return Err("blog_git_refresh".into());
        }
        let oid = commit_selected(root, &local, name, blobs)?;
        verify_reviewed_commit(root, &oid, blobs)?;
        if &review_origin(root)? != origin || branch(root)? != name {
            return Err("blog_git_unpublished".into());
        }
        run(root, &["update-ref", &reference, &oid, ""])?;
        oid
    };
    run(
        root,
        &[
            "push",
            "--no-follow-tags",
            "origin",
            &format!("{oid}:{branch_ref}"),
        ],
    )
    .map_err(|_| "blog_git_push_pending")?;
    run(root, &["update-ref", "-d", &reference, &oid])?;
    Ok(())
}

pub(super) fn command(
    root: &Path,
    message: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    use serde_json::json;
    let repo = checkout(root);
    let meta = std::fs::symlink_metadata(repo.join(".git")).map_err(|_| "blog_git_unavailable")?;
    if !meta.is_dir()
        || site::linked(&meta)
        || (repo != root
            && (root.join(".git").try_exists().unwrap_or(true)
                || root.canonicalize().ok().as_deref() != Some(root)))
    {
        return Err("blog_git_unavailable".into());
    }
    let layout = site::Layout::at(root)?;
    if message["collection"].as_str() != Some(layout.collection()) {
        return Err("blog_site_changed".into());
    }
    let strings = |field: &str| -> Result<Vec<String>, String> {
        let Some(input) = message.get(field) else {
            return Ok(vec![]);
        };
        let paths = input.as_array().ok_or("blog_invalid_request")?;
        if paths.len() > 2000 {
            return Err("blog_invalid_request".into());
        }
        paths
            .iter()
            .map(|v| {
                v.as_str()
                    .map(str::to_owned)
                    .ok_or("blog_invalid_request".into())
            })
            .collect()
    };
    match message["action"].as_str() {
        Some("gitStatus") => {
            let status = status(root)?;
            let (local, remote) = tracking_changes(root, layout).unwrap_or_default();
            let repo = review_origin(root)
                .ok()
                .filter(|(fetch, push)| fetch == push)
                .and_then(|(url, _)| github_repository(&url).map(str::to_owned));
            Ok(json!({
                "gitAvailable": true, "github": true, "repository": repo,
                "branch": branch(root)?, "head": head(root)?,
                "changedPaths": status.changed, "staged": status.staged, "pendingPush": status.pending,
                "pendingReview": status.pending_review, "localCommitPaths": local, "upstreamChangedPaths": remote
            }))
        }
        Some("gitReview") => Ok(json!(reviewed_preview(root, &strings("paths")?)?)),
        Some("gitCheck") => check_remote(root),
        Some("gitReceipt") => release_review(root),
        Some(action @ ("gitPush" | "gitPull")) => {
            sync(
                root,
                if action == "gitPush" { "push" } else { "pull" },
                strings("paths")?,
                strings("owners")?,
                strings("deletions")?,
                message["confirmationId"].as_str(),
            )?;
            Ok(json!(true))
        }
        _ => Err("blog_invalid_request".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_astro_checkout_commits_only_reviewed_article_and_keeps_parent_changes() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _enter = runtime.enter();
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().canonicalize().unwrap();
        let site = repo.join("astro-site");
        let posts = site.join(site::COLLECTION);
        std::fs::create_dir_all(&posts).unwrap();
        std::fs::write(site.join("astro.config.mjs"), "").unwrap();
        std::fs::write(posts.join("one.md"), "first").unwrap();
        std::fs::write(posts.join("two.md"), "second").unwrap();
        let outer = repo.join("outside.txt");
        std::fs::write(&outer, "outside").unwrap();
        run(&repo, &["init", "-b", "main"]).unwrap();
        for (key, value) in [
            ("user.name", "Test Author"),
            ("user.email", "author@example.invalid"),
            ("commit.gpgsign", "false"),
            ("core.autocrlf", "false"),
        ] {
            run(&repo, &["config", "--local", key, value]).unwrap();
        }
        run(&repo, &["add", "."]).unwrap();
        run(&repo, &["commit", "-m", "initial"]).unwrap();
        let list = serde_json::json!({"action":"gitStatus","collection":site::COLLECTION});
        assert_eq!(command(&site, &list).unwrap_err(), "blog_git_unavailable");
        bind_checkout(&site, &repo).unwrap();
        std::fs::write(&outer, "do not submit").unwrap();
        std::fs::write(posts.join("two.md"), "keep local").unwrap();
        std::fs::write(posts.join("one.md"), "updated").unwrap();
        let listing = command(&site, &list).unwrap();
        assert_eq!(listing["changedPaths"].as_array().unwrap().len(), 2);
        let owners = vec!["one.md".to_owned()];
        let approved = preview(&site, &owners).unwrap();
        let blobs = reviewed_blobs(&site, &approved).unwrap();
        let parent = head(&site).unwrap();
        run(&repo, &["add", "outside.txt"]).unwrap();
        assert_eq!(
            commit_selected(&site, &parent, "main", &blobs).unwrap_err(),
            "blog_git_index_busy"
        );
        run(&repo, &["restore", "--staged", "outside.txt"]).unwrap();
        let commit = commit_selected(&site, &parent, "main", &blobs).unwrap();
        assert_eq!(
            commit_paths(&site, &commit).unwrap(),
            "astro-site/src/content/blog/one.md\0"
        );
        assert_eq!(
            run(&repo, &["show", "HEAD:outside.txt"]).unwrap(),
            "outside"
        );
        assert_eq!(
            std::fs::read_to_string(posts.join("two.md")).unwrap(),
            "keep local"
        );
        assert!(review_origin(&site).is_err());
    }

    #[test]
    fn staged_article_during_review_is_never_overwritten() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _enter = runtime.enter();
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let relative = "src/content/blog/note.md";
        let article = root.join(relative);
        std::fs::create_dir_all(article.parent().unwrap()).unwrap();
        std::fs::write(root.join("astro.config.mjs"), "").unwrap();
        run(root, &["init", "-b", "main"]).unwrap();
        for (key, value) in [
            ("user.name", "Test Author"),
            ("user.email", "author@example.invalid"),
            ("commit.gpgsign", "false"),
            ("core.autocrlf", "false"),
        ] {
            run(root, &["config", "--local", key, value]).unwrap();
        }
        std::fs::write(&article, "initial").unwrap();
        run(root, &["add", "."]).unwrap();
        run(root, &["commit", "-m", "initial"]).unwrap();
        let parent = head(root).unwrap();
        let owners = vec!["note.md".to_owned()];
        std::fs::write(&article, "reviewed").unwrap();
        let changes = records(root).unwrap();
        let expected = reviewed_blobs(root, &plan(root, &changes, &owners).unwrap()).unwrap();
        std::fs::write(&article, "other editor's staged text").unwrap();
        run(root, &["add", "--", relative]).unwrap();
        std::fs::write(&article, "reviewed").unwrap();
        assert_eq!(
            commit_selected(root, &parent, "main", &expected),
            Err("blog_git_index_busy".into())
        );
        assert_eq!(head(root).unwrap(), parent);
        assert_eq!(
            run(root, &["show", &format!(":{relative}")]).unwrap(),
            "other editor's staged text"
        );
        assert_eq!(std::fs::read_to_string(&article).unwrap(), "reviewed");
        assert!(
            matches!(plan(root, &records(root).unwrap(), &owners), Err(code) if code == "blog_git_index_busy")
        );

        run(root, &["restore", "--staged", "--", relative]).unwrap();
        std::fs::write(&article, "new disk edit").unwrap();
        assert_eq!(
            commit_selected(root, &parent, "main", &expected),
            Err("blog_git_refresh".into())
        );
        assert_eq!(head(root).unwrap(), parent);
        assert_eq!(
            run(root, &["show", &format!(":{relative}")]).unwrap(),
            "initial"
        );
        assert_eq!(std::fs::read_to_string(&article).unwrap(), "new disk edit");

        let lock = root.join(".git/index.lock");
        std::fs::write(&lock, "owned by another editor").unwrap();
        assert_eq!(
            commit_selected(root, &parent, "main", &expected),
            Err("blog_git_index_busy".into())
        );
        assert_eq!(
            std::fs::read_to_string(&lock).unwrap(),
            "owned by another editor"
        );
        std::fs::remove_file(&lock).unwrap();
        std::fs::write(&article, "reviewed").unwrap();
        let oid = commit_selected(root, &parent, "main", &expected).unwrap();
        assert_eq!(head(root).unwrap(), oid);
        assert_eq!(
            run(root, &["show", &format!("HEAD:{relative}")]).unwrap(),
            "reviewed"
        );
        assert_eq!(
            run(root, &["rev-list", "--count", "HEAD"]).unwrap().trim(),
            "2"
        );
        assert!(records(root).unwrap().is_empty());
    }

    #[test]
    fn only_accepts_a_single_github_https_url() {
        assert_eq!(
            github_repository("https://github.com/example/notes.git\n"),
            Some("example/notes")
        );
        for input in [
            "ssh://git@github.com/example/notes",
            "git@github.com:example/notes.git",
            "https://github.com.example/a/b",
            "https://user@github.com/a/b",
            "https://github.com/a/b\nhttps://github.com/a/c",
            "file:///tmp/local",
            "https://github.com/a/b?foo=bar",
            "https://github.com/../b",
        ] {
            assert!(!github_remote(input));
        }
    }
}
