// Optional build-side adapter for sites implementing ZICODE_INCREMENTAL.
// The signer still receives and rechecks a complete, independent static tree.
import { execFile } from "node:child_process";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bytes, fingerprint, resolveFile } from "../files.mjs";
import { git } from "../sync.mjs";
import { diagramEntry } from "./astro-client.mjs";
import { policy, scanOutput } from "./manifest.mjs";

const run = promisify(execFile);
const required = ["index.html", "blog/index.html", "search-index.json", "rss.xml", "sitemap-index.xml", "sitemap-0.xml"];
const incompatible = () => { throw Error("Full Astro build required"); };
const environment = () => [process.version, process.platform, process.arch, process.env.BLOG_TOOL_SHA,
  process.env.IMAGE_OPTIMIZE_MIN_BYTES, process.env.IMAGE_OPTIMIZE_TARGET_MAX_BYTES];
const protectedPath = policy();
const tree = (dir, publicRoot) => scanOutput(dir, (path, unsupported) => !!unsupported || protectedPath(path), undefined, publicRoot);

export async function recordBaseline(pages, sha, publicRoot) {
  const files = await tree(join(pages, "dist"), publicRoot);
  const id = fingerprint([1, sha, environment(), files]);
  writeFileSync(join(pages, "baseline.json"), JSON.stringify({ sha, id }), { flag: "wx" });
  return files;
}

const image = /^public\/(?:heroes|images|uploads|blog)\/.+\.(?:png|jpe?g|webp|gif|avif|svg)$/i;
const post = /^src\/content\/blog\/[a-z0-9-]+\.md$/;
const collection = /^blog\/(?:tag|category)\/[^/]+\/index\.html$/;
const listing = /^blog\/(?:(?:tag|category|column|page)\/.+\/)?index\.html$/;
const articlePage = slug => "blog/" + slug + "/index.html";

function metadata(text) {
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text.replaceAll("\r\n", "\n"))?.[1];
  if (!header || /^(?:urlSlug|permalink|private):/m.test(header)) incompatible();
  const slug = /^slug:[ \t]*["']?([a-z0-9-]+)["']?[ \t]*$/m.exec(header)?.[1];
  if (!slug || !/^draft:[ \t]*false[ \t]*$/m.test(header)) incompatible();
  return { header, slug };
}

export async function changedPost(root, prefix, sha) {
  const read = args => git(root, args);
  if (!/^[0-9a-f]{40}$/.test(sha)) incompatible();
  const [head, parent, merge] = (await read(["show", "-s", "--format=%H %P", "HEAD"])).split(" ");
  if (head !== sha || merge || !/^[0-9a-f]{40}$/.test(parent)) incompatible();
  const changes = (await read(["diff", "--name-status", "--no-renames", "-z", parent, sha])).split("\0");
  const images = [];
  let article;
  for (let i = 0; i < changes.length - 1; i += 2) {
    const status = changes[i], path = changes[i + 1];
    if (!["A", "M"].includes(status) || !path.startsWith(prefix)) incompatible();
    const name = path.slice(prefix.length);
    if (image.test(name)) images.push(name.slice("public/".length));
    else if (post.test(name) && !article) article = { path, added: status === "A" };
    else incompatible();
  }
  if (!article) {
    if (!images.length) incompatible();
    return { parent, images, slug: "" };
  }
  const { path, added } = article;
  const [current, previous] = await together([
    read(["show", sha + ":" + path]), added ? null : read(["show", parent + ":" + path]),
  ]);
  const { header, slug } = metadata(current);
  const before = added ? null : metadata(previous);
  const catalog = header !== before?.header;
  if (catalog) {
    // Limit existing metadata edits to taxonomy and the cover. Leave arbitrary
    // frontmatter, including dates and publication state, to the full pipeline.
    const rest = text => text.replace(/^(?:category|tags|heroImage):[^\n]*(?:\n[ \t]*-[^\n]*)*\n?/gm, "").trimEnd();
    if (before && (before.slug !== slug || rest(before.header) !== rest(header))) incompatible();
    if ([header, before?.header].some(h => h && /^heroImage:/m.test(h) &&
        !/^heroImage:[ \t]*["']?\/heroes\/[^/"'\s]+["']?[ \t]*$/m.test(h))) incompatible();
  }
  return { parent, images, slug, added, catalog };
}

function catalogRows(dist) {
  const rows = JSON.parse(bytes(dist, "search-index.json"));
  if (!Array.isArray(rows) || rows.some(r => typeof r.slug !== "string" || !/^[a-z0-9-]+$/.test(r.slug) || (r.lang && r.lang !== "zh")) ||
      new Set(rows.map(r => r.slug)).size !== rows.length) incompatible();
  return rows;
}

