import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bytes, digest, fail, fingerprint } from "../files.mjs";
import { git } from "../sync.mjs";
import { auditScope, incremental, recordBaseline, renderScope } from "./astro-incremental.mjs";
import { diagramEntry } from "./astro-client.mjs";
import { acceptPages, packPages, unpackPages } from "./runner-pages.mjs";

const invalid = () => fail("blog_deploy_config");
const dependencies = ["node_modules", ".astro"];

export function cacheKey(dir, sha) {
  return fingerprint([dir, sha, process.version, process.platform, process.arch, process.env.BLOG_TOOL_SHA,
    digest(bytes(dir, "package.json")), digest(bytes(dir, "package-lock.json"))]);
}

export async function checkPush(root, sha, before) {
  const read = args => git(root, args);
  if (!/^[0-9a-f]{40}$/.test(sha) || !/^[0-9a-f]{40}$/.test(before)) invalid();
  const [head, index, diff] = await Promise.all([
    read(["show", "-s", "--format=%H %P", "HEAD"]),
    read(["ls-files", "-s", "-z"]),
    read(["diff", "--name-status", "--no-renames", "-z", before, sha]),
  ]);
  if (head !== sha + " " + before || /(?:^|\0)(?:120000|160000) /.test(index) || !diff) invalid();
  const changes = diff.split("\0");
  const post = /^astro-site\/src\/content\/blog\/.+\.mdx?$/;
  const image = /^astro-site\/public\/(images|heroes|uploads|blog)\/.+\.(avif|webp|png|svg|gif|jpe?g)$/i;
  let posts = 0;
  for (let i = 0; i < changes.length - 1; i += 2) {
    if (!["A", "M"].includes(changes[i])) invalid();
    const path = changes[i + 1];
    if (post.test(path)) posts++;
    else if (!image.test(path)) invalid();
  }
  if (posts > 1) invalid();
}

export async function buildPages({ root, dir, cache, tmp, sha, before },
  npm = (args, env = process.env) => execFileSync("npm", args, { cwd: dir, env, stdio: "inherit" }),
  render = renderScope) {
  // Node invalidates bytecode by version and source. Keep this cache
  // inside the build-only dependencies, never in the transfer or signer.
  const env = { ...process.env, NODE_COMPILE_CACHE: join(dir, "node_modules/.cache/studio-compile") };
  const previous = join(tmp, "previous");
  if (existsSync(cache)) renameSync(cache, previous);
  for (const name of [...dependencies, "dist", "dist-inc", "src/data/studio-site.json"])
    if (existsSync(join(dir, name))) invalid();
  const reuse = existsSync(join(previous, "key")) && bytes(previous, "key").toString() === cacheKey(dir, before) &&
    dependencies.every(name => existsSync(join(previous, name))) && existsSync(join(previous, "files.json"));
  let result;
  if (reuse) {
    for (const name of dependencies) renameSync(join(previous, name), join(dir, name));
    result = await incremental({ root, dir, sha, pages: previous, prefix: "astro-site/",
      build: (slug, entry) => render(dir, slug, env, entry) });
  } else npm(["ci"]);
  if (result) await auditScope(dir);
  else {
    if (existsSync(join(dir, "dist"))) invalid();
    npm(["run", "build"], env);
  }
  if (existsSync(join(dir, ".astro/studio-site-build.json"))) invalid();
  mkdirSync(cache);
  renameSync(join(dir, "dist"), join(cache, "dist"));
  const files = await recordBaseline(cache, sha, join(dir, "public"));
  // Some production builds hard-link public assets into dist. recordBaseline
  // checked their exact twins. Detach them before the next checkout can write.
  if (!result) for (const file of files) {
    const path = join(cache, "dist", file.path);
    if (lstatSync(path).nlink === 1) continue;
    const copy = join(cache, "detached");
    copyFileSync(path, copy);
    renameSync(copy, path);
  }
  const delta = result && process.env.BLOG_FULL_TRANSFER !== "true";
  const sent = packPages(cache, join(tmp, "transfer"), sha, files, delta ? before : null,
    delta ? JSON.parse(bytes(previous, "files.json")) : []);
  // Astro keys its content store on build configuration, including outDir.
  // Prime the incremental configuration once after packing the full output.
  // Exercise both listings and article rendering. Choose a sample from
  // the parent catalog alone, independent of the next push.
  if (!result && files.some(file => file.path === "search-index.json")) {
    const dist = join(cache, "dist");
    try {
      const entry = diagramEntry(dist, files);
      if (entry) {
        const rows = JSON.parse(bytes(dist, "search-index.json"));
        const slug = rows[Math.floor(rows.length / 2)]?.slug;
        if (typeof slug !== "string" || !/^[a-z0-9-]+$/.test(slug) ||
            !files.some(file => file.path === "blog/" + slug + "/index.html")) invalid();
        await render(dir, slug, env, { root: dist, ...entry });
        renameSync(join(dir, "dist-inc"), join(tmp, "warm-output"));
      }
    } catch {
      // The full transfer is complete. Never persist a partially warmed store.
      console.warn("Incremental warm-up failed. The next build will use a fresh cache.");
      console.log(JSON.stringify({ incremental: false, delta: false, files: files.length, sent }));
      return;
    }
  }
  for (const name of dependencies) renameSync(join(dir, name), join(cache, name));
  writeFileSync(join(cache, "files.json"), JSON.stringify(files));
  writeFileSync(join(cache, "commit.txt"), sha + "\n");
  writeFileSync(join(cache, "key"), cacheKey(dir, sha));
  console.log(JSON.stringify({ incremental: !!result, delta: !!delta, files: files.length, sent }));
}

export function checkWorker(target, expected) {
  if (!target || !isAbsolute(target) || !/^[0-9a-f]{64}$/.test(expected)) invalid();
  const exe = process.platform === "win32" ? "studio-blog-dev.exe" : "studio-blog-dev";
  if (digest(readFileSync(join(target, "debug", exe))) !== expected) invalid();
}

async function main() {
  const { GITHUB_WORKSPACE, RUNNER_TEMP: tmp, GITHUB_SHA: sha, BEFORE: before, BLOG_RUNNER_CACHE: cache,
    BLOG_TOOL_SHA: tool, BLOG_WORKER_SHA256: worker } = process.env;
  if (![GITHUB_WORKSPACE, tmp, cache].every(path => path && isAbsolute(path)) || !/^[0-9a-f]{40}$/.test(tool)) invalid();
  const root = GITHUB_WORKSPACE, dir = join(root, "astro-site");
  const staging = join(tmp, "staging"), action = process.argv[2];
  if (action === "accept") return acceptPages(dir, cache, staging, sha);
  await checkPush(root, sha, before);
  if (action === "build") return buildPages({ root, dir, cache, tmp, sha, before });
  if (action !== "prepare") invalid();
  checkWorker(process.env.CARGO_TARGET_DIR, worker);
  await unpackPages(join(tmp, "transfer"), cache, staging, sha, before);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
