import type { Invoke, Site } from "./index";

export function siteIdentity(site: Site | null) {
  return JSON.stringify([site?.root, site?.framework, site?.collection]);
}

export function sameSite(current: Site, next: Site) {
  return siteIdentity(current) === siteIdentity(next);
}

export async function currentSite(site: Site, invoke: Invoke) {
  const current = await invoke<Site>({ action: "list" });
  if (!site.root || !sameSite(site, current)) throw Error("blog_site_changed");
  return current;
}

// Only hosts advertising this check receive an additional request field.
// Older hosts still get a fresh collection check before a local write.
export function bindCollection(host: Invoke, root: Site["root"], collection?: string): Invoke {
  if (!root || !collection) return host;
  return request => host(
    request.site === root && (request.action === "read" || request.action === "save")
      ? { ...request, collection }
      : request,
  );
}
