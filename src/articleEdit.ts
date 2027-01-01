import { blankArticle, readArticle, writeArticle, type Article, type Framework } from "./article";
import { formatTerms, parseTerms } from "./articleTerms";

export type BlogEdit = {
  path: string;
  original: string | null;
  article: Article;
  categories: string;
  tags: string;
  urlSlug: string;
  customUrl?: string | null;
};

export function editor(path: string, original: string | null, framework: Framework): BlogEdit {
  const { article, urlSlug, customUrl } =
    original === null
      ? { article: blankArticle(framework), urlSlug: "", customUrl: null }
      : readArticle(original, path, framework);
  return {
    path,
    article,
    original,
    urlSlug,
    customUrl,
    categories: formatTerms(article.category),
    tags: formatTerms(article.tags),
  };
}

function safeSlug(slug: string) {
  return /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(slug) &&
    !/^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/i.test(slug);
}

export type DraftTarget = { copySlug: string; topLevel?: boolean };
export const draftNameConflict = "A file with this name already exists. Choose another draft slug.";

export function draftCopyPath(edit: BlogEdit, framework: Framework, { copySlug: slug, topLevel }: DraftTarget) {
  if (edit.original === null || !safeSlug(slug)) return null;
  const suffix = framework === "hugo" ? /(?:\.[a-z]{2}(?:-[a-z0-9]{2,8})*)?\.md$/i : /\.mdx?$/i;
  const extension = edit.path.match(suffix)?.[0];
  if (!extension) return null;
  const folder = topLevel ? "" : edit.path.slice(0, edit.path.lastIndexOf("/") + 1);
  const path = folder + slug + extension;
  const key = (name: string) => name.normalize("NFC").toLowerCase();
  if (key(path) === key(edit.path) || key(slug) === key(edit.article.slug) || key(slug) === key(edit.urlSlug))
    return null;
  return path;
}

export function articleSnapshot(edit: BlogEdit, framework: Framework, target: "save" | "preview" | "publish" | "unpublish" | DraftTarget) {
  const copy = typeof target === "object";
  const article = {
    ...edit.article,
    category: parseTerms(edit.categories, edit.article.category),
    tags: parseTerms(edit.tags, edit.article.tags),
    slug: copy ? target.copySlug : edit.article.slug,
    draft: copy || target === "unpublish" || (target === "save" && edit.article.draft),
  };
  if (copy) {
    const path = draftCopyPath(edit, framework, target);
    if (!path) throw Error("Choose a different filename-safe draft slug.");
    return { path, text: writeArticle(edit.original, edit.path, article, framework, "draftCopy"), expected: null };
  }
  if (edit.original === null && !safeSlug(article.slug))
    throw new Error("Use a filename-safe slug");
  const path = edit.original === null ? `${article.slug}.md` : edit.path;
  return { path, text: writeArticle(edit.original, path, article, framework), expected: edit.original };
}
