import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWrite, digest, directory, fail, fingerprint, resolveFile } from "../files.mjs";
import { folderIdentity } from "../folders.mjs";
import { catalog, limited, localStats, settings, siteOrigin, tagAliases, templates } from "./catalog.mjs";
import { liveChecks, liveStats, liveWeekly } from "./live-checks.mjs";
import { inspectSite } from "./health.mjs";
import { settingsSync } from "./settings-sync.mjs";
import { maxSettings, parseSettings, serialize, settingsPath } from "./rules.mjs";

const changed = () => fail("blog_settings_changed");
const lifetime = 10 * 60 * 1000;
const keep = 10;

function revisions(site) {
  const root = join(site.data, "site-history");
  const items = [];
  if (existsSync(root)) {
    if (!lstatSync(root).isDirectory()) fail("blog_invalid_path");
    for (const name of readdirSync(root).sort().reverse()) {
      const match = /^(\d{13})-([0-9a-f]{64})\.json$/.exec(name);
      if (!match) continue;
      items.push({ id: name, at: new Date(Number(match[1])).toISOString(), hash: match[2] });
    }
  }
  function read(id) {
    const item = items.slice(0, keep).find(entry => entry.id === id);
    if (!item) changed();
    const raw = limited(root, item.id, maxSettings);
    if (digest(raw) !== item.hash) changed();
    return parseSettings(raw.toString("utf8").replace(/^\uFEFF/, ""));
  }
  function remember(raw) {
    directory(root);
    const hash = digest(raw);
    if (items[0]?.hash !== hash)
      writeFileSync(join(root, Date.now() + "-" + hash + ".json"), raw, { flag: "wx", mode: 0o600 });
    // Only trim our own hash-verified revisions. Keep unrelated files intact.
    for (const item of items.slice(items[0]?.hash === hash ? keep : keep - 1)) {
      const name = resolveFile(root, item.id);
      if (lstatSync(name).size <= maxSettings && digest(readFileSync(name)) === item.hash) unlinkSync(name);
    }
  }
  return { read, remember, items: items.slice(0, keep) };
}

function changes(before, after) {
  const fields = [];
  for (const section of ["placements", "topics", "columns", "categories", "tags", "pages", "menu", "seo"]) {
    if (JSON.stringify(before[section]) !== JSON.stringify(after[section])) fields.push(section);
  }
  return fields;
}

export function siteManager(site, now = Date.now) {
  const identity = folderIdentity(site.dir);
  let pending;
  const sync = settingsSync(site, state, inspectSite, changes, now);

  function current(expected) {
    if (!identity || identity !== folderIdentity(site.dir)) changed();
    const found = settings(site);
    if (!found) fail("blog_settings_adapter");
    if (expected !== undefined && found.hash !== expected) changed();
    return found;
  }
  function invalidate() { pending = null; sync.invalidate(); }
  async function state(expected) {
    const source = await catalog(site);
    const { value, hash } = current(expected);
    const context = { origin: siteOrigin(site.dir), builtins: templates(site.dir), original: value };
    const aliases = tagAliases(site.dir);
    const guard = fingerprint([hash, aliases.hash, source.posts, source.issues, Array.from(source.covers), context.origin, context.builtins]);
    return { source, context, value, hash, guard, aliases };
  }
  async function describe() {
    const { source, context, value, hash, aliases } = await state();
    const { posts, excluded } = source;
    return { value, hash, origin: context.origin, builtins: context.builtins, posts, excluded, remote: sync.info,
      tagAliases: aliases.groups?.map(({ name, slug }) => ({ name, slug })),
      stats: localStats(site.dir, posts), canReadLive: !!site.liveOrigin && site.liveOrigin === context.origin,
      history: revisions(site).items, health: inspectSite(site, source, value, context) };
  }
  async function review({ expected, text }) {
    pending = null;
    if (!expected) changed();
    const proposed = parseSettings(text);
    const { source, context, value, guard } = await state(expected);
    const health = inspectSite(site, source, proposed, context);
    const sections = changes(value, proposed);
    if (health.errors.length || !sections.length) return { health, sections };
    const confirmationId = randomUUID();
    pending = { expected, guard, proposed, confirmationId, expires: now() + lifetime };
    return { health, sections, confirmationId };
  }
  async function save({ confirmationId, approved, expected }) {
    const selected = pending;
    pending = null;
    if (!selected || selected.confirmationId !== confirmationId || selected.expected !== expected ||
        selected.expires <= now() || approved !== true) changed();
    const { guard, source, context } = await state(expected);
    if (guard !== selected.guard || inspectSite(site, source, selected.proposed, context).errors.length) changed();
    // One writer at a time across local workspaces, then a final re-read. A
    // partial write or a modified file cannot be accepted as the reviewed one.
    const path = resolveFile(site.dir, settingsPath);
    const lock = join(dirname(path), ".studio-site.lock");
    try { writeFileSync(lock, selected.confirmationId, { mode: 0o600, flag: "wx" }); }
    catch { fail("blog_settings_busy"); }
    try {
      const raw = limited(site.dir, settingsPath, maxSettings);
      if (digest(raw) !== selected.expected) changed();
      revisions(site).remember(raw);
      if (current(expected).hash !== expected || selected.expires <= now()) changed();
      atomicWrite(path, serialize(selected.proposed));
      sync.remember(selected.proposed);
      sync.invalidate();
    } finally {
      if (lstatSync(lock, { throwIfNoEntry: false })?.isFile() && readFileSync(lock, "utf8") === selected.confirmationId)
        unlinkSync(lock);
    }
    return describe();
  }
  function summary() {
    try {
      const file = settings(site);
      if (!file) return {};
      const { hero, pinned, featured } = file.value.placements;
      return { siteSettings: true, homepagePicks: false, managedPins: pinned, managedPicks: [...new Set([hero, ...featured].filter(Boolean))] };
    } catch {
      // An invalid settings file is recoverable without disabling article editing.
      return { siteSettings: true, homepagePicks: false, managedPicks: [] };
    }
  }
  return {
    summary, describe, review, save, invalidate,
    remoteReview(message) { invalidate(); return sync.review(message); },
    remoteSend(message) { pending = null; return sync.send(message); },
    async stats() { const { source } = await state(); return liveStats(site, source.posts); },
    async weekly() { const { source } = await state(); return liveWeekly(site, source.posts); },
    async liveChecks() { const { source } = await state(); return liveChecks(site, source.posts); },
    revision({ path, expected }) {
      if (!expected) changed();
      current(expected);
      return revisions(site).read(path);
    },
  };
}
