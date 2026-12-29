// Git writes are confined to newly created local sites and their private file-only replicas.
// Delivery may inspect an explicitly configured checkout with read-only commands.
// Neither the application repository nor a user's Git remotes are used as a transport.
import { execFile } from "node:child_process";
import { constants, copyFileSync, existsSync, lstatSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { bytes, digest, directory, fail, fingerprint, safeName } from "./files.mjs";

// Allow the receiver bundle to drop this client-only helper and its imports.
const execute = /* @__PURE__ */ promisify(execFile);
// Git for Windows recognises /dev/null but rejects Node's Windows device path.
const devNull = "/dev/null";
const ref = "refs/heads/main";
const pendingRef = "refs/zicode/blog-pending/main";
const home = "src/lib/homepagePicks.ts";
const image = /^(?:public|static)\/(?:images|heroes|uploads|blog)\/.+\.(?:avif|webp|png|svg|gif|jpe?g)$/i;
const split = text => text.split("\0").filter(Boolean);
const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
  [...a].sort().every((value, i) => value === [...b].sort()[i]);

export async function git(cwd, args, { index, binary = false, signal, fullSite = false } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file", GIT_LITERAL_PATHSPECS: "1", GIT_OPTIONAL_LOCKS: "0",
    GIT_CEILING_DIRECTORIES: join(cwd, ".."), GIT_ATTR_NOSYSTEM: "1",
  });
  if (index) env.GIT_INDEX_FILE = index;
  if (!lstatSync(cwd).isDirectory()) fail("blog_invalid_path");
  // Creating a complete local history or checkout can take minutes on image-heavy sites.
  // Keep interactive operations and incremental transfers on the short deadline.
  const timeout = fullSite ? 5 * 60_000 : 30_000;
  try {
    const result = await execute("git", [
      "-c", "core.autocrlf=false", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + devNull,
      "-c", "user.name=Studio Blog", "-c", "user.email=local@blog.invalid",
      "-c", "commit.gpgSign=false", ...args,
    ], { cwd, env, signal, windowsHide: true, timeout, maxBuffer: 105 * 1024 * 1024, encoding: binary ? "buffer" : "utf8" });
    return binary ? result.stdout : result.stdout.trimEnd();
  } catch (error) {
    throw Error(error.killed ? "blog_git_timeout" : "blog_local_git_failed", { cause: error });
  }
}

export async function initializeGit(dir, replica) {
  directory(replica);
  await git(dir, ["init", "--initial-branch=main"]);
  await git(dir, ["add", "--all"], { fullSite: true });
  await git(dir, ["commit", "--allow-empty", "-m", "Initialize local journal"], { fullSite: true });
  await git(replica, ["init", "--bare", "--initial-branch=main"]);
  await git(replica, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", dir, ref + ":" + ref],
    { fullSite: true });
}

function keyFor(path, collection) {
  if (path === home && collection === "src/content/blog") return "@homepagePicks";
  if (image.test(path)) return "@asset/" + safeName(path);
  if (path.startsWith(collection + "/") && /\.mdx?$/.test(path)) return safeName(path.slice(collection.length + 1));
  return null;
}

function changes(status, collection) {
  return split(status).flatMap(line => {
    const path = line.slice(3);
    const key = keyFor(path, collection);
    return key ? [{ path, key, deleted: line.slice(0, 2).includes("D") }] : [];
  });
}

async function refs(dir, replica) {
  if (!lstatSync(join(dir, ".git")).isDirectory() || !lstatSync(replica).isDirectory()) fail("blog_git_unavailable");
  const [branch, head, other, status] = await Promise.all([
    git(dir, ["symbolic-ref", "HEAD"]), git(dir, ["rev-parse", "--verify", ref]),
    git(replica, ["rev-parse", "--verify", ref]),
    git(dir, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]),
  ]);
  if (branch !== ref) fail("blog_git_branch");
  return { head, other, status, staged: split(status).some(line => !["?", " "].includes(line[0])) };
}

