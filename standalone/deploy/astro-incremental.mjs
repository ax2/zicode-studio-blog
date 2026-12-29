// Optional build-side adapter for sites implementing ZICODE_INCREMENTAL.
// The signer still receives and rechecks a complete, independent static tree.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, renameSync, copyFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bytes, fingerprint } from "../files.mjs";
import { git } from "../sync.mjs";
import { policy, scanOutput } from "./manifest.mjs";

const run = promisify(execFile);
const required = ["index.html", "blog/index.html", "search-index.json", "rss.xml", "sitemap-index.xml", "sitemap-0.xml"];
// A body-indexing site can change the current search entry, but a different
// catalog or order may imply new/deleted routes and newly scheduled posts.
function searchScope(dir, slug) {
  const rows = JSON.parse(bytes(dir, "search-index.json"));
  if (!Array.isArray(rows) || rows.filter(row => row.slug === slug).length !== 1) incompatible();
  return fingerprint(rows.map(row => row.slug === slug ? slug : row));
}
const incompatible = () => { throw Error("Full Astro build required"); };
const environment = () => [process.version, process.platform, process.arch, process.env.BLOG_TOOL_SHA,
  process.env.IMAGE_OPTIMIZE_MIN_BYTES, process.env.IMAGE_OPTIMIZE_TARGET_MAX_BYTES];
const protectedPath = policy();
const tree = (dir, publicRoot) => scanOutput(dir, (path, unsupported) => !!unsupported || protectedPath(path), undefined, publicRoot);

export async function recordBaseline(pages, sha, publicRoot) {
  const files = await tree(join(pages, "dist"), publicRoot);
  const id = fingerprint([1, sha, environment(), files]);
  writeFileSync(join(pages, "baseline.json"), JSON.stringify({ sha, id }), { flag: "wx" });
}

export async function changedPost(root, prefix, sha) {
  const read = args => git(root, args);
  if (!/^[0-9a-f]{40}$/.test(sha) || await read(["rev-parse", "HEAD"]) !== sha) incompatible();
  const parent = await read(["show", "-s", "--format=%P", sha]);
  if (!/^[0-9a-f]{40}$/.test(parent)) incompatible();
  const paths = (await read(["diff", "--name-only", "--no-renames", "-z", parent, sha])).split("\0").filter(Boolean);
  const [path] = paths;
  if (paths.length !== 1 || !path.startsWith(prefix) ||
      !/^src\/content\/blog\/[a-z0-9-]+\.md$/.test(path.slice(prefix.length))) incompatible();
  const [before, after] = await Promise.all([parent, sha].map(rev => read(["show", rev + ":" + path])));
  const header = text => /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  const meta = header(after);
  if (!meta || meta !== header(before) || /^(?:urlSlug|permalink|private):/m.test(meta)) incompatible();
  const slug = /^slug:[ \t]*["']?([a-z0-9-]+)["']?[ \t]*$/m.exec(meta)?.[1];
  if (!slug || !/^draft:[ \t]*false[ \t]*$/m.test(meta)) incompatible();
  return { parent, slug };
}

// Validate every output before copying any page. New routes, a changed asset
// graph or a publication-date boundary require the original full pipeline.
export async function overlay(dist, partial, baseline, slug) {
  const patch = await scanOutput(partial, path => protectedPath(path));
  const old = new Map(baseline.map(f => [f.path, f.sha256]));
  const target = "blog/" + slug + "/index.html";
  const names = new Set(patch.map(f => f.path));
  if (![...required, target].every(name => names.has(name))) incompatible();
  const changed = [];
  for (const { path, sha256 } of patch) {
    if (!old.has(path)) incompatible();
    if (old.get(path) === sha256) continue;
    if (path === "search-index.json") {
      if (searchScope(dist, slug) !== searchScope(partial, slug)) incompatible();
    } else if (!(path === target || path === "index.html" || path === "rss.xml" ||
        /^blog\/(?:(?:tag|category|column|page)\/.+\/)?index\.html$/.test(path))) incompatible();
    if (readFileSync(join(partial, path), "utf8").includes("ZICODE_INCREMENTAL_SKIP_PAGE")) incompatible();
    changed.push(path);
  }
  for (const name of changed) copyFileSync(join(partial, name), join(dist, name));
  return { rendered: patch.filter(f => f.path.endsWith(".html")).length, files: patch.length, changed };
}

export async function incremental({ dir, root, prefix, sha, pages, build }) {
  const dist = join(dir, "dist"), cached = join(pages, "dist");
  const partial = join(dir, "dist-inc");
  if (existsSync(dist) || existsSync(partial)) incompatible();
  let moved = false;
  try {
    if (existsSync(join(dir, "src/data/studio-site.json")) || existsSync(join(pages, "studio-site-build.json")))
      incompatible();
    const { parent, slug } = await changedPost(root, prefix, sha);
    const saved = JSON.parse(bytes(pages, "baseline.json"));
    if (saved.sha !== parent || bytes(pages, "commit.txt").toString().trim() !== parent) incompatible();
    const baseline = await tree(cached);
    if (saved.id !== fingerprint([1, parent, environment(), baseline])) incompatible();
    renameSync(cached, dist);
    moved = true;
    await build(slug);
    return await overlay(dist, partial, baseline, slug);
  } catch {
    // Never present a partial result or a previous dist to the full builder.
    if (moved) {
      renameSync(dist, cached);
      if (existsSync(partial)) renameSync(partial, join(pages, "rejected-output"));
    }
    return null;
  }
}

export async function renderScope(dir, slug, env = process.env) {
  const options = { cwd: dir, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: {
    ...env, ZICODE_INCREMENTAL: "1", ZICODE_ONLY_SLUGS: slug, ZICODE_SKIP_BLOG: "0", ZICODE_INCLUDE_NOVEL: "0",
  } };
  const astro = join(dir, "node_modules/astro/bin/astro.mjs");
  const result = await run(process.execPath, [astro, "build", "--outDir", "dist-inc"], options);
  return result.stdout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , action, pages] = process.argv;
  const dir = process.cwd(), sha = process.env.GITHUB_SHA;
  if (action === "record") await recordBaseline(pages, sha, join(dir, "public"));
  else if (action === "build") {
    const result = await incremental({ dir, root: resolve(dir, ".."), prefix: "astro-site/", sha, pages,
      build: slug => renderScope(dir, slug) });
    if (!result) console.log("Full build required");
    else {
      for (const args of [["scripts/audit-sitemap.mjs"], ["--test", "scripts/tag-aliases.test.mjs"]])
        await run(process.execPath, args, { cwd: dir });
      console.log("Incremental Astro", result.rendered, result.changed.length);
    }
  } else incompatible();
}
