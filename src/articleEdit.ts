import { blankArticle, readArticle, writeArticle, type Article, type Framework } from "./article";
import { formatTerms, parseTerms } from "./articleTerms";

export type BlogEdit = {
  path: string;
  original: string | null;
  article: Article;
  categories: string;
  tags: string;
  urlSlug: string;
};

export function editor(path: string, original: string | null, framework: Framework): BlogEdit {
  const { article, urlSlug } =
    original === null
      ? { article: blankArticle(framework), urlSlug: "" }
      : readArticle(original, path, framework);
  return {
    path,
    article,
    original,
    urlSlug,
    categories: formatTerms(article.category),
    tags: formatTerms(article.tags),
  };
}

export function articleSnapshot(edit: BlogEdit, framework: Framework, target: "save" | "preview") {
  const article = {
    ...edit.article,
    category: parseTerms(edit.categories, edit.article.category),
    tags: parseTerms(edit.tags, edit.article.tags),
    draft: target === "preview" ? false : edit.article.draft,
  };
  if (edit.original === null && !/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(article.slug))
    throw new Error("Use a filename-safe slug");
  const path = edit.original === null ? `${article.slug}.md` : edit.path;
  return { path, text: writeArticle(edit.original, path, article, framework), expected: edit.original };
}
