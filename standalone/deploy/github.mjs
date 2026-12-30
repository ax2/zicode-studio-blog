import { digest, fail, MiB } from "../files.mjs";
import { compress, decompress } from "./compression.mjs";
import { githubApi, githubReceipts, githubRepository, parseJson } from "./github-api.mjs";
import { isDigest, validateManifest } from "./manifest.mjs";

const blockSize = 12 * MiB;
export const maxIndex = 24 * MiB;
const invalid = () => fail("blog_deploy_invalid");
function oid(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{40}$/.test(value)) invalid();
  return value;
}
const versionName = id => "version-" + id + ".json";
const blockName = sha => "block-" + sha;
const json = value => Buffer.from(JSON.stringify(value));

// Do not issue a GitHub mutation per asset. Coalesce adjacent bytes into
// bounded, opaque Git blobs. No ZIP, archive extraction, source Git clone or
// working tree. SHA-256 in the approved manifest authenticates the final bytes.
async function pack(pending, load, completed, upload, signal, compressBlocks) {
  const parts = new Map();
  let chunks = [], queue = [], size = 0;
  async function flush() {
    if (!size) return;
    const raw = Buffer.concat(chunks, size);
    const encoded = compressBlocks && size >= 4096 ? compress(raw) : null;
    const compact = encoded && encoded.length < size * 0.9;
    const sha = await upload(compact ? encoded : raw);
    for (const [key, offset, length] of queue) {
      const range = [sha, offset, length];
      if (compact) range.push(size);
      parts.get(key).push(range);
    }
    chunks = [];
    queue = [];
    size = 0;
  }
  for (const file of pending) {
    signal.throwIfAborted();
    const bytes = await load(file);
    parts.set(file.sha256, []);
    for (let start = 0; start < bytes.length;) {
      const length = Math.min(blockSize - size, bytes.length - start);
      chunks.push(bytes.subarray(start, start + length));
      queue.push([file.sha256, size, length]);
      start += length;
      size += length;
      if (size === blockSize) await flush();
    }
    completed();
  }
  await flush();
  return parts;
}

// Both a live pull and the first installation authenticate the same file bytes.
export function decodeIndex(config, raw, id, contains) {
  const record = parseJson(raw);
  const bytes = json(record.manifest);
  if (![1, 2].includes(record.format) || digest(bytes) !== id || !Array.isArray(record.parts)) invalid();
  validateManifest(record.manifest, config.channel, config.exclude);
  if (record.parts.length !== record.manifest.files.length) invalid();
  const parts = new Map();
  record.manifest.files.forEach((file, index) => {
    const ranges = record.parts[index];
    if (!Array.isArray(ranges) || ranges.length > 10) invalid();
    let length = 0;
    for (const range of ranges) {
      // v2 can reuse v1 blocks. A fourth field declares the exact
      // uncompressed block length. Offsets always refer to plain bytes.
      if (!Array.isArray(range) || (range.length !== 3 && !(record.format === 2 && range.length === 4))) invalid();
      const [key, start, size, expanded = blockSize] = range;
      if (!Number.isSafeInteger(expanded) || expanded < 1 || expanded > blockSize) invalid();
      if (!contains(oid(key)) || !Number.isSafeInteger(start) || start < 0 ||
          !Number.isSafeInteger(size) || size <= 0 || start + size > expanded) invalid();
      length += size;
    }
    if (length !== file.bytes) invalid();
    parts.set(file.sha256, ranges);
  });
  return { bytes, parts };
}

export function blockReader(blocks, part, blob) {
  return async (key, max, signal) => {
    const ranges = part(key);
    if (!ranges) invalid();
    const result = [];
    let length = 0;
    for (const [sha, offset, size, expanded] of ranges) {
      length += size;
      if (length > max) invalid();
      const cacheKey = expanded ? sha + ":" + expanded : sha;
      if (!blocks.has(cacheKey)) {
        // Share downloads across the receiver's workers. Do not cache failed requests.
        if (blocks.size >= 3) blocks.delete(blocks.keys().next().value);
        const promise = blob(sha, blockSize, signal).then(raw => {
          if (!expanded) return raw;
          const bytes = decompress(raw, expanded, "blog_deploy_invalid");
          if (bytes.length !== expanded) invalid();
          return bytes;
        });
        blocks.set(cacheKey, promise);
        promise.catch(() => { if (blocks.get(cacheKey) === promise) blocks.delete(cacheKey); });
      }
      const bytes = await blocks.get(cacheKey);
      if (offset + size > bytes.length) invalid();
      result.push(bytes.subarray(offset, offset + size));
    }
    if (length !== max) invalid();
    return { bytes: Buffer.concat(result) };
  };
}

