import { isMap, isScalar, parseDocument } from "yaml";

export type Framework = "astro" | "hugo";

export type Article = {
  title: string;
  description: string;
  slug: string;
  pubDate: string;
  category: string[];
  tags: string[];
  draft: boolean;
  heroImage?: string;
  pinned?: boolean;
  recommended?: boolean;
  body: string;
};

export function blankArticle(framework: Framework = "astro"): Article {
  const today = new Date();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return {
    title: "",
    description: "",
    slug: "",
    pubDate: `${today.getFullYear()}-${month}-${day}`,
    category: [],
    tags: [],
    draft: framework === "hugo",
    body: "",
  };
}

function validPublicationDate(value: string) {
  if (!Number.isFinite(Date.parse(value))) return false;
  // Date.parse rolls April 31 into May. Check the written calendar day separately
  // from the timestamp, whose UTC day can legitimately differ.
  const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?=$|[Tt\s])/.exec(value);
  if (!parts) return true;
  const [year, month, day] = parts.slice(1).map(Number);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  return calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day;
}

function split(text: string) {
  const parts = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)^(---[ \t]*(?:\r?\n|$))([\s\S]*)$/m.exec(text);
  if (parts?.index !== 0) throw new Error("Invalid article frontmatter");
  const doc = parseDocument(parts[2], { uniqueKeys: true });
  if (!isMap(doc.contents) || doc.errors.length) throw new Error("Invalid article frontmatter");
  return { parts, doc, meta: doc.toJS({ maxAliasCount: 50 }) };
}

export function articleMetadata(text: string): Record<string, unknown> {
  return split(text).meta;
}

export function isOffline(meta: Record<string, unknown>) {
  return meta.offline === true || meta.status === "offline" || meta.status === "unpublished";
}

export function customAddress(meta: Record<string, unknown>, framework: Framework) {
  return framework === "hugo" ? meta.url ?? meta.permalink : meta.permalink ?? meta.url;
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
}

const metadataFields = {
  astro: { pubDate: "pubDate", category: "category" },
  hugo: { pubDate: "date", category: "categories" },
} as const;

export function readArticle(text: string, path: string, framework: Framework = "astro") {
  if (framework === "hugo" && !/^\uFEFF?---[ \t]*\r?\n/.test(text))
    throw new Error("blog_hugo_yaml_required");
  const fields = metadataFields[framework];
  const { parts, meta } = split(text);
  const filename = path.replace(/\.mdx?$/i, "");
  const slug = meta.slug ?? (framework === "hugo" ? filename.replace(/\/index$/, "") : filename);
  const article: Article = {
    title: String(meta.title ?? ""),
    description: String(meta.description ?? ""),
    slug: String(slug),
    pubDate: String(meta[fields.pubDate] ?? ""),
    category: strings(meta[fields.category]),
    tags: strings(meta.tags),
    draft: meta.draft === true,
    ...(typeof meta.heroImage === "string" && { heroImage: meta.heroImage }),
    ...(typeof meta.pinned === "boolean" && { pinned: meta.pinned }),
    ...((typeof meta.recommended === "boolean" || typeof meta.featured === "boolean") &&
      { recommended: meta.recommended === true || meta.featured === true }),
    body: parts[4],
  };
  const custom = customAddress(meta, framework);
  return {
    article, urlSlug: String(meta.urlSlug || slug), offline: isOffline(meta),
    customUrl: typeof custom === "string" ? custom.trim() : null,
  };
}

