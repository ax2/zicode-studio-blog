import { build } from "vite";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { project } from "./worker.mjs";

export const output = join(project, ".cache/standalone");
export const client = join(output, "client");
export const renderer = join(output, "renderer/render.mjs");

export async function bundle({ clientOnly = false, rendererOnly = false, clientDir = client } = {}) {
  const settings = { configFile: false, logLevel: "warn", publicDir: false };
  if (!clientOnly) {
    await build({
      ...settings, root: project,
      build: {
        ssr: join(project, "standalone/render.ts"), outDir: join(output, "renderer"),
        emptyOutDir: true, rollupOptions: { output: { entryFileNames: "render.mjs" } },
      },
    });
  }
  if (!rendererOnly) {
    await build({
      ...settings, root: join(project, "standalone/ui"),
      resolve: { alias: { "@zicode/studio-sdk": join(project, "sdk/dev.ts") } },
      build: { target: "es2022", outDir: clientDir, emptyOutDir: true },
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await bundle({ rendererOnly: process.argv.includes("--renderer") });
}
