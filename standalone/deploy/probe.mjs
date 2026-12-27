import { digest, fail, safeName } from "../files.mjs";
import { exchange } from "./storage.mjs";

// Only operator-selected, relative paths. Neither the publisher nor the
// downloaded site can choose another host or escape a reverse proxy prefix.
export function probePaths(paths = []) {
  if (!Array.isArray(paths) || paths.length > 12) fail("blog_deploy_config");
  const files = new Set(["index.html"]);
  const checklist = [{ name: "index.html", route: "" }];
  for (const path of paths) {
    if (typeof path !== "string" || /[%#]/.test(path)) fail("blog_deploy_config");
    const name = safeName(path.endsWith("/") ? path + "index.html" : path);
    if (files.has(name) || !path || name !== name.normalize("NFC")) fail("blog_deploy_config");
    files.add(name);
    checklist.push({ name, route: path.split("/").map(encodeURIComponent).join("/") });
  }
  return checklist;
}

export function checklist(config, version) {
  return probePaths(config.probePaths).map(({ name, route }) => {
    const file = version.files.get(name);
    if (!file) fail("blog_deploy_probe_missing");
    return { file, route };
  });
}

export async function probe(config, url, next, checks, signal) {
  const check = (bytes, version, file) => {
    if (version !== next.id || bytes.length !== file.bytes || digest(bytes) !== file.sha256)
      fail("blog_deploy_readback");
  };
  // One check at a time keeps the memory bound at a single asset per response.
  for (const [index, { file, route }] of checks.entries()) {
    try {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      const local = await fetch(new URL(route, url), { redirect: "error", signal: stop });
      if (local.status !== 200) fail("blog_deploy_readback");
      check(Buffer.from(await local.arrayBuffer()), local.headers.get("x-blog-version"), file);
      if (config.publicUrl) {
        const target = new URL(route, config.publicUrl);
        if (target.origin !== config.publicUrl.origin || !target.pathname.startsWith(config.publicUrl.pathname))
          fail("blog_deploy_readback");
        const result = await exchange(target, {
          ca: config.probeCA, signal: stop, max: file.bytes,
          headers: { "cache-control": "no-cache", "accept-encoding": "identity" },
        });
        if (result.status !== 200) fail("blog_deploy_readback");
        check(result.bytes, result.headers["x-blog-version"], file);
      }
    } catch {
      // The public receipt only exposes the check's position, never its URL.
      const error = Error("blog_deploy_readback");
      error.failedCheck = index + 1;
      throw error;
    }
  }
  return checks.length;
}