export function writeArticle(
  original: string | null,
  path: string,
  next: Article,
  framework: Framework = "astro",
  mode: "edit" | "draftCopy" = "edit",
): string {
  const date = next.pubDate.trim();
  if (!next.title.trim() || !next.slug.trim() || (framework === "astro" && !date))
    throw new Error("Title, slug and date are required");
  const source = original ?? "---\n{}\n---\n";
  const before = original === null ? null : readArticle(original, path, framework).article;
  if (date && next.pubDate !== before?.pubDate && !validPublicationDate(date))
    throw new Error("Invalid publication date");
  const { parts, doc } = split(source);
  if (original === null && isMap(doc.contents)) doc.contents.flow = false;
  const fields = metadataFields[framework];
  const copy = mode === "draftCopy";
  if (copy) {
    // The original still owns its published routes, even if this draft is published later.
    for (const key of ["urlSlug", "url", "permalink", "aliases"]) doc.delete(key);
  }
  let changed = copy;
  // A site's featured flag can predate recommended. Only edit boolean fields
  // that contribute to the catalog flag, preserving unrelated structured YAML.
  for (const key of ["pinned", "recommended"] as const) {
    const value = copy ? false : next[key];
    if (value === undefined || value === (before?.[key] ?? false)) continue;
    const names = key === "recommended" ? ["recommended", "featured"] : [key];
    const targets = value
      ? [names.find(name => doc.get(name) === false) ?? names.find(name => !doc.has(name))]
      : names.filter(name => doc.get(name) === true);
    for (const name of targets) {
      if (!name) throw Error("This placement uses custom metadata. Keep the original value.");
      doc.set(name, value);
      changed = true;
    }
  }
  let coverOnly: string | undefined;
  // Keep non-string cover metadata and original YAML formatting until the author edits the cover.
  if (next.heroImage !== undefined && next.heroImage !== (before?.heroImage ?? "")) {
    const cover = doc.get("heroImage", true);
    // Replacing a simple scalar should not reformat unrelated lists and comments.
    if (!changed && next.heroImage && isScalar(cover) && typeof cover.value === "string" &&
        !cover.anchor && !cover.tag && cover.range && !cover.type?.startsWith("BLOCK")) {
      const [start, end] = cover.range;
      const plain = cover.type === "PLAIN" && /^\/uploads\/[a-zA-Z0-9._-]+$/.test(next.heroImage);
      const value = plain ? next.heroImage : JSON.stringify(next.heroImage);
      coverOnly = parts[2].slice(0, start) + value + parts[2].slice(end);
    }
    if (next.heroImage) doc.set("heroImage", next.heroImage);
    else doc.delete("heroImage");
    changed = true;
  }
  for (const key of [
    "title",
    "description",
    "slug",
    "pubDate",
    "category",
    "tags",
    "draft",
  ] as const) {
    if (before && JSON.stringify(before[key]) === JSON.stringify(next[key])) continue;
    coverOnly = undefined;
    const name = key === "pubDate" || key === "category" ? fields[key] : key;
    if (key === "pubDate" && !date) doc.delete(name);
    else doc.set(name, next[key]);
    changed = true;
  }
  const newline = parts[1].includes("\r\n") ? "\r\n" : "\n";
  const yaml = coverOnly ?? (changed ? doc.toString({ lineWidth: 0 }).replace(/\r?\n/g, newline) : parts[2]);
  const body =
    before && next.body === before.body ? next.body : next.body.replace(/\r?\n/g, newline);
  return parts[1] + yaml + parts[3] + (!parts[3].endsWith("\n") && body ? newline : "") + body;
}

// Only edit the site's literal string list. Never execute the site's TypeScript.
export function homepagePicks(source: string) {
  const declaration = /^export const HOME_PICKS(?:\s*:\s*string\[\])?\s*=\s*\[\s*\r?\n/m.exec(
    source,
  );
  if (!declaration) throw new Error("Unsupported homepage recommendation format");
  const start = declaration.index + declaration[0].length;
  const tail = source.slice(start);
  const closing = /^\s*\];?[ \t]*$/m.exec(tail);
  if (!closing) throw new Error("Unsupported homepage recommendation format");
  const rows = tail.slice(0, closing.index).match(/[^\n]*(?:\n|$)/g) ?? [];
  const parsed = rows.map((line) => {
    if (!line.trim() || line.trimStart().startsWith("//")) return { line, slug: null };
    const slug = /^\s*(['"])([^'"\\\r\n]+)\1\s*,?\s*(?:\/\/[^\n]*)?$/.exec(line.trimEnd())?.[2];
    if (!slug) throw new Error("Unsupported homepage recommendation format");
    return { line, slug };
  });
  const slugs = parsed.flatMap((r) => (r.slug ? [r.slug] : []));
  return {
    slugs,
    toggle(slug: string) {
      if (!slug || /['"\\\r\n]/.test(slug)) throw new Error("Unsupported recommendation slug");
      const newline = declaration[0].endsWith("\r\n") ? "\r\n" : "\n";
      const body = parsed
        .filter((r) => r.slug !== slug)
        .map((r) => r.line)
        .join("");
      const append = !slugs.includes(slug);
      // Add at the beginning so an explicitly recommended article is visible in the hero.
      return (
        source.slice(0, start) +
        (append ? `\t'${slug}',${newline}` : "") +
        body +
        tail.slice(closing.index)
      );
    },
  };
}
