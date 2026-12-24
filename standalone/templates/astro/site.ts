import type { CollectionEntry } from "astro:content";
type Post = CollectionEntry<"blog">;
// Astro parses unquoted YAML dates as Date values and quoted dates as strings.
export function publicationDate({ data }: Post) {
  const value = data.pubDate ?? data.date;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return typeof value === "string" ? value.slice(0, 10) : "";
}
export function entries(posts: Post[]) {
  return posts.filter(({ data }) => !data.draft && !data.offline && !["offline", "unpublished"].includes(data.status));
}
export function slug({ id, data }: Post) {
  return data.urlSlug || data.slug || id;
}
