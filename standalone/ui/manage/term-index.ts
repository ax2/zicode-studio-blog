import type { Post, TagAlias, Term } from "./types";

export type TermKind = "categories" | "tags";

export function emptyTerm(name: string, sources: string[] = []): Term {
  return { name, sources, description: "", featured: false, hidden: false, posts: [] };
}

// Only the template's declared tag groups fold case. Keep source spellings
// alongside each group so editing a display name never rewrites an article.
export function indexTerms(kind: TermKind, posts: Post[], configured: Term[], groups?: TagAlias[]) {
  const aliases = new Map((kind === "tags" ? groups ?? [] : []).map(g => [g.name.toLowerCase(), g]));
  const alias = (name: string) => aliases.get(name.trim().toLowerCase());
  const canonical = (name: string) => alias(name)?.name ?? name.trim();
  const originals = new Map<string, { posts: Set<string>; spellings: Set<string> }>();
  for (const post of posts) {
    for (const source of post[kind]) {
      const name = canonical(source);
      if (!name || name === "私密") continue;
      let group = originals.get(name);
      if (!group) {
        group = { posts: new Set(), spellings: new Set() };
        originals.set(name, group);
      }
      group.posts.add(post.slug);
      group.spellings.add(source);
    }
  }

  // A configured display name also owns posts using that name directly,
  // including articles written after creating or renaming the entry.
  function sources(term: Term) {
    const result = new Set(term.sources.map(canonical));
    const name = canonical(term.name);
    if (originals.has(name)) result.add(name);
    return [...result];
  }
  const assigned = new Set(configured.flatMap(sources));
  const automatic = [...originals.keys()].filter(name => !assigned.has(name));
  const spellings = (names: string[]) => [...new Set(names.flatMap(name => [...(originals.get(name)?.spellings ?? [])]))];
  const members = (term: Term) => new Set(sources(term).flatMap(name => [...(originals.get(name)?.posts ?? [])]));
  return { originals, canonical, alias, sources, automatic, spellings, members };
}
