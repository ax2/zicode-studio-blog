// Site settings are data, never executable imports from the selected checkout.
import { fail, MiB } from "../files.mjs";

export const maxSettings = 2 * MiB;
export const settingsPath = "src/data/studio-site.json";
export const tagAliasesPath = "src/data/studio-tag-aliases.json";
export const maxTagAliases = 256 * 1024;
export const pageSlugs = ["about", "contact", "editorial", "privacy", "terms"];
const reserved = new Set(("blog topics software apps private novel novels en images heroes featured uploads assets " +
  "fonts og thumbs image-gallery software-assets 404 index api").split(" "));
const lists = ["featured", "pinned", "hidden", "related", "popular", "popularHidden"];
const control = /[\p{Cc}\p{Cf}]/u;
const invalid = () => fail("blog_settings_invalid");

function exact(item, fields, extra = []) {
  if (!item || Array.isArray(item) || typeof item !== "object" ||
      Object.keys(item).some(name => !fields.includes(name) && !extra.includes(name)) ||
      fields.some(name => !Object.hasOwn(item, name))) invalid();
}
function array(items, max, test) {
  if (!Array.isArray(items) || items.length > max || !items.every(test)) invalid();
  return items;
}
const string = item => typeof item === "string";
const bool = item => typeof item === "boolean";
const strings = values => array(values, 25000, string);
const records = (items, max, keys, extra) => array(items, max, item => {
  exact(item, keys, extra);
  return true;
});

// Reject unsupported shapes before passing data to React or over a review boundary.
// Incomplete text and obsolete references remain editable in a draft.
export function parseSettings(text) {
  if (!string(text) || Buffer.byteLength(text) > maxSettings) invalid();
  let value;
  try { value = JSON.parse(text); } catch { invalid(); }
  exact(value, ["version", "placements", "topics", "categories", "tags", "pages", "menu", "seo"], ["columns"]);
  const { placements, pages, topics, categories, tags, menu, seo } = value;
  if (value.version !== 1) invalid();
  exact(placements, ["hero", ...lists, "latestLimit", "popularLimit"],
    ["archive", "popularCategoryLimit", "popularTagLimit", "promotion"]);
  for (const field of ["popularCategoryLimit", "popularTagLimit"]) {
    if (Object.hasOwn(placements, field) && !Number.isSafeInteger(placements[field])) invalid();
  }
  if (placements.archive !== undefined) strings(placements.archive);
  if (placements.promotion !== undefined) {
    const card = placements.promotion;
    exact(card, ["name", "label", "title", "description", "href", "hidden"]);
    if (![card.name, card.label, card.title, card.description, card.href].every(string) || !bool(card.hidden)) invalid();
  }
  for (const column of records(value.columns === undefined ? [] : value.columns, 500,
    ["name", "description", "home", "menu", "posts"])) {
    if (![column.name, column.description].every(string) || ![column.home, column.menu].every(bool)) invalid();
    strings(column.posts);
  }
  if (!string(placements.hero) || ![placements.latestLimit, placements.popularLimit].every(Number.isSafeInteger)) invalid();
  for (const name of lists) strings(placements[name]);
  for (const page of records(pages, 500, ["slug", "title", "description", "body", "hidden", "noindex"])) {
    if (![page.slug, page.title, page.body, page.description].every(string) || ![page.hidden, page.noindex].every(bool)) invalid();
  }
  for (const topic of records(topics, 500, ["slug", "title", "description", "href", "featured", "hidden", "posts"])) {
    if (![topic.slug, topic.title, topic.description, topic.href].every(string) || ![topic.featured, topic.hidden].every(bool)) invalid();
    strings(topic.posts);
  }
  for (const terms of [categories, tags]) {
    for (const term of records(terms, 5000, ["name", "sources", "description", "featured", "hidden", "posts"], ["excludePopular"])) {
      if (term.excludePopular !== undefined && !bool(term.excludePopular)) invalid();
      if (![term.name, term.description].every(string) || ![term.featured, term.hidden].every(bool)) invalid();
      strings(term.sources);
      strings(term.posts);
    }
  }
  exact(menu, ["header", "footer"]);
  for (const bars of [menu.header, menu.footer]) {
    for (const entry of records(bars, 100, ["label", "href", "hidden"])) {
      if (![entry.label, entry.href].every(string) || !bool(entry.hidden)) invalid();
    }
  }
  exact(seo, ["siteTitle", "description", "author", "summary", "llms", "rules"]);
  if (![seo.siteTitle, seo.description, seo.author, seo.summary].every(string) || !bool(seo.llms)) invalid();
  for (const rule of records(seo.rules, 5000, ["path", "title", "description", "canonical", "noindex"])) {
    if (![rule.path, rule.title, rule.description, rule.canonical].every(string) || !bool(rule.noindex)) invalid();
  }
  if (Buffer.byteLength(serialize(value)) > maxSettings) invalid();
  return value;
}

