import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { digest, fail } from "../files.mjs";
import { settingsPath } from "../manage/rules.mjs";
import { git } from "../sync.mjs";
import { githubApi, githubRepository } from "./github-api.mjs";

const invalid = () => fail("blog_deploy_config");
const oid = /^[0-9a-f]{40}$/;

// This configuration is supplied by the operator outside the checkout. In
// particular, the repo's remotes never choose a URL to send credentials to.
export function sourceGuard(options, sourceDir, offline, readCredential, transport) {
  if (options === undefined) return;
  if (!options || typeof options !== "object" || !isAbsolute(options.root)) invalid();
  // Git for Windows reports expanded, on-disk names even for a short or
  // differently cased TEMP path. Compare native paths on both sides.
  const root = realpathSync.native(options.root);
  const site = realpathSync.native(sourceDir);
  const { branch, repository, repositoryId } = options;
  if (root !== site && root !== dirname(site)) invalid();
  if (typeof branch !== "string" || branch.length > 160 ||
      branch.split("/").some(s => !/^[a-z0-9_][a-z0-9._-]*$/i.test(s) || /\.\.|\.lock$|\.$/.test(s))) invalid();
  if (offline) {
    if (options.credentials !== undefined || repository !== undefined || repositoryId !== undefined) invalid();
    return { root, branch };
  }
  githubRepository(repository);
  if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0) invalid();
  const credentials = readCredential(options.credentials, root);
  // Only the test harness supplies a loopback transport, never the profile.
  const api = githubApi({ repository, credentials }, transport);
  return { root, branch, upstream: async signal => {
    const repo = await api("", signal);
    if (repo.id !== repositoryId || repo.full_name?.toLowerCase() !== repository.toLowerCase() || repo.disabled) invalid();
    const head = await api("/git/ref/heads/" + branch, signal);
    if (head.ref !== "refs/heads/" + branch || head.object?.type !== "commit" || !oid.test(head.object.sha)) invalid();
    return head.object.sha;
  } };
}

function tally(lines, base, collection) {
  const changes = { articles: 0, assets: 0, site: 0, other: 0 };
  for (const line of lines) {
    const path = line.slice(3);
    if (path.startsWith(base + collection + "/")) changes.articles++;
    else if (path.startsWith(base + "public/") || path.startsWith(base + "static/")) changes.assets++;
    else if (path.startsWith(base)) changes.site++;
    else changes.other++;
  }
  return changes;
}

export async function inspectSource(site, rows, guard, signal) {
  if (!guard) return;
  const { root, branch, upstream } = guard;
  const summary = { expected: branch, remote: upstream ? "github" : "cached", blocked: true };
  const run = args => git(root, args, { signal });
  try {
    const selected = realpathSync.native(site.dir);
    if (!lstatSync(root).isDirectory() || realpathSync.native(root) !== root ||
        (selected !== root && dirname(selected) !== root) ||
        realpathSync.native(await run(["rev-parse", "--show-toplevel"])) !== root) throw Error();
    // Avoid running repository-defined clean filters while inspecting files.
    const config = await run(["config", "--includes", "--name-only", "--list"]);
    if (/^filter\..+\.(?:clean|process)$/mi.test(config)) throw Error();
    const base = selected === root ? "" : relative(root, selected).split(sep).join("/") + "/";
    const prefix = base + site.collection + "/";
    const configPath = base + settingsPath;
    // These are independent, read-only Git queries. Join all of them before
    // the upstream comparison or letting the caller dispose of the checkout.
    const reads = await Promise.allSettled([
      run(["rev-parse", "--verify", "HEAD"]),
      run(["branch", "--show-current"]),
      run(["status", "--porcelain=v1", "-z", "--no-renames", "-uall", "--ignore-submodules=all"]),
      run(["ls-files", "-z", "-v", "--cached", "--", prefix, configPath]),
    ]);
    if (reads.some(result => result.status !== "fulfilled")) throw Error();
    const [head, current, status, index] = reads.map(result => result.value);
    if (!oid.test(head)) throw Error();
    const entries = status.split("\0").filter(Boolean);
    const indexed = index.split("\0").filter(Boolean);
    // Skip-worktree and assume-unchanged can hide edits from git status.
    if (indexed.some(entry => !entry.startsWith("H "))) throw Error();
    const tracked = new Set(indexed.map(entry => entry.slice(2)));
    if (existsSync(join(selected, settingsPath)) !== tracked.has(configPath)) throw Error();
    const untracked = rows.filter(row => !tracked.has(prefix + row.path)).length;
    Object.assign(summary, { head, branch: current, changes: tally(entries, base, site.collection),
      changed: entries.length, untracked });
    let comparison;
    if (upstream) {
      signal?.throwIfAborted();
      try { comparison = await upstream(signal); }
      catch { signal?.throwIfAborted(); return { ...summary, state: "unavailable" }; }
    } else {
      // A local tracking ref is only the last observation, never live evidence.
      try { comparison = await run(["rev-parse", "--verify", "refs/remotes/origin/" + branch]); }
      catch { signal?.throwIfAborted(); }
    }
    if (!oid.test(comparison)) comparison = undefined;
    const state = current !== branch ? "branch" : entries.length || untracked ? "dirty" :
      !comparison ? "unavailable" : comparison !== head ? "diverged" : upstream ? "synced" : "cached";
    return { ...summary, comparison, state, blocked: state !== "synced" };
  } catch {
    signal?.throwIfAborted();
    return { ...summary, state: "unreadable" };
  }
}

// Only the digest crosses the two checks surrounding upload; the report stays
// in the local preview. A new, clean commit still invalidates an older approval.
export function approvalInput(content, source) {
  return digest(JSON.stringify([content, source?.head, source?.branch, source?.comparison]));
}
