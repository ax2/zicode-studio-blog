// Editorial data is plain JSON. Post identifiers are public URL slugs.
export type Placement = {
  archive?: string[]; popularCategoryLimit?: number; popularTagLimit?: number;
  promotion?: { name: string; label: string; title: string; description: string; href: string; hidden: boolean };
  hero: string; featured: string[]; pinned: string[]; hidden: string[]; related: string[];
  popular: string[]; popularHidden: string[]; popularLimit: number; latestLimit: number;
};
export type Topic = {
  slug: string; title: string; description: string; href: string;
  featured: boolean; hidden: boolean; posts: string[];
};
export type Term = {
  excludePopular?: boolean;
  name: string; sources: string[]; description: string;
  featured: boolean; hidden: boolean; posts: string[];
};
export type TagAlias = { name: string; slug: string };
export type StaticPage = {
  slug: string; title: string; description: string; body: string;
  hidden: boolean; noindex: boolean;
};
export type MenuItem = { label: string; href: string; hidden: boolean };
export type SeoRule = { path: string; title: string; description: string; canonical: string; noindex: boolean };
export type SeoSettings = {
  siteTitle: string; description: string; author: string; summary: string; llms: boolean; rules: SeoRule[];
};
export type SiteConfig = {
  columns?: { name: string; description: string; home: boolean; menu: boolean; posts: string[] }[];
  version: 1; placements: Placement; topics: Topic[];
  categories: Term[]; tags: Term[]; pages: StaticPage[];
  menu: { header: MenuItem[]; footer: MenuItem[] }; seo: SeoSettings;
};
export type Post = {
  slug: string; title: string; date: string; path: string; description: string;
  categories: string[]; tags: string[]; column: string; views?: number;
};
export type SiteSection = "overview" | "placements" | "topics" | "columns" | "categories" | "tags" | "pages" | "menu" | "seo" | "health";
export type PanelProps = {
  tagAliases?: TagAlias[];
  builtRoutes?: string[];
  builtCount?: number;
  liveMap?: LiveCheck;
  checkMap?: () => void;
  checkingMap?: boolean;
  value: SiteConfig; update(patch: Partial<SiteConfig>): void; posts: Post[];
  builtins: StaticPage[]; section: SiteSection; origin: string; disabled: boolean;
};
export type Finding = { code: string; section: SiteSection; target: string; path?: string };
export type Health = { errors: Finding[]; warnings: Finding[]; output: {
  routes?: string[];
  built: string | null; outdated: boolean; sitemap: number; indexed: number; search: number; rss: boolean; llms: boolean;
} };
export type Statistics = { views: Record<string, number>; updated: string | null; extra?: number; otherSlugs?: string[] };
export type LiveCheck = {
  routes?: string[];
  checked: string; mixed: boolean; sitemap?: number; articles?: number; stats?: Statistics;
  states: Record<"search" | "index" | "sitemap" | "rss" | "guide" | "robots" | "views", "ok" | "absent" | "invalid" | "unavailable">;
  coverage: Partial<Record<"sitemap" | "rss" | "guide" | "views", { measured: number; missing: string[] }>>;
  localOnly?: { count: number; slugs: string[] };
  onlineOnly?: { count: number; slugs: string[] };
};
export type SiteData = {
  tagAliases?: TagAlias[];
  remote?: { repository: string; id: number; path: string };
  value: SiteConfig; hash: string; origin: string; posts: Post[]; excluded: number; builtins: StaticPage[];
  stats: Statistics; canReadLive: boolean; health: Health; history: { id: string; at: string; hash: string }[];
};
export type Review = { health: Health; sections: SiteSection[]; confirmationId?: string };
export type SyncReview = Review & NonNullable<SiteData["remote"]> & {
  head: string; value: SiteConfig; conflict: boolean;
  articleCheck?: { total: number; matched: number };
};