// The site puts category counts in the header and recommendations on other
// posts. A catalog edit invalidates those pages too, even on removed tags.
function scope(dist, change) {
  const rows = catalogRows(dist);
  const { slug, catalog, added } = change;
  const slugs = rows.map(r => r.slug);
  if (slug && (added ? slugs.includes(slug) : !slugs.includes(slug))) incompatible();
  if (added) slugs.push(slug);
  return catalog ? slugs.join(",") : slug;
}

function verifyCatalog(dist, partial, change, names) {
  const { slug, catalog, added } = change;
  const previous = catalogRows(dist), current = catalogRows(partial);
  const others = rows => fingerprint(rows.filter(r => r.slug !== slug));
  if (others(previous) !== others(current) || (slug && !current.some(r => r.slug === slug))) incompatible();
  if (!catalog) {
    const order = rows => fingerprint(rows.map(r => r.slug));
    if (order(previous) !== order(current)) incompatible();
    return;
  }
  if (current.some(r => !names.has(articlePage(r.slug)))) incompatible();
  const locations = root => {
    const xml = bytes(root, "sitemap-0.xml").toString();
    const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
    if (!urls.length || new Set(urls).size !== urls.length) incompatible();
    return new Set(urls);
  };
  const old = locations(dist), next = locations(partial);
  const pathOf = url => decodeURIComponent(new URL(url).pathname.slice(1)) + "index.html";
  for (const url of old) if (!next.has(url) && !collection.test(pathOf(url))) incompatible();
  for (const url of next) {
    const path = pathOf(url);
    if (collection.test(path) && !names.has(path)) incompatible();
    if (old.has(url)) continue;
    if (!names.has(path) || !(listing.test(path) || path === articlePage(slug))) incompatible();
  }
  if (added && (![...next].some(url => pathOf(url) === articlePage(slug)) ||
      !bytes(partial, "rss.xml").toString().includes("/blog/" + slug + "/"))) incompatible();
}

// Validate the complete delta before modifying the disposable baseline.
export async function overlay(dist, partial, baseline, change, assets = []) {
  const patch = await scanOutput(partial, path => protectedPath(path));
  const old = new Map(baseline.map(f => [f.path, f.sha256]));
  const { slug, catalog, added } = change;
  const target = slug && articlePage(slug);
  const names = new Set(patch.map(f => f.path));
  if (!required.every(name => names.has(name)) || (target && !names.has(target)) ||
      (added && old.has(target))) incompatible();
  verifyCatalog(dist, partial, change, names);
  const changed = [], removed = [];
  if (catalog) {
    for (const name of old.keys()) {
      if (!name.endsWith(".html") || names.has(name)) continue;
      if (!collection.test(name)) incompatible();
      removed.push(name);
    }
  }
  for (const { path, sha256 } of patch) {
    if (old.get(path) === sha256) continue;
    if (!old.has(path) && !(catalog && (listing.test(path) || path === target))) incompatible();
    if (!(path === target || path === "index.html" || path === "rss.xml" || path === "search-index.json" ||
        listing.test(path) || (catalog && (path.endsWith(".html") || path === "sitemap-0.xml")))) incompatible();
    if (readFileSync(join(partial, path), "utf8").includes("ZICODE_INCREMENTAL_SKIP_PAGE")) incompatible();
    changed.push(path);
  }
  // Both trees are disposable and on the same filesystem. Move already
  // hashed files instead of copying every page with a new navigation count.
  const install = (root, path) => {
    const dest = join(dist, path);
    mkdirSync(dirname(dest), { recursive: true });
    renameSync(join(root, path), dest);
  };
  for (const name of changed) install(partial, name);
  for (const name of removed) unlinkSync(join(dist, name));
  for (const { root, path, sha256 } of assets) {
    if (old.get(path) === sha256) continue;
    install(root, path);
    changed.push(path);
  }
  return { rendered: patch.filter(f => f.path.endsWith(".html")).length, files: patch.length, changed, removed };
}