export function localGit({ dir, replica, id, worker }) {
  const pendingId = ({ head, other }) => fingerprint({ id, head, other, ref });
  async function canRetry({ head, other }) {
    const recorded = await git(dir, ["for-each-ref", "--format=%(objectname)", pendingRef]);
    if (recorded !== head) return false;
    return await git(dir, ["rev-parse", head + "^"]) === other;
  }
  async function compare({ head, other }) {
    if (head === other) return "same";
    // Transfer objects without changing either branch. A separate confirmation is required for updates.
    await git(dir, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", replica, ref]);
    const base = await git(dir, ["merge-base", head, other]);
    return base === other ? "ahead" : base === head ? "behind" : "diverged";
  }

  async function check() {
    const current = await refs(dir, replica);
    const { head: local, other: remote, status } = current;
    const direction = await compare(current);
    const counts = { added: 0, modified: 0, deleted: 0 };
    if (direction === "behind" || direction === "diverged") {
      const base = await git(dir, ["merge-base", local, remote]);
      const diff = split(await git(dir, ["diff", "--name-status", "--no-renames", "-z", base, remote, "--"]));
      for (let i = 0; i < diff.length; i += 2) {
        counts[diff[i] === "A" ? "added" : diff[i] === "D" ? "deleted" : "modified"]++;
      }
    }
    return { local, remote, branch: "main", state: direction === "same" ? "current" : direction,
      ...counts, clean: !status, pending: direction === "ahead" && await canRetry(current) };
  }

  async function describe(collection) {
    const state = await refs(dir, replica);
    const { head, other, status, staged } = state;
    const direction = await compare(state);
    const paths = direction === "same" ? [] : split(await git(dir, ["diff", "--name-only", "--no-renames", "-z", head, other]))
      .map(path => keyFor(path, collection)).filter(Boolean);
    const pendingPush = direction === "ahead" && await canRetry(state);
    return {
      gitAvailable: true, localReplica: true, direction, head, replicaHead: other, staged,
      changedPaths: changes(status, collection).map(change => change.key),
      localCommitPaths: direction === "ahead" ? paths : [], upstreamChangedPaths: direction === "behind" ? paths : [],
      pendingPush, pendingReview: pendingPush ? {
        reviewId: pendingId(state), commit: head, branch: "main", repository: "local/" + id,
      } : null,
    };
  }

  async function review(collection, owners, state = null) {
    state ??= await refs(dir, replica);
    if (state.staged) fail("blog_git_index_busy");
    if (state.head !== state.other) fail("blog_git_retry_pending");
    if (!Array.isArray(owners) || !owners.length || owners.length > 500 || new Set(owners).size !== owners.length)
      fail("blog_git_no_selection");
    const changed = changes(state.status, collection);
    const articles = owners.filter(key => !key.startsWith("@asset/"));
    for (const owner of owners) {
      if (changed.some(entry => entry.key === owner)) continue;
      if (!articles.includes(owner) || !/\.mdx?$/.test(owner) || !existsSync(join(dir, collection, safeName(owner))))
        fail("blog_git_refresh");
    }
    const candidates = changed.filter(entry => entry.key.startsWith("@asset/")).map(entry => entry.path);
    const related = new Set();
    if (candidates.length && articles.length) {
      if (collection === "src/content/blog") {
        for (const path of await worker.call({ action: "relatedAssets", collection, owners: articles, paths: candidates }))
          related.add(path);
      } else {
        for (const article of articles) {
          if (!existsSync(join(dir, collection, article))) continue;
          const text = bytes(dir, collection + "/" + article).toString();
          for (const path of candidates) {
            if (text.includes(path.slice("static".length))) related.add(path);
          }
        }
      }
    }
    const items = changed.filter(change => owners.includes(change.key) || related.has(change.path))
      .map(change => {
        if (change.deleted) return change;
        const data = bytes(dir, change.path);
        return { ...change, bytes: data.length, sha256: digest(data) };
      });
    const reviewId = fingerprint({ id, collection, head: state.head, owners, items });
    return {
      reviewId, paths: items.map(it => it.key), deletions: items.filter(it => it.deleted).map(it => it.key),
      sizes: Object.fromEntries(items.filter(it => !it.deleted).map(it => [it.key, it.bytes])), items,
    };
  }

  async function commit(collection, message, state) {
    const { owners, paths, deletions, confirmationId } = message;
    const approved = await review(collection, owners, state);
    if (!approved.items.length || confirmationId !== approved.reviewId || !same(paths, approved.paths) ||
        !same(deletions, approved.deletions)) fail("blog_git_refresh");
    const indexPath = join(dir, ".git/index");
    const index = indexPath + ".lock";
    // Own the index lock for the whole transaction. Do not stage over someone else's index.
    try { copyFileSync(indexPath, index, constants.COPYFILE_EXCL); }
    catch { fail("blog_git_index_busy"); }
    try {
      const current = await refs(dir, replica);
      if (current.staged || state.head !== current.head || state.other !== current.other) fail("blog_git_refresh");
      for (let i = 0; i < approved.items.length; i += 40) {
        const group = approved.items.slice(i, i + 40);
        await git(dir, ["add", "--", ...group.map(it => it.path)], { index });
      }
      const changed = split(await git(dir, ["diff", "--cached", "--no-renames", "--name-only", "-z"], { index }));
      if (!same(changed, approved.items.map(it => it.path))) fail("blog_git_refresh");
      for (const item of approved.items) {
        if (item.deleted) {
          if (existsSync(join(dir, item.path))) fail("blog_git_refresh");
        } else if (digest(await git(dir, ["show", ":" + item.path], { index, binary: true })) !== item.sha256) {
          fail("blog_git_refresh");
        }
      }
      const tree = await git(dir, ["write-tree"], { index });
      const next = await git(dir, ["commit-tree", tree, "-p", state.head, "-m", "Sync reviewed blog files"]);
      // A later retry must refer to the single commit approved in this app, not
      // arbitrary commits created outside the editor while the receiver was down.
      await git(dir, ["update-ref", pendingRef, next]);
      await git(dir, ["update-ref", ref, next, state.head]);
      renameSync(index, indexPath);
      return next;
    } finally {
      if (existsSync(index)) unlinkSync(index);
    }
  }

  async function sync(collection, message) {
    const state = await refs(dir, replica);
    if (state.staged) fail("blog_git_index_busy");
    let approved;
    if (state.head !== state.other) {
      if (!await canRetry(state)) fail("blog_git_unpublished");
      if (message.confirmationId !== pendingId(state) || message.paths?.length || message.owners?.length ||
          message.deletions?.length || await compare(state) !== "ahead") fail("blog_git_refresh");
      approved = state.head;
    } else {
      approved = await commit(collection, message, state);
    }
    const { head, other } = await refs(dir, replica);
    if (head !== approved || other !== state.other) fail("blog_git_refresh");
    // Fetch the exact approved object. New commits or edits must never piggyback on a retry.
    try {
      await git(replica, ["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", dir, approved]);
      await git(replica, ["update-ref", ref, approved, state.other]);
    } catch { fail("blog_local_sync_pending"); }
    await git(dir, ["update-ref", "-d", pendingRef, approved]);
  }

  async function pull() {
    const state = await refs(dir, replica);
    if (state.status) fail("blog_git_dirty");
    const direction = await compare(state);
    if (direction === "same") return;
    if (direction === "diverged") {
      const base = await git(dir, ["merge-base", state.head, state.other]);
      const diff = async head => split(await git(dir, ["diff", "--name-only", "--no-renames", "-z", base, head]));
      const local = new Set(await diff(state.head));
      const shared = (await diff(state.other)).filter(path => local.has(path));
      fail("blog_git_diverged:" + JSON.stringify({ paths: shared.slice(0, 20), truncated: shared.length > 20 }));
    }
    if (direction !== "behind") fail("blog_git_diverged");
    await git(dir, ["merge", "--ff-only", "--no-edit", "--no-overwrite-ignore", state.other]);
  }

  async function receipt() {
    const { head, other } = await refs(dir, replica);
    if (head !== other) fail("blog_release_commit_mismatch");
    return { repository: "local/" + id, branch: "main", commit: head, workflows: [] };
  }

  return { describe, review, sync, pull, receipt, check };
}

// No browser request can select a checkout, opt a site into GitHub, or supply a URL.
// Native Git rechecks the configured HTTPS origin, branch, and exact reviewed blobs.
export function githubGit({ worker, collection }) {
  const call = (action, args) => worker.call({ ...args, action, collection });
  return {
    describe: () => call("gitStatus"),
    check: () => call("gitCheck"),
    review: (_, paths) => call("gitReview", { paths }),
    sync: (_, message) => call("gitPush", message),
    pull: () => call("gitPull"),
    receipt: () => call("gitReceipt"),
  };
}
