import { once } from "node:events";
import { createServer } from "node:http";
import { extname } from "node:path";
import { bytes, checkedBytes, mediaType, safeName } from "./files.mjs";

export const loopback = "127.0.0.1";

export async function listen(server, port = 0, protocol = "http") {
  server.listen(port, loopback);
  await once(server, "listening");
  return {
    url: protocol + "://" + loopback + ":" + server.address().port + "/",
    close() {
      const done = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      return done;
    },
  };
}

export function localHost(request) {
  return request.headers.host === loopback + ":" + request.socket.localPort;
}

export function send(res, data, type = "application/json", status = 200) {
  res.writeHead(status, {
    "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer", "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

export function staticFile(req, res, dir, approved) {
  try {
    const path = decodeURIComponent(req.url.split("?")[0].slice(1));
    let name = path.endsWith("/") || !path ? path + "index.html" : path;
    if (!extname(name) && !mediaType(name)) name += "/index.html";
    const type = mediaType(safeName(name));
    if (type && !approved) return send(res, bytes(dir, name), type);
    const entry = approved?.get(name);
    if (type && entry) return send(res, checkedBytes(dir, entry), type);
  } catch { /* Never return absolute paths or file system diagnostics. */ }
  send(res, "Not found", "text/plain", 404);
}

// The editor, private preview and published site never share an origin.
export function serveSite(current, port = 0) {
  let lastId, approved;
  return listen(createServer((req, res) => {
    if (!localHost(req) || !["GET", "HEAD"].includes(req.method)) return res.writeHead(403).end();
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; frame-ancestors http://127.0.0.1:*; base-uri 'none'; form-action 'none'; sandbox");
    try {
      const site = current();
      if (site) {
        res.setHeader("X-Blog-Version", site.id);
        if (lastId !== site.id) {
          approved = new Map(site.files.map(entry => [entry.path, entry]));
          lastId = site.id;
        }
        return staticFile(req, res, site.dir, approved);
      }
    } catch { return send(res, "Site unavailable", "text/plain", 503); }
    send(res, "<!doctype html><html lang=zh-CN><meta charset=utf-8><title>未发布</title><main>尚未发布站点</main></html>", mediaType("index.html"), 404);
  }), port);
}
