import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { digest, fail, jsonFile, MiB, writeJson } from "../files.mjs";
import { folderIdentity } from "../folders.mjs";
import { git } from "../sync.mjs";
import { settingsRepository } from "./github-settings.mjs";
import { articleReferences, referenceReport } from "./article-references.mjs";
import { parseSettings, serialize, settingsPath } from "./rules.mjs";

const client = fileURLToPath(new URL("./settings-client.mjs", import.meta.url));
const changed = () => fail("blog_settings_changed");
const disabled = () => fail("blog_settings_remote");
const remembered = "settings-base.json";
const hash = value => digest(serialize(value));

function exchange(spec, nested, query) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:GH|GITHUB|NODE|GIT)_/i.test(key)));
  return new Promise((resolve, reject) => {
    const rejectRemote = () => reject(Error("blog_settings_remote"));
    const child = execFile(process.execPath, [client, spec, nested ? "nested" : "direct"], {
      cwd: dirname(process.execPath), timeout: 110000, windowsHide: true, env, maxBuffer: 5 * MiB,
    }, (error, output) => {
      if (error) return rejectRemote();
      try {
        const answer = JSON.parse(output);
        if (answer.error) return reject(Error(answer.error));
        resolve(answer.data);
      } catch { rejectRemote(); }
    });
    child.stdin.on("error", rejectRemote);
    child.stdin.end(JSON.stringify(query));
  });
}

export function settingsBinding(dir, spec) {
  const { repository, id } = settingsRepository(spec);
  const nested = !existsSync(join(dir, ".git"));
  const root = nested ? dirname(dir) : dir;
  if ((nested && basename(dir) !== "astro-site") || !lstatSync(join(root, ".git"), { throwIfNoEntry: false })?.isDirectory())
    disabled();
  const identity = folderIdentity(root);
  const path = (nested ? "astro-site/" : "") + settingsPath;
  return {
    repository, id, path,
    async base() {
      if (!identity || folderIdentity(root) !== identity) disabled();
      try {
        // No filters, hooks or checkouts. A missing baseline can only import.
        const raw = await git(root, ["cat-file", "blob", "HEAD:" + path], { binary: true });
        return hash(parseSettings(raw.toString("utf8").replace(/^\uFEFF/, "")));
      } catch { return null; }
    },
    request(query) { return exchange(spec, nested, query); },
  };
}

export function settingsSync(site, state, inspect, changes, now) {
  const remote = site.settingsRemote;
  let pending;
  function invalidate() { pending = undefined; }
  if (!remote) return { invalidate, review: disabled, send: disabled, remember() {} };
  const info = { repository: remote.repository, id: remote.id, path: remote.path };
  function remember(value) {
    if (pending?.remoteHash === hash(value)) writeJson(site.data, remembered, { ...info, hash: pending.remoteHash });
  }
  async function review({ expected }) {
    invalidate();
    if (!expected) changed();
    const local = await state(expected);
    const references = articleReferences(site, local);
    const { value, head, hash: remoteHash, states } = await remote.request({ action: "read",
      articles: references.articles, aliasHash: local.aliases.normalized });
    if (hash(value) !== remoteHash) disabled();
    const { guard } = articleReferences(site, await state(expected));
    if (guard !== references.guard) changed();
    const health = inspect(site, local.source, local.value, local.context);
    const articleCheck = referenceReport(references, states, health);
    const sections = changes(value, local.value);
    const record = jsonFile(site.data, remembered, null);
    const base = record && Object.entries(info).every(([k, v]) => v === record[k]) ? record.hash : await remote.base();
    const matching = !sections.length;
    const conflict = !matching && base !== remoteHash;
    const confirmationId = !matching && !conflict && !health.errors.length ? randomUUID() : undefined;
    pending = { expected, guard, head, remoteHash, confirmationId, expires: now() + 600000 };
    if (matching) remember(local.value);
    return { ...info, head, value, health, sections, conflict, confirmationId, articleCheck };
  }
  async function send({ expected, approved, confirmationId }) {
    const chosen = pending;
    invalidate();
    if (!confirmationId || confirmationId !== chosen?.confirmationId || !expected || chosen.expected !== expected ||
        chosen.expires <= now() || approved !== true) changed();
    const local = await state(expected);
    const { guard, articles } = articleReferences(site, local);
    if (guard !== chosen.guard || inspect(site, local.source, local.value, local.context).errors.length) changed();
    const result = await remote.request({ action: "update", hash: chosen.remoteHash, head: chosen.head,
      articles, aliasHash: local.aliases.normalized, text: serialize(local.value) });
    if (result.hash !== hash(local.value)) changed();
    writeJson(site.data, remembered, { ...info, hash: result.hash });
    return { head: result.head };
  }
  return { info, invalidate, review, send, remember };
}
