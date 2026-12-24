import { workerData, parentPort } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { bytes, writeNew } from "./files.mjs";

try {
  const { renderer, dir, paths, picks, name, framework, collection, out, overlay, missing } = workerData;
  const { render } = await import(pathToFileURL(renderer));
  const articles = paths.map(path => ({
    path, text: overlay?.path === path ? overlay.text : bytes(dir, collection + "/" + path).toString(),
  }));
  const result = render({ name, framework, collection, articles, picks, missing: new Set(missing) });
  if (!out) {
    // Derive the review from the exact same Markdown, visibility and URL rules as the build.
    parentPort.postMessage({ assets: [...new Set(result.images.values())].sort() });
  } else {
    for (const [file, html] of result.pages) writeNew(out, file, html);
    for (const [file, source] of result.images) writeNew(out, file, bytes(dir, source));
    writeNew(out, "journal.css", readFileSync(new URL("./theme.css", import.meta.url)));
    parentPort.postMessage({ posts: result.posts });
  }
} catch (error) {
  const code = error.code === "ENOENT" ? "blog_asset_missing" : error.code === "EEXIST" ? "blog_build_route" : error.message;
  parentPort.postMessage({ error: /^blog_\w+$/.test(code) ? code : "blog_build_metadata" });
}
