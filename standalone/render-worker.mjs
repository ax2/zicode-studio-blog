import { workerData, parentPort } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { bytes, writeNew } from "./files.mjs";

try {
  const { renderer, dir, paths, picks, name, framework, collection, out } = workerData;
  const { render } = await import(pathToFileURL(renderer));
  const articles = paths.map(path => ({ path, text: bytes(dir, collection + "/" + path).toString() }));
  const result = render({ name, framework, collection, articles, picks });
  for (const [file, html] of result.pages) writeNew(out, file, html);
  for (const [file, source] of result.images) writeNew(out, file, bytes(dir, source));
  writeNew(out, "journal.css", readFileSync(new URL("./theme.css", import.meta.url)));
  parentPort.postMessage({ posts: result.posts });
} catch (error) {
  const code = error.code === "ENOENT" ? "blog_asset_missing" : error.code === "EEXIST" ? "blog_build_route" : error.message;
  parentPort.postMessage({ error: /^blog_\w+$/.test(code) ? code : "blog_build_metadata" });
}
