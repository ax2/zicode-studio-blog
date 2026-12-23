import { execFileSync } from "node:child_process";
import { createServer } from "node:https";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkFiles, checkedBytes, digest, fail, inspect, limits } from "./files.mjs";
import { listen, localHost, send } from "./http.mjs";

// Trust is confined to the receiver for this session. Nothing is installed in the OS trust store.
export function localCertificate(scratch) {
  const temp = mkdtempSync(join(scratch, "tls-"));
  try {
    const gitOpenSSL = join(process.env.ProgramFiles || "C:/Program Files", "Git/usr/bin/openssl.exe");
    const openssl = process.platform === "win32" && existsSync(gitOpenSSL) ? gitOpenSSL : "openssl";
    execFileSync(openssl, [
      "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "2",
      "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
      "-keyout", "key.pem", "-out", "cert.pem",
    ], { cwd: temp, windowsHide: true, timeout: 20000, stdio: "pipe" });
    return { key: readFileSync(join(temp, "key.pem")), cert: readFileSync(join(temp, "cert.pem")) };
  } catch { fail("blog_local_tls_unavailable"); }
  finally { rmSync(temp, { recursive: true, force: true }); }
}

export function artifact(dir, site, revision, include = () => true) {
  const files = inspect(dir).filter(include);
  checkFiles(files);
  const manifest = Buffer.from(JSON.stringify({ format: 1, site, revision, files }));
  if (manifest.length > limits.manifest) fail("blog_publish_too_large");
  return { id: digest(manifest), manifest, dir, files };
}

// Only a reviewed snapshot can be fetched. File indices keep HTTP paths independent of filenames.
export async function openOrigin(tls, snapshot) {
  const server = createServer(tls, (req, res) => {
    if (!localHost(req) || req.method !== "GET") return res.writeHead(403).end();
    const base = "/" + snapshot.id + "/";
    if (req.url === base + "manifest.json") return send(res, snapshot.manifest);
    const index = req.url.startsWith(base) ? req.url.slice(base.length) : "";
    if (!/^(0|[1-9]\d{0,4})$/.test(index) || !snapshot.files[index]) return res.writeHead(404).end();
    try { send(res, checkedBytes(snapshot.dir, snapshot.files[index]), "application/octet-stream"); }
    catch { res.writeHead(409).end(); }
  });
  return listen(server, 0, "https");
}
