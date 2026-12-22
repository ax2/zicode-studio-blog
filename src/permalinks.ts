import { articleMetadata, type Framework } from "./article";
import type { Invoke, Site } from "./index";

type Target = { url: string; language: string };
type Group = Target & { paths: string[] };

function field(value: unknown) {
  if (value == null) return "";
  if (typeof value !== "string") throw Error("Invalid permalink metadata");
  return value.trim();
}

function normalize(path: string) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path)) throw Error("External URL");
  const parts: string[] = [];
  for (const segment of path.split(/[?#]/, 1)[0].split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) throw Error("Invalid route");
      parts.pop();
    } else {
      // Decode per segment so an encoded slash cannot create extra path components.
      parts.push(decodeURIComponent(segment).normalize("NFC").replaceAll("/", "%2F"));
    }
  }
  if (parts.at(-1) === "index.html") parts.pop();
  return `/${parts.join("/")}`;
}

// Infer article paths without evaluating user templates, scripts or generator config.
export function articleTarget(path: string, text: string, framework: Framework, collection: string): Target | undefined {
  const meta = articleMetadata(text);
  if (meta.draft === true || meta.offline === true || meta.status === "offline" || meta.status === "unpublished") return;
  let stem = path.replace(/\.mdx?$/i, "");
  const suffix = framework === "hugo" && /\.([a-z]{2}(?:-[a-z0-9]{2,8})*)$/i.exec(stem);
  if (suffix) stem = stem.slice(0, -suffix[0].length);
  const language = (field(meta.lang ?? meta.language ?? meta.locale) || (suffix ? suffix[1] : ""))
    .replaceAll("_", "-").toLowerCase();
  const custom = field(framework === "hugo" ? meta.url ?? meta.permalink : meta.permalink ?? meta.url);
  if (custom) {
    // Hugo URLs starting at the site root bypass the language prefix.
    const siteRoot = framework === "hugo" && meta.url != null && custom.startsWith("/");
    return { url: normalize(custom), language: siteRoot ? "" : language };
  }
  const slug = (field(meta.urlSlug) || field(meta.slug)).replace(/^\/+|\/+$/g, "");
  stem = stem.replace(/(^|\/)index$/, "");
  const name = framework === "hugo" && slug && !slug.includes("/")
    ? stem.slice(0, stem.lastIndexOf("/") + 1) + slug
    : slug || stem;
  return { url: normalize(`${collection}/${name}`), language };
}

export async function checkPermalinks(root: string, framework: Framework, invoke: Invoke, signal: AbortSignal) {
  const site = await invoke<Site>({ action: "list" });
  if (site.root !== root || site.framework !== framework) throw Error("blog_site_changed");
  const collection = site.collection?.split("/").at(-1) || (framework === "hugo" ? "posts" : "blog");
  const groups = new Map<string, Group>();
  const unreadable: string[] = [];
  let checked = 0;
  for (const path of new Set(site.paths)) {
    signal.throwIfAborted();
    try {
      const text = await invoke<string>({ action: "read", site: root, path });
      signal.throwIfAborted();
      const page = articleTarget(path, text, framework, collection);
      if (!page) continue;
      const key = JSON.stringify([page.language, page.url]);
      const group = groups.get(key) ?? { ...page, paths: [] };
      group.paths.push(path);
      groups.set(key, group);
      checked++;
    } catch {
      signal.throwIfAborted();
      unreadable.push(path);
    }
  }
  return { checked, unreadable, conflicts: [...groups.values()].filter(group => group.paths.length > 1) };
}
