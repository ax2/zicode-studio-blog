import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bytes, digest } from "../files.mjs";

// This site's isolated diagram loader imports Mermaid dynamically. A content-only
// commit cannot change its layout or lockfile. Reuse the entire hashed entry
// from the verified parent, including Vite's preload map and lazy chunk names.
const entry = /^_astro\/BlogPost\.astro_astro_type_script_index_(\d+)_lang\.[\w-]+\.js$/;
export function diagramEntry(root, files) {
  const candidates = files.filter(file => entry.test(file.path));
  if (candidates.length !== 1) return;
  const file = candidates[0];
  const code = bytes(root, file.path);
  if (digest(code) !== file.sha256) throw Error("Changed client entry");
  const refs = [...code.toString().matchAll(/"\.\/(mermaid\.core|preload-helper)\.([\w-]+)\.js"/g)];
  if (new Set(refs.map(m => m[1])).size !== 2 ||
      !refs.every(m => files.some(f => f.path === "_astro/" + m[1] + "." + m[2] + ".js"))) return;
  return file;
}

export function diagramPlugin(file, code) {
  const index = entry.exec(file.path)?.[1];
  if (!index || digest(code) !== file.sha256) throw Error("Invalid client entry");
  const suffix = "/src/layouts/BlogPost.astro?astro&type=script&index=" + index + "&lang.ts";
  let importer;
  return {
    name: "blog-reuse-diagram-entry",
    enforce: "pre",
    applyToEnvironment: env => env.name === "client",
    resolveDynamicImport(id, from) {
      if (id !== "mermaid" || !from.endsWith(suffix)) return;
      importer = from;
      return { id, external: true };
    },
    generateBundle: {
      order: "pre",
      handler(_, bundle) {
        const chunks = Object.values(bundle).filter(c => c.type === "chunk" && c.facadeModuleId === importer);
        const [chunk] = chunks;
        if (!importer || chunks.length !== 1 || !chunk.isEntry || chunk.imports.length ||
            chunk.dynamicImports.length !== 1 || chunk.dynamicImports[0] !== "mermaid" ||
            bundle[file.path] || Object.values(bundle).some(c => c.type === "chunk" &&
              (c.imports.includes(chunk.fileName) || c.dynamicImports.includes(chunk.fileName))))
          throw Error("Unexpected diagram bundle");
        delete bundle[chunk.fileName];
        chunk.fileName = file.path;
        chunk.code = code.toString();
        bundle[file.path] = chunk;
      },
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , root, path, sha256] = process.argv;
  const plugin = diagramPlugin({ path, sha256 }, bytes(root, path));
  const require = createRequire(resolve("package.json"));
  const { build } = await import(pathToFileURL(require.resolve("astro")));
  // Preserve site build settings. Changing even the page concurrency here
  // invalidates Astro's content store on the first incremental render.
  await build({ outDir: "dist-inc", vite: { plugins: [plugin] } });
}
