import { Lexer, type Token } from "marked";
import { type Article, type Framework, readArticle } from "./article";
import { normalizeRoute } from "./permalinks";
import type { Invoke, Site } from "./index";

type Link = { href: string; start: number; end: number };
type Problem = "missing" | "anchor" | "draft" | "offline" | "unreadable" | "ambiguous";
export type Finding = Link & { line: number; problem: Problem };

// The editor selection API uses LF and UTF-16 offsets, including on Windows.
export function inspect(body: string, framework: Framework) {
  const links: Link[] = [];
  const anchors = new Set<string>();
  const occurrences = new Map<string, number>();
  function visit(tokens: Token[], offset: number) {
    for (const token of tokens) {
      const start = body.indexOf(token.raw, offset);
      const position = start < 0 ? offset : start;
      if (token.type === "link" && start >= 0) {
        links.push({ href: token.href, start, end: start + token.raw.length });
      } else if (token.type === "heading") {
        const custom = framework === "hugo" && /\s*\{#([^\s}]+)\}\s*$/.exec(token.text);
        const base = token.text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/<[^>]*>/g, "").toLowerCase()
          .replace(framework === "hugo" ? /[^\p{L}\p{M}\p{N}\s-]/gu : /[^\p{L}\p{M}\p{N}\s_-]/gu, "")
          .trim().replace(/\s/g, "-");
        let suffix = occurrences.get(base) ?? 0;
        let slug = base;
        while (anchors.has(slug)) slug = `${base}-${++suffix}`;
        occurrences.set(base, suffix);
        anchors.add(custom ? custom[1] : slug);
      }
      if (token.type === "list") visit(token.items, position);
      else if (token.type === "table") {
        for (const row of [token.header, ...token.rows]) {
          for (const cell of row) offset = visit(cell.tokens, offset);
        }
      } else if (token.type !== "link" && token.type !== "image" && "tokens" in token && token.tokens) {
        offset = visit(token.tokens, position);
      }
      if (start >= 0) offset = start + token.raw.length;
    }
    return offset;
  }
  visit(Lexer.lex(body), 0);
  return { links, anchors };
}

export function destination(href: string, source: string) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return null;
  const hash = href.indexOf("#");
  const rawPath = (hash < 0 ? href : href.slice(0, hash)).split("?")[0];
  const page = rawPath ? normalizeRoute(rawPath, source).slice(1) : source.normalize("NFC");
  if (/\.[^./]+$/.test(page) && !/\.(?:mdx?|html?)$/i.test(page)) return null;
  const fragment = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1));
  return { page, fragment };
}

type OpenArticle = { path: string; slug: string; customUrl?: string | null };

export function articlePages(site: Site, open?: OpenArticle) {
  const framework = site.framework ?? "astro";
  const collection = site.collection?.split("/").at(-1) || (framework === "astro" ? "blog" : "posts");
  const pages = new Map<string, Set<string>>();
  function register(alias: string, path: string) {
    const name = alias.replace(/^\/+|\/+$/g, "").normalize("NFC");
    const entries = pages.get(name) ?? new Set<string>();
    entries.add(path);
    pages.set(name, entries);
  }
  for (const path of new Set(open ? [...site.paths, open.path] : site.paths)) {
    const summary = site.catalog?.[path];
    const slug = path === open?.path ? open.slug : summary?.urlSlug;
    const stem = path.replace(/\.mdx?$/i, "");
    const names = new Set([path, stem, stem.replace(/(^|\/)_?index$/, "")]);
    if (slug) {
      names.add(slug);
      if (!slug.includes("/")) names.add(stem.replace(/[^/]+$/, () => slug));
    }
    for (const name of names) {
      register(name, path);
      register(`${collection}/${name}`, path);
      // Keep inferred HTML aliases for filenames, but never strip the extension
      // from an explicit URL. /story.html and /story/index.html can both exist.
      if (name && name !== path) {
        for (const ext of [".html", ".htm"]) {
          register(name + ext, path);
          register(`${collection}/${name}${ext}`, path);
        }
      }
    }
    // A bulk review registers the fresh on-disk routes itself.
    if (open) {
      const url = path === open.path && open.customUrl !== undefined ? open.customUrl : summary?.customUrl;
      if (url) {
        try {
          register(normalizeRoute(url), path);
        } catch {
          // External or invalid URLs cannot identify a local target.
        }
      }
    }
  }
  return { pages, register, collection };
}

export async function checkArticleLinks(
  site: Site, source: string, article: Article, invoke: Invoke, signal: AbortSignal,
  sourceSlug = article.slug, customUrl?: string | null,
) {
  const framework = site.framework ?? "astro";
  const body = article.body.replace(/\r\n?/g, "\n");
  const { links, anchors } = inspect(body, framework);
  const { pages } = articlePages(site, { path: source, slug: sourceSlug, customUrl });
  const loaded = new Map<string, { draft: boolean; offline: boolean; anchors: Set<string> } | null>();
  loaded.set(source, { draft: false, offline: false, anchors });
  const findings: Finding[] = [];
  let checked = 0;
  let line = 1;
  let cursor = 0;
  for (const link of links) {
    signal.throwIfAborted();
    line += body.slice(cursor, link.start).split("\n").length - 1;
    cursor = link.start;
    const report = (problem: Problem) => findings.push({ ...link, line, problem });
    let target: ReturnType<typeof destination>;
    try {
      target = destination(link.href, source);
    } catch {
      checked++;
      report("missing");
      continue;
    }
    if (!target?.page) continue;
    checked++;
    const entries = pages.get(target.page);
    if (!entries || entries.size > 1) {
      report(entries ? "ambiguous" : "missing");
      continue;
    }
    const [path] = entries;
    // Never pass paths from Markdown to the host. Read each catalog entry at most once.
    if (!loaded.has(path)) {
      try {
        const text = await invoke<string>({ action: "read", site: site.root ?? "", path });
        signal.throwIfAborted();
        const { article: result, offline } = readArticle(text, path, framework);
        loaded.set(path, { draft: result.draft, offline, anchors: inspect(result.body.replace(/\r\n?/g, "\n"), framework).anchors });
      } catch {
        signal.throwIfAborted();
        loaded.set(path, null);
      }
    }
    const page = loaded.get(path);
    if (!page) report("unreadable");
    else if (page.draft) report("draft");
    else if (page.offline) report("offline");
    else if (target.fragment && !page.anchors.has(target.fragment)) report("anchor");
  }
  return { findings, checked };
}