export const serialize = value => JSON.stringify(value, null, 2) + "\n";
export const key = text => text.normalize("NFC").toLowerCase();
const segment = text => !!text && text.trim() === text && !control.test(text) && Buffer.byteLength(text) <= 240 &&
  !/[<>:"/\\|?*#%]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(text);

// The site explicitly declares which spellings share a name and a public path.
// Unlisted tags remain case sensitive. Do not import any code from the site.
export function parseTagAliases(raw) {
  try {
    if (raw.length > maxTagAliases) invalid();
    const data = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
    const seen = new Set();
    const groups = records(data, 1000, ["name", "slug", "aliases"]);
    for (const { name, slug, aliases } of groups) {
      if (!string(name) || !string(slug) || !segment(name) || !segment(slug) || name === "私密" ||
          name.length > 120 || seen.has(key(name)) || slug.toLowerCase() !== name.toLowerCase()) invalid();
      seen.add(key(name));
      array(aliases, 64, spelling => string(spelling) && spelling.toLowerCase() === name.toLowerCase());
      if (!aliases.includes(name) || aliases.length !== new Set(aliases).size) invalid();
    }
    return groups;
  } catch { fail("blog_settings_aliases"); }
}

export function destination(value, origin, localOnly = false) {
  if (!value || value.length > 1024 || /[\s\\]/u.test(value) || control.test(value) ||
      !/^(?:\/(?!\/)|https:\/\/[^/])/i.test(value)) return null;
  try {
    const url = new URL(value, origin);
    if (url.protocol !== "https:" || url.username || url.password || (localOnly && (!value.startsWith("/") || /[?#]/.test(value)))) return null;
    const raw = value.split(/[?#]/, 1)[0].replace(/^https:\/\/[^/]+/i, "");
    if (/%(?:2f|5c|25)/i.test(raw)) return null;
    const decoded = decodeURIComponent(raw);
    if (control.test(decoded) || decoded.includes("\\") || /(?:^|\/)\.{1,2}(?:\/|$)/.test(decoded)) return null;
    const path = decodeURIComponent(url.pathname).normalize("NFC").replace(/\/+$/, "") || "/";
    const local = url.origin === origin || url.origin.replace("://www.", "://") === origin.replace("://www.", "://");
    if (local && (/^\/(?:__|\.|(?:en|novels?|private)(?:\/|$))/i.test(path) || path.includes("/."))) return null;
    return { path, local };
  } catch { return null; }
}

export function validate(value, posts, origin) {
  const { placements, pages, topics, categories, tags, menu, seo } = value;
  const available = new Set(posts.map(post => post.slug));
  const errors = [];
  const error = (section, code, target) => {
    if (errors.length < 200) errors.push({ section, code, target: String(target).slice(0, 140) });
  };
  function unique(values, section, target) {
    if (values.length !== new Set(values.map(key)).size) error(section, "duplicate", target);
  }
  function references(slugs, section, target) {
    unique(slugs, section, target);
    for (const slug of slugs)
      if (!segment(slug) || !available.has(slug)) error(section, "missingPost", slug);
  }
  const short = (text, max = 120) => text.length <= max && !control.test(text);
  const required = (text, max) => text.trim() && short(text, max);
  const long = (text, max) => text.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
  if (placements.hero) references([placements.hero], "placements", "hero");
  for (const name of lists) references(placements[name], "placements", name);
  references(placements.archive ?? [], "placements", "archive");
  if (placements.archive?.length > 18) error("placements", "archiveLimit", "");
  for (const [section, limit] of [["categories", placements.popularCategoryLimit], ["tags", placements.popularTagLimit]]) {
    if (limit < 0 || limit > 30) error(section, "termLimit", "");
  }
  const card = placements.promotion;
  if (card) {
    const field = card.hidden ? short : required;
    if (!field(card.name, 60) || !field(card.label, 60) || !field(card.title, 120) || !long(card.description, 600))
      error("placements", "text", card.name);
    if ((!card.hidden || card.href) && !destination(card.href, origin)) error("placements", "link", card.name);
  }
  const members = new Map(posts.map(post => [post.slug, post.column]));
  const names = new Set(members.values());
  unique((value.columns ?? []).map(column => column.name), "columns", "name");
  for (const column of value.columns ?? []) {
    if (!segment(column.name) || !required(column.name, 120) || column.name === "私密" || !names.has(column.name))
      error("columns", "missingColumn", column.name);
    if (!long(column.description, 600)) error("columns", "text", column.name);
    unique(column.posts, "columns", column.name);
    for (const slug of column.posts) {
      if (members.get(slug) !== column.name) error("columns", "outsideColumn", slug);
    }
  }
  if (placements.popularLimit < 1 || placements.popularLimit > 20 ||
      placements.latestLimit < 1 || placements.latestLimit > 50) error("placements", "limit", "");
  const hidden = new Set(placements.hidden), excluded = new Set(placements.popularHidden);
  for (const slug of [placements.hero, ...placements.pinned, ...placements.featured]) {
    if (hidden.has(slug)) error("placements", "conflict", slug);
  }
  for (const slug of placements.popular) if (excluded.has(slug)) error("placements", "conflict", slug);
  for (const [section, entries] of Object.entries({ topics, pages })) {
    unique(entries.map(item => item.slug), section, "slug");
    for (const item of entries) {
      const { title, slug, description } = item;
      if (!segment(slug) || slug.length > 80 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
          (section === "pages" && reserved.has(slug))) error(section, "slug", slug || title);
      if (!required(title, 120) || !long(description, 600)) error(section, "text", slug);
      if (section === "pages") {
        if (!long(item.body, 60000) || (!item.hidden && !item.body.trim())) error(section, "body", slug);
      } else {
        if (item.href && !destination(item.href, origin)) error(section, "link", title);
        references(item.posts, section, title);
      }
    }
  }
  for (const [section, terms] of Object.entries({ categories, tags })) {
    unique(terms.map(term => term.name), section, "name");
    const owners = new Map();
    for (const term of terms) {
      if (!segment(term.name) || !long(term.description, 600)) error(section, "term", term.name);
      if (term.sources.length !== new Set(term.sources).size) error(section, "duplicate", term.name);
      if (term.featured && term.excludePopular) error(section, "popularConflict", term.name);
      for (const name of [term.name, ...term.sources]) {
        if (!required(name, 120) || name !== name.trim() || name === "私密") error(section, "term", name);
        const previous = owners.get(key(name));
        if (previous && previous !== term) error(section, "alias", name);
        owners.set(key(name), term);
      }
      references(term.posts, section, term.name);
    }
  }
  for (const entries of Object.values(menu)) {
    for (const entry of entries) {
      if (!required(entry.label, 60)) error("menu", "text", entry.label);
      if (!destination(entry.href, origin)) error("menu", "link", entry.label);
    }
  }
  if (!required(seo.siteTitle, 120) || !long(seo.description, 600) || !short(seo.author) || !long(seo.summary, 4000))
    error("seo", "text", "");
  const paths = [];
  for (const rule of seo.rules) {
    const route = destination(rule.path, origin, true);
    if (!route || (rule.canonical && (rule.canonical.includes("#") || !destination(rule.canonical, origin))))
      error("seo", "link", rule.path);
    if (!short(rule.title) || !long(rule.description, 600)) error("seo", "text", rule.path);
    if (route) paths.push(route.path);
  }
  unique(paths, "seo", "path");
  return errors;
}
