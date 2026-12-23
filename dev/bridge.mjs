import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";

const MiB = 1024 * 1024;
const maxArticle = 8 * MiB; // native/src/site.rs checks each UTF-8 article separately.
const maxRequest = 4 * MiB;
const maxPending = 32;
// Two revisions plus metadata. JSON can escape a single control byte as \u0000.
const metadataLimit = 64 * 1024;
const maxSaveRequest = 2 * maxArticle * 6 + metadataLimit;

function validLargeSave(request) {
  if (request?.action !== "save") return false;
  const { text, expected, ...metadata } = request;
  return typeof text === "string" && Buffer.byteLength(text) <= maxArticle &&
    (expected == null || (typeof expected === "string" && Buffer.byteLength(expected) <= maxArticle)) &&
    Buffer.byteLength(JSON.stringify(metadata)) <= metadataLimit;
}

export function nativeBridge() {
  return {
    name: "studio-blog-native",
    configureServer(server) {
      const exe = resolve(process.env.CARGO_TARGET_DIR || "native/target", "debug",
        process.platform === "win32" ? "studio-blog-dev.exe" : "studio-blog-dev");
      const host = spawn(exe, [], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
      const pending = [];
      let inFlightBytes = 0;
      let closed = false;
      function stop() {
        closed = true;
        for (const res of pending.splice(0)) res.writeHead(503).end();
      }
      host.on("error", stop).on("exit", stop);
      host.stdin.on("error", stop);
      server.httpServer?.once("close", () => host.stdin.end());
      createInterface({ input: host.stdout }).on("line", line => {
        pending.shift()?.writeHead(200, { "Content-Type": "application/json" }).end(line);
      });
      server.middlewares.use("/__studio/blog", async (req, res) => {
        if (closed) return res.writeHead(503).end();
        if (req.method !== "POST" || req.headers["content-type"] !== "application/json" ||
            !/^127\.0\.0\.1:\d+$/.test(req.headers.host) || req.headers.origin !== "http://" + req.headers.host)
          return res.writeHead(403).end();
        let length = 0;
        res.once("close", () => { inFlightBytes -= length; });
        try {
          const parts = [];
          for await (const chunk of req) {
            if (length + chunk.length > maxSaveRequest) return res.writeHead(413).end();
            // Keep the original queue's total byte budget even for concurrent saves.
            if (inFlightBytes + chunk.length > maxPending * maxRequest) return res.writeHead(503).end();
            length += chunk.length;
            inFlightBytes += chunk.length;
            parts.push(chunk);
          }
          const request = JSON.parse(Buffer.concat(parts).toString());
          if (length > maxRequest && !validLargeSave(request)) return res.writeHead(413).end();
          if (closed || pending.length >= maxPending) return res.writeHead(503).end();
          const line = JSON.stringify(request) + "\n";
          pending.push(res);
          host.stdin.write(line);
        } catch { res.writeHead(400).end(); }
      });
    },
  };
}
