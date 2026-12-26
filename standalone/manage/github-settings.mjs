import { digest, fail, MiB } from "../files.mjs";
import { githubRepository } from "../deploy/github-api.mjs";
import { maxSettings, parseSettings, parseTagAliases, maxTagAliases, serialize, settingsPath, tagAliasesPath } from "./rules.mjs";

const oid = /^[0-9a-f]{40}$/;
const invalid = () => fail("blog_settings_remote");
const changed = () => fail("blog_settings_changed");
const ref = "refs/heads/main";

export function settingsRepository(spec) {
  const match = typeof spec === "string" && /^([1-9]\d*):(.+)$/.exec(spec);
  if (!match || !Number.isSafeInteger(Number(match[1]))) invalid();
  return { repository: githubRepository(match[2]), id: Number(match[1]) };
}

// Work only on immutable objects until the final non-forced reference update.
// No other local file, Git index, user remote or uncommitted article participates.
export async function settingsRequest(spec, nested, request, api, signal) {
  const { id, repository } = settingsRepository(spec);
  const path = (nested ? "astro-site/" : "") + settingsPath;
  const call = (path, options) => api(path, signal, options);
  async function head() {
    const info = await call("");
    if (info.id !== id || info.full_name?.toLowerCase() !== repository.toLowerCase() ||
        info.default_branch !== "main" || info.private !== true || info.disabled || info.archived) invalid();
    const current = await call("/git/ref/heads/main");
    if (current.ref !== ref || current.object?.type !== "commit" || !oid.test(current.object.sha)) invalid();
    return current.object.sha;
  }
  async function file(commit) {
    const entry = await call("/git/commits/" + commit);
    if (entry.sha !== commit || !oid.test(entry.tree?.sha)) invalid();
    const tree = entry.tree.sha;
    // Read the exact Git object. The Contents API can follow symbolic links.
    let next = tree;
    for (const part of path.split("/")) {
      const listing = await call("/git/trees/" + next, { max: 4 * MiB });
      if (listing.truncated || listing.sha !== next || !Array.isArray(listing.tree)) invalid();
      const item = listing.tree.find(record => record.path === part);
      if (!oid.test(item?.sha)) invalid();
      if (part === "studio-site.json") {
        if (item.type !== "blob" || item.mode !== "100644" || !Number.isSafeInteger(item.size) || item.size > maxSettings) invalid();
        // An unchanged configuration can produce a different public catalog if
        // the site's alias table changed. Only read its sibling; never write it.
        const aliases = listing.tree.find(entry => entry.path === tagAliasesPath.split("/").at(-1));
        let aliasHash;
        if (aliases) {
          if (!oid.test(aliases.sha) || aliases.type !== "blob" || aliases.mode !== "100644" ||
              !Number.isSafeInteger(aliases.size) || aliases.size < 0 || aliases.size > maxTagAliases) invalid();
          const raw = await call("/git/blobs/" + aliases.sha, { raw: true, max: maxTagAliases });
          aliasHash = digest(serialize(parseTagAliases(raw)));
        }
        if (aliasHash !== request.aliasHash) fail("blog_settings_alias_mismatch");
      } else if (item.type !== "tree" || item.mode !== "040000") invalid();
      next = item.sha;
    }
    const raw = await call("/git/blobs/" + next, { raw: true, max: maxSettings });
    const value = parseSettings(raw.toString("utf8").replace(/^\uFEFF/, ""));
    return { tree, value, hash: digest(serialize(value)) };
  }

  const current = await head();
  if (request.action === "read") {
    const { value, hash } = await file(current);
    return { value, hash, head: current };
  }
  if (request.action !== "update" || current !== request.head) changed();
  const before = await file(current);
  if (before.hash !== request.hash) changed();
  const content = serialize(parseSettings(request.text));
  const expected = digest(content);
  if (before.hash === expected) changed();
  const created = await call("/git/trees", { method: "POST", data: {
    base_tree: before.tree, tree: [{ path, mode: "100644", type: "blob", content }],
  } });
  if (!oid.test(created.sha) || created.sha === before.tree) invalid();
  const commit = await call("/git/commits", { method: "POST", data: {
    message: "Update reviewed blog site settings", tree: created.sha, parents: [current],
  } });
  if (!oid.test(commit.sha) || commit.tree?.sha !== created.sha || commit.parents?.length !== 1 ||
      commit.parents[0].sha !== current) invalid();
  if (await head() !== current) changed();
  const result = await call("/git/refs/heads/main", { method: "PATCH", conflict: true,
    data: { sha: commit.sha, force: false } });
  if (!result || result.ref !== ref || result.object?.sha !== commit.sha) changed();
  if (await head() !== commit.sha || (await file(commit.sha)).hash !== expected) changed();
  return { head: commit.sha, hash: expected };
}
