import { isScalar, isSeq, parseDocument } from "yaml";
import type { Invoke, Site } from "./index";
import { currentSite } from "./siteIdentity";

export type TagChange = {
  path: string;
  expected: string;
  text: string;
  before: string[];
  after: string[];
};

export function validTag(alias: string, target: string) {
  return !!alias && !!target && alias !== target && !/[，,\p{Cc}]/u.test(target) && target === target.trim();
}

// Only literal YAML values are editable. Never reserialize unrelated front matter.
export function replaceTag(expected: string, alias: string, target: string) {
  const parts = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)^(---[ \t]*(?:\r?\n|$))/m.exec(expected);
  if (parts?.index !== 0 || !validTag(alias, target)) return;
  const doc = parseDocument(parts[2]);
  const tags = doc.get("tags", true);
  if (doc.errors.length || doc.warnings.length || !(isSeq(tags) || isScalar(tags)) ||
      !tags.range || tags.anchor || tags.tag) return;
  const values = isSeq(tags) ? tags.items : [tags];
  const before: string[] = [];
  const spans: [number, number][] = [];
  for (const node of values) {
    if (!isScalar(node) || typeof node.value !== "string" || node.tag || node.anchor || !node.range ||
        node.type === "BLOCK_FOLDED" || node.type === "BLOCK_LITERAL") return;
    before.push(node.value);
    if (node.value === alias) spans.push([node.range[0], node.range[1]]);
  }
  if (!spans.length) return;
  const after = before.map(value => value === alias ? target : value)
    .filter((value, index, all) => value !== target || all.indexOf(value) === index);
  let header = parts[2];
  if (after.length !== before.length) {
    // Merging duplicates changes the list structure. Leave annotated lists to the editor.
    const [start, end] = tags.range;
    const list = header.slice(start, end);
    if (list.includes("#")) return;
    header = header.slice(0, start) + JSON.stringify(after) + list.slice(list.trimEnd().length) + header.slice(end);
  } else {
    for (const [start, end] of spans.reverse()) {
      header = header.slice(0, start) + JSON.stringify(target) + header.slice(end);
    }
  }
  // Keep the article discoverable within the native catalog's metadata read limit.
  const prefix = parts[1] + header + parts[3];
  if (new TextEncoder().encode(prefix).length > 16 * 1024) return;
  return { expected, text: prefix + expected.slice(parts[0].length), before, after };
}

export async function reviewTags(site: Site, alias: string, target: string, invoke: Invoke) {
  const changes: TagChange[] = [];
  const skipped: string[] = [];
  if (site.root && validTag(alias, target)) {
    if (site.collection && !site.collectionGuard) await currentSite(site, invoke);
    for (const path of site.paths) {
      if (!site.catalog?.[path]?.tags.includes(alias)) continue;
      try {
        const raw = await invoke<string>({ action: "read", site: site.root, path });
        const change = replaceTag(raw, alias, target);
        if (change) {
          changes.push({ path, ...change });
          continue;
        }
      } catch {
        // A removed or unreadable article must never receive an update.
      }
      skipped.push(path);
    }
  }
  return { changes, skipped };
}

export async function applyTags(selected: Site, changes: TagChange[], invoke: Invoke) {
  const updated: TagChange[] = [];
  const site = selected.root;
  if (!site) return { updated, failed: true };
  try {
    if (selected.collection && !selected.collectionGuard) await currentSite(selected, invoke);
    for (const { path, expected } of changes) {
      if (await invoke<string>({ action: "read", site, path }) !== expected) return { updated, failed: true };
    }
    for (const change of changes) {
      const { path, expected, text } = change;
      await invoke({ action: "save", site, path, expected, text });
      updated.push(change);
    }
    return { updated, failed: false };
  } catch {
    return { updated, failed: true };
  }
}
