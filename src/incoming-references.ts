import { readArticle } from "./article";
import { articlePages, destination, inspect } from "./articleLinks";
import type { Invoke, Site } from "./index";
import { articleTarget, normalizeRoute } from "./permalinks";
import { currentSite } from "./siteIdentity";

type Change = { file: string; line: number; offset: number; before: string; after: string; start: number };
type Candidate = Change & { page: string };
export type Review = {
  path: string;
  proposed: string;
  changes: Change[];
  originals: Map<string, string>;
  unreadable: string[];
  collision: boolean;
};

export function validRoute(path: string) {
  return /^\/[\p{L}\p{M}\p{N}._~/-]+$/u.test(path) && !path.includes("//") &&
    !path.split("/").some(part => part === "." || part === "..");
}

function references(file: string, text: string, site: Site, proposed: string) {
  const framework = site.framework ?? "astro";
  const { body } = readArticle(text, file, framework).article;
  const plain = body.replace(/\r\n?/g, "\n");
  const result: Candidate[] = [];
  const { links } = inspect(plain, framework);
  let cursor = 0;
  let line = 1;
  let offset = text.length - body.length;
  for (const link of links) {
    const prefix = plain.slice(cursor, link.start);
    line += prefix.split("\n").length - 1;
    cursor = link.start;
    // Editor offsets use LF. File writes preserve CRLF, BOM and all other bytes.
    let consumed = 0;
    while (consumed < prefix.length) {
      if (text.startsWith("\r\n", offset)) offset++;
      offset++;
      consumed++;
    }
    const oldPath = link.href.split(/[?#]/, 1)[0];
    if (!oldPath) continue;
    let page: string | undefined;
    try {
      page = destination(link.href, file)?.page;
    } catch {
      continue;
    }
    if (!page || oldPath === proposed) continue;
    const raw = plain.slice(link.start, link.end);
    const open = /^\[[^\]\n]*\]\([ \t]*<?/.exec(raw);
    const start = open ? offset + open[0].length : -1;
    // Reference definitions and escaped or multi-line destinations need manual review.
    const exact = open && !raw.includes("\n") && text.startsWith(raw, offset) &&
      raw.startsWith(link.href, open[0].length) && /^[>\s)]/.test(raw.slice(open[0].length + link.href.length));
    result.push({
      file, page, line, offset, start: exact ? start : -1,
      before: link.href, after: proposed + link.href.slice(oldPath.length),
    });
  }
  return result;
}

export async function reviewIncoming(site: Site, path: string, original: string, proposed: string, invoke: Invoke) {
  const current = await currentSite(site, invoke);
  if (!validRoute(proposed) || !site.root || !current.paths.includes(path)) throw Error("blog_site_changed");
  const { pages, register, collection } = articlePages(current);
  const originals = new Map<string, string>();
  const unreadable: string[] = [];
  const candidates: Candidate[] = [];
  for (const file of new Set(current.paths)) {
    try {
      const text = await invoke<string>({ action: "read", site: site.root, path: file });
      if (file === path && text !== original) throw Error("blog_file_changed");
      // A draft or offline file can still own the address being considered.
      const route = articleTarget(file, text, current.framework ?? "astro", collection, "all");
      if (route) register(route.url, file);
      if (file === path) continue;
      const found = references(file, text, current, proposed);
      if (found.length) originals.set(file, text);
      for (const item of found) candidates.push(item);
    } catch {
      if (file === path) throw Error("blog_file_changed");
      unreadable.push(file);
    }
  }
  const changes: Change[] = [];
  for (const item of candidates) {
    const matches = pages.get(item.page);
    if (!matches?.has(path)) continue;
    if (matches.size !== 1) item.start = -1;
    changes.push(item);
  }
  const next = normalizeRoute(proposed).slice(1);
  const collision = [...(pages.get(next) ?? [])].some(file => file !== path);
  return { path, proposed, changes, originals, unreadable, collision };
}

export async function applyIncoming(site: Site, original: string, review: Review, selected: Set<number>, invoke: Invoke) {
  const updated: string[] = [];
  if (!site.root || review.collision || review.unreadable.length || !selected.size) return { updated, stale: true };
  try {
    const fresh = await reviewIncoming(site, review.path, original, review.proposed, invoke);
    if (fresh.collision || fresh.unreadable.length) throw Error("blog_site_changed");
    const files = new Map<string, Change[]>();
    for (const index of selected) {
      const item = review.changes[index];
      if (!item || item.start < 0 || fresh.originals.get(item.file) !== review.originals.get(item.file) ||
        !fresh.changes.some(next => next.file === item.file && next.start === item.start &&
          next.before === item.before && next.after === item.after)) throw Error("blog_file_changed");
      const edits = files.get(item.file) ?? [];
      edits.push(item);
      files.set(item.file, edits);
    }
    for (const [file, edits] of files) {
      const expected = review.originals.get(file);
      if (!expected) throw Error("blog_file_changed");
      let text = expected;
      for (const { start, before, after } of edits.sort((a, b) => b.start - a.start)) {
        if (!text.startsWith(before, start)) throw Error("blog_file_changed");
        text = text.slice(0, start) + after + text.slice(start + before.length);
      }
      await invoke({ action: "save", site: site.root, path: file, expected, text });
      updated.push(file);
    }
    return { updated, stale: false };
  } catch {
    return { updated, stale: true };
  }
}
