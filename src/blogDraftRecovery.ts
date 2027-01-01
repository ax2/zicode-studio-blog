import type { Framework } from "./article";
import type { BlogEdit } from "./articleEdit";
import { formatTerms } from "./articleTerms";
import { isSiteRelative } from "./messages";

export type Backup = {
  key: string;
  raw: string;
  changedAt: number;
  edit: BlogEdit;
};

type DraftStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;
const namespace = "studio.blog.recovery.v1:";

export function draftScope(root: string, framework: Framework) {
  return namespace + JSON.stringify([root, framework]).slice(0, -1) + ",";
}

function prefix(root: string, framework: Framework, path: string) {
  return namespace + JSON.stringify([root, framework, path]) + ":";
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function validEdit(value: unknown, path: string): value is BlogEdit {
  if (typeof value !== "object" || value === null) return false;
  const edit = value as Partial<BlogEdit>;
  const article = edit.article;
  return (
    edit.path === path &&
    (path === "" ? edit.original === null : typeof edit.original === "string") &&
    typeof edit.categories === "string" &&
    typeof edit.tags === "string" &&
    typeof edit.urlSlug === "string" &&
    (edit.customUrl == null || typeof edit.customUrl === "string") &&
    !!article &&
    [article.title, article.description, article.slug, article.pubDate, article.body].every(
      (field) => typeof field === "string",
    ) &&
    typeof article.draft === "boolean" &&
    (article.pinned === undefined || typeof article.pinned === "boolean") &&
    (article.recommended === undefined || typeof article.recommended === "boolean") &&
    (article.heroImage === undefined || typeof article.heroImage === "string") &&
    stringList(article.category) &&
    stringList(article.tags)
  );
}

function* backups(
  root: string,
  framework: Framework,
  storage: DraftStorage,
  collection: string | undefined,
  path?: string,
): Generator<Backup> {
  const scope = path === undefined ? draftScope(root, framework) : prefix(root, framework, path);
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(scope)) continue;
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const saved = JSON.parse(raw);
      const articlePath = path ?? saved?.edit?.path;
      if (typeof articlePath !== "string" || !validEdit(saved?.edit, articlePath) ||
          !Number.isSafeInteger(saved.changedAt) || saved.changedAt < 0 || !Number.isFinite(new Date(saved.changedAt).getTime())) continue;
      const expected = prefix(root, framework, articlePath);
      if (!key.startsWith(expected) || key.length === expected.length) continue;
      // Legacy entries without a collection can still be opened via a known file.
      // Never guess their collection when discovering a path that no longer exists.
      const legacy = path !== undefined && saved.collection === undefined;
      if (!legacy && saved.collection !== collection) continue;
      if (!saved.quotedTerms) {
        const edit = saved.edit;
        if (edit.categories === edit.article.category.join(", ")) edit.categories = formatTerms(edit.article.category);
        if (edit.tags === edit.article.tags.join(", ")) edit.tags = formatTerms(edit.article.tags);
      }
      yield { key, raw, changedAt: saved.changedAt, edit: saved.edit };
    } catch {
      // A damaged recovery entry must not hide other recoverable copies.
    }
  }
}

export function readBlogDraft(
  root: string,
  framework: Framework,
  path: string,
  storage: DraftStorage = localStorage,
  collection?: string,
): Backup | null {
  let latest: Backup | null = null;
  for (const copy of backups(root, framework, storage, collection, path)) {
    if (!latest || copy.changedAt >= latest.changedAt) latest = copy;
  }
  return latest;
}

export function missingBlogDrafts(
  root: string, framework: Framework, paths: string[], collection?: string, storage: DraftStorage = localStorage,
) {
  const present = new Set(paths);
  return [...backups(root, framework, storage, collection)].filter(({ edit: { path } }) => {
    if (!isSiteRelative(path) || present.has(path) || path.split("/").some(part => part.startsWith("."))) return false;
    return framework === "astro" ? /\.mdx?$/.test(path) : path.endsWith(".md") && !/(^|\/)_index\.md$/.test(path);
  }).sort((a, b) => b.changedAt - a.changedAt);
}

export function retireBlogDraft(backup: Backup, storage: DraftStorage = localStorage) {
  // Another window may still be editing the session that offered this copy.
  if (storage.getItem(backup.key) === backup.raw) storage.removeItem(backup.key);
}

export function writeBlogDraft(
  root: string,
  framework: Framework,
  edit: BlogEdit,
  session: string,
  storage: DraftStorage = localStorage,
  collection?: string,
): string {
  const key = prefix(root, framework, edit.path) + session;
  storage.setItem(key, JSON.stringify({ changedAt: Date.now(), quotedTerms: true, collection, edit }));
  return key;
}