// The site's optimizer operates relative to cwd. Give it only the changed
// originals, never an editor checkout or cached variants with misleading mtimes.
async function imageDelta(dir, images, baseline, env) {
  if (!images.length) return [];
  const scratch = mkdtempSync(join(dir, ".image-delta-")), root = join(scratch, "public");
  mkdirSync(join(scratch, "src/content/blog"), { recursive: true });
  mkdirSync(join(root, "heroes"), { recursive: true });
  const expected = new Set(images);
  const originals = new Set(baseline.map(f => f.path));
  for (const path of images) {
    if (/(^|\/)(thumbs|featured|novels?)\//i.test(path)) incompatible();
    const src = resolveFile(join(dir, "public"), path);
    const { name, dir: folder } = posix.parse(path);
    const thumb = folder + "/thumbs/" + name + "-480.webp";
    const wide = folder + "/featured/" + name + "-960.webp";
    if (folder === "heroes" && !/\.gif$/i.test(path)) {
      const siblings = readdirSync(join(dir, "public/heroes")).filter(file =>
        posix.parse(file).name === name && /\.(png|jpe?g|webp|svg|avif)$/i.test(file));
      if (siblings.length !== 1) incompatible();
      expected.add(thumb);
      expected.add(wide);
    } else if (originals.has(thumb) || originals.has(wide)) incompatible();
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(src, join(root, path));
  }
  for (const [script, ...args] of [["optimize-blog-images.mjs", "--include-unreferenced"], ["generate-hero-thumbs.mjs"]])
    await run(process.execPath, [join(dir, "scripts", script), ...args], { cwd: scratch, env, windowsHide: true });
  const files = await scanOutput(root);
  if (expected.size !== files.length || files.some(f => !expected.has(f.path))) incompatible();
  return files.map(f => ({ ...f, root }));
}

// Do not fall back or move directories while another process is still writing.
async function together(tasks) {
  const results = await Promise.allSettled(tasks);
  const failure = results.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
  return results.map(result => result.value);
}

export async function auditScope(dir, env = process.env) {
  const checks = [["scripts/audit-sitemap.mjs"], ["--test", "scripts/tag-aliases.test.mjs"]];
  return together(checks.map(args => run(process.execPath, args, { cwd: dir, env, windowsHide: true })));
}

export async function incremental({ dir, root, prefix, sha, pages, build, env = process.env }) {
  const dist = join(dir, "dist"), cached = join(pages, "dist");
  const partial = join(dir, "dist-inc");
  if (existsSync(dist) || existsSync(partial)) incompatible();
  let moved = false;
  try {
    if (existsSync(join(dir, "src/data/studio-site.json")) || existsSync(join(pages, "studio-site-build.json")))
      incompatible();
    const [change, baseline] = await together([changedPost(root, prefix, sha), tree(cached)]);
    const { parent, images, catalog } = change;
    const saved = JSON.parse(bytes(pages, "baseline.json"));
    if (saved.sha !== parent || bytes(pages, "commit.txt").toString().trim() !== parent) incompatible();
    if (saved.id !== fingerprint([1, parent, environment(), baseline])) incompatible();
    const slugs = scope(cached, change);
    const restore = () => {
      renameSync(cached, dist);
      moved = true;
    };
    // Only non-catalog builds should merge old sitemap URLs. The image
    // optimizer works in a separate scratch tree, independent of Astro.
    if (!catalog) restore();
    const rootDir = catalog ? cached : dist;
    const entry = diagramEntry(rootDir, baseline);
    const [assets] = await together([
      imageDelta(dir, images, baseline, env),
      Promise.resolve().then(() => build(slugs, entry && { root: rootDir, ...entry })),
    ]);
    if (catalog) restore();
    return await overlay(dist, partial, baseline, change, assets);
  } catch {
    // Never present a partial result or a previous dist to the full builder.
    if (existsSync(dist)) renameSync(dist, moved ? cached : join(pages, "rejected-dist"));
    if (existsSync(partial)) renameSync(partial, join(pages, "rejected-output"));
    return null;
  }
}

export async function renderScope(dir, slug, env = process.env, entry) {
  const options = { cwd: dir, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: {
    ...env, ZICODE_INCREMENTAL: "1", ZICODE_ONLY_SLUGS: slug, ZICODE_SKIP_BLOG: "0", ZICODE_INCLUDE_NOVEL: "0",
  } };
  const astro = join(dir, "node_modules/astro/bin/astro.mjs");
  const args = entry
    ? [fileURLToPath(new URL("./astro-client.mjs", import.meta.url)), entry.root, entry.path, entry.sha256]
    : [astro, "build", "--outDir", "dist-inc"];
  const result = await run(process.execPath, args, options);
  return result.stdout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , action, pages] = process.argv;
  const dir = process.cwd(), sha = process.env.GITHUB_SHA;
  if (action === "record") await recordBaseline(pages, sha, join(dir, "public"));
  else if (action === "build") {
    const result = await incremental({ dir, root: resolve(dir, ".."), prefix: "astro-site/", sha, pages,
      build: (slug, entry) => renderScope(dir, slug, process.env, entry) });
    if (!result) console.log("Full build required");
    else {
      await auditScope(dir);
      console.log("Incremental Astro", { rendered: result.rendered, changed: result.changed.length, removed: result.removed.length });
    }
  } else incompatible();
}
