import { join } from "node:path";
import { digest, fail, MiB } from "../files.mjs";
import { limited, settings, tagAliases } from "./catalog.mjs";

const stale = () => fail("blog_settings_stale");
const tracked = path => /\.(?:html?|xml)$/i.test(path) || ["search-index.json", "llms.txt", "robots.txt"].includes(path);

// A clean, synced checkout can still have last week's dist. Only the selected
// site's full build can bind its configuration to these pages. The receipt is
// local evidence of freshness, not a substitute for release authentication.
export function managedInput(site, external, files, articleInput, excluded) {
  const current = settings(site);
  if (!current) return articleInput;
  if (!external) stale();
  let stamp;
  try {
    stamp = JSON.parse(limited(join(site.dir, ".astro"), "studio-site-build.json", 8 * MiB));
  } catch { stale(); }
  const aliases = tagAliases(site.dir).hash;
  if (stamp?.format !== 1 || stamp.complete !== true || stamp.settings !== current.hash || stamp.tagAliases !== aliases ||
      !stamp.files || typeof stamp.files !== "object" || Array.isArray(stamp.files)) stale();
  const actual = new Map(files.map(entry => [entry.path, entry.sha256]));
  for (const [name, sha] of actual) {
    if (tracked(name) && stamp.files[name] !== sha) stale();
  }
  for (const [name, sha] of Object.entries(stamp.files)) {
    if (!excluded(name) && (!tracked(name) || actual.get(name) !== sha)) stale();
  }
  return digest(JSON.stringify(aliases ? [articleInput, current.hash, aliases] : [articleInput, current.hash]));
}