export function githubStorage(config, transport) {
  const { channel, role, repositoryId } = config;
  const repository = githubRepository(config.repository);
  if (!["publisher", "receiver"].includes(role) || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(channel) ||
      (repositoryId != null && (!Number.isSafeInteger(repositoryId) || repositoryId <= 0))) fail("blog_deploy_config");
  const api = githubApi(config, transport);
  const receipts = githubReceipts(api, channel);
  const branch = "studio-blog-" + channel;
  const ref = "heads/" + branch;
  const blocks = new Map();
  let tip, pinned = repositoryId;
  async function privateRepo(signal) {
    const repo = await api("", signal);
    if (repo.private !== true || repo.visibility !== "private" || repo.archived || repo.disabled || repo.fork ||
        repo.full_name?.toLowerCase() !== repository.toLowerCase() || repo.default_branch === branch ||
        !Number.isSafeInteger(repo.id) || (pinned != null && repo.id !== pinned)) fail("blog_deploy_private");
    pinned = repo.id;
    return repo;
  }

  async function readiness(signal) {
    const { default_branch: branch } = await privateRepo(signal);
    if (typeof branch !== "string" || !branch || branch.split("/").some(part => !part || part.startsWith(".")))
      fail("blog_deploy_default");
    const path = branch.split("/").map(encodeURIComponent).join("/");
    const head = await api("/git/ref/heads/" + path, signal, { missing: true, conflict: true });
    if (head?.ref !== "refs/heads/" + branch || head.object?.type !== "commit") fail("blog_deploy_default");
    oid(head.object.sha);
    const deployments = await api("/deployments?per_page=1", signal);
    if (!Array.isArray(deployments)) invalid();
    return { repositoryId: pinned, contentsReadable: true, deploymentsReadable: true };
  }
  async function blob(sha, max, signal) {
    return api("/git/blobs/" + oid(sha), signal, { raw: true, max });
  }
  async function upload(bytes, signal) {
    const result = await api("/git/blobs", signal, {
      method: "POST", data: { encoding: "base64", content: bytes.toString("base64") },
    });
    return oid(result.sha);
  }
  async function readHead(max, signal) {
    await privateRepo(signal);
    const current = await api("/git/ref/" + ref, signal, { missing: true });
    if (!current) {
      if (tip) invalid();
      return null;
    }
    if (current.ref !== "refs/" + ref || current.object?.type !== "commit") invalid();
    const sha = oid(current.object.sha);
    if (tip?.sha !== sha) {
      blocks.clear();
      const commit = await api("/git/commits/" + sha, signal);
      if (commit.sha !== sha) invalid();
      const tree = await api("/git/trees/" + oid(commit.tree?.sha), signal, { max: 24 * MiB });
      if (!Array.isArray(tree.tree) || tree.truncated || tree.sha !== commit.tree.sha) invalid();
      const entries = new Map();
      for (const item of tree.tree) {
        if (item.mode !== "100644" || item.type !== "blob" || entries.has(item.path) ||
            !/^(?:channel\.json|version-[a-f0-9]{64}\.json|block-[a-f0-9]{40})$/.test(item.path)) invalid();
        entries.set(item.path, oid(item.sha));
      }
      const bytes = await blob(entries.get("channel.json"), max, signal);
      tip = { sha, entries, bytes, id: digest(bytes), versions: new Map() };
    }
    if (tip.bytes.length > max) invalid();
    return { bytes: tip.bytes, etag: sha };
  }
  async function version(head, id, signal) {
    if (!head || !isDigest(id)) invalid();
    if (head.versions.has(id)) return head.versions.get(id);
    const sha = head.entries.get(versionName(id));
    const { bytes, parts } = decodeIndex(config, await blob(sha, maxIndex, signal), id,
      key => head.entries.get(blockName(key)) === key);
    const value = { sha, bytes, parts };
    head.versions.set(id, value);
    return value;
  }
  const file = blockReader(blocks, key => tip?.active?.get(key), blob);

  async function stage({ base, target, manifest, pending, load, completed }, signal) {
    if (role !== "publisher" || tip?.sha !== base.etag) fail("blog_publish_changed");
    const head = tip;
    const entries = new Map();
    const include = ranges => {
      for (const [sha] of ranges) entries.set(blockName(sha), sha);
    };
    // A rejected instruction still needs both the active site and its rollback.
    // Keep at most those two version indexes and the candidate in the new tip.
    for (const id of new Set([base.current, base.previous])) {
      if (!id) continue;
      const old = await version(head, id, signal);
      entries.set(versionName(id), old.sha);
      for (const ranges of old.parts.values()) include(ranges);
    }
    if (!entries.has(versionName(target))) {
      const reused = head?.versions.get(base.current)?.parts;
      const changed = await pack(pending, load, completed, bytes => upload(bytes, signal), signal,
        config.compressBlocks === true && !!base.current);
      const parts = manifest.files.map(entry => {
        const ranges = reused?.get(entry.sha256) ?? changed.get(entry.sha256);
        if (!ranges) invalid();
        include(ranges);
        return ranges;
      });
      const format = parts.some(ranges => ranges.some(range => range.length === 4)) ? 2 : 1;
      const record = json({ format, manifest, parts });
      if (record.length > maxIndex) fail("blog_deploy_too_large");
      // Git trees can create small UTF-8 blobs inline. Keep large indexes
      // on the binary upload path to bound the JSON tree request.
      entries.set(versionName(target), record.length <= MiB
        ? { content: record.toString("utf8") } : await upload(record, signal));
    }
    return entries;
  }

  async function submit(body, signal, parent, entries) {
    if (role !== "publisher" || !entries) fail("blog_deploy_config");
    if (tip?.sha !== parent) fail("blog_publish_changed");
    await privateRepo(signal);
    // The signed envelope is JSON. Commit it alongside the new index
    // without two separate mutations. The ref update stays last.
    entries.set("channel.json", { content: body.toString("utf8") });
    const tree = Array.from(entries, ([path, value]) => ({
      path, mode: "100644", type: "blob", ...(typeof value === "string" ? { sha: value } : value),
    }));
    const created = await api("/git/trees", signal, { method: "POST", data: { tree } });
    const commit = await api("/git/commits", signal, { method: "POST", data: {
      message: "Studio Blog " + channel + " " + digest(body).slice(0, 12),
      tree: oid(created.sha), parents: parent ? [oid(parent)] : [],
    } });
    const sha = oid(commit.sha);
    // A sibling commit cannot fast-forward the branch. Never force push.
    let result;
    try {
      result = parent
        ? await api("/git/refs/" + ref, signal, { method: "PATCH", data: { sha, force: false }, conflict: true })
        : await api("/git/refs", signal, { method: "POST", data: { sha, ref: "refs/" + ref }, conflict: true });
    } catch (error) {
      // Only the ref update can make this commit visible to the receiver.
      if (["blog_deploy_network", "blog_deploy_invalid", "blog_pull_mismatch"].includes(error.message))
        fail("blog_deploy_uncertain");
      throw error;
    }
    if (!result) return null;
    if (result.object?.sha !== sha || result.ref !== "refs/" + ref) fail("blog_deploy_uncertain");
    return true;
  }
  return {
    stage,
    readiness,
    releaseBuffers: () => blocks.clear(),
    async checkConditions(signal) {
      if (role !== "publisher") fail("blog_deploy_config");
      // Verify Contents and Deployments read access even on the first release.
      await readiness(signal);
    },
    async read(key, max, signal) {
      if (key === "channel.json") return readHead(max, signal);
      if (!tip) invalid();
      if (key === "receipts/" + tip.id) return receipts.read(tip.sha, max, signal);
      if (key.startsWith("manifests/")) {
        const value = await version(tip, key.slice("manifests/".length), signal);
        if (value.bytes.length > max) invalid();
        tip.active = value.parts;
        return { bytes: value.bytes };
      }
      if (key.startsWith("blobs/")) return file(key.slice("blobs/".length), max, signal);
      invalid();
    },
    async write(key, body, signal, parent, prepared) {
      if (key === "channel.json") return submit(body, signal, parent, prepared);
      if (role !== "receiver" || !tip || key !== "receipts/" + tip.id) fail("blog_deploy_config");
      await privateRepo(signal);
      return receipts.write(tip.sha, body, signal);
    },
  };
}
