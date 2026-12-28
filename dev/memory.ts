import type { Invoke } from "../src";
import { readArticle } from "../src/article";
import welcome from "./welcome.md?raw";

export function memorySite(): Invoke {
  const files = new Map([["welcome.md", welcome]]);
  const run = async (request: Parameters<Invoke>[0]) => {
    const { action, path, text, expected } = request;
    if (action === "list" || action === "choose") {
      const catalog = Object.fromEntries(Array.from(files, ([name, raw]) => {
        const { article, urlSlug, customUrl, offline } = readArticle(raw, name, "astro");
        return [name, { ...article, urlSlug, customUrl, offline, categories: article.category }];
      }));
      return { root: "memory-site", framework: "astro", paths: [...files.keys()], catalog,
        changedPaths: [], homepagePicks: false, pendingPush: false, imageUsage: false };
    }
    if (action === "listSchedules" || action === "listLocalPublications") return [];
    if (request.site !== "memory-site") throw Error("blog_site_changed");
    if (action === "read" && path && files.has(path)) return files.get(path);
    if (action === "save" && path && typeof text === "string") {
      if ((files.get(path) ?? null) !== expected) throw Error("blog_file_changed");
      files.set(path, text);
      return text;
    }
    throw Error("This action requires Studio.");
  };
  return run as Invoke;
}
