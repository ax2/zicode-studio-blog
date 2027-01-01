import { studioSettingsHandler } from "../sdk/standalone-settings-server.js";
import { createServer } from "node:http";
import { join } from "node:path";
import { client } from "./bundle.mjs";
import { directory, fail, jsonFile, MiB, writeJson } from "./files.mjs";
import { listen, localHost, send, staticFile } from "./http.mjs";
import { workspace } from "./workspace.mjs";

const largeRequest = 2 * 8 * MiB * 6 + 65536;
const type = "application/json";

function validSize(request, length) {
  if (request?.action === "importImage") return length <= 12 * MiB;
  if (length <= 4 * MiB) return true;
  if (!["save", "prepareAstroBuild", "prepareHugoBuild"].includes(request?.action)) return false;
  const { expected, text, ...fields } = request;
  return typeof text === "string" && Buffer.byteLength(text) <= 8 * MiB &&
    (expected == null || (typeof expected === "string" && Buffer.byteLength(expected) <= 8 * MiB)) &&
    Buffer.byteLength(JSON.stringify(fields)) <= 65536;
}

function profile(root, ids, site, value) {
  if (site && !ids.includes(site)) fail("blog_site_changed");
  const name = (site || "library") + ".json";
  const dir = directory(join(root, "profiles"));
  if (!value) {
    const existing = jsonFile(dir, name);
    if (existing) return existing;
  }
  const { wechat = {}, blog = {} } = value || {};
  if (wechat.appSecret || blog.password || blog.resetHostKey) fail("blog_local_secrets_disabled");
  const text = value => typeof value === "string" ? value.slice(0, 2048) : "";
  const config = {
    wechat: {
      appId: text(wechat.appId), siteUrl: text(wechat.siteUrl), author: text(wechat.author), appSecretSet: false,
      thumbImagePath: text(wechat.thumbImagePath) || null, openComment: wechat.openComment === true,
      fansCanComment: wechat.fansCanComment === true,
    },
    blog: {
      host: text(blog.host), username: text(blog.username), passwordSet: false,
      remoteDir: text(blog.remoteDir), sourceDir: text(blog.sourceDir) || null,
    },
  };
  if (!value) return config;
  writeJson(dir, name, config);
  return { ok: true };
}

export async function host(options, clientDir = client) {
  const settings = studioSettingsHandler("blog");
  const app = await workspace(options);
  let pending = 0;
  let inflight = 0;
  const editor = createServer(async (req, res) => {
    if (!localHost(req)) return res.writeHead(403).end();
    if (req.url === "/__studio/settings" || req.url === "/__studio/model-preferences") return settings(req, res);
    const origin = "http://" + req.headers.host;
    const path = req.url.split("?")[0];
    const config = path === "/v2/articles/config";
    const api = path === "/__studio/blog";
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (path === "/__studio/image" && req.method === "GET") {
      try {
        const params = new URL(req.url, origin).searchParams;
        const name = params.get("name");
        const data = app.image(params.get("site"), name);
        if (!data) return res.writeHead(404).end();
        const extension = name.split(".").at(-1).toLowerCase();
        res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
        return send(res, data, "image/" + ({ svg: "svg+xml", jpg: "jpeg" }[extension] || extension));
      } catch { return res.writeHead(404).end(); }
    }
    if (!config && !api) {
      if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(404).end();
      return staticFile(req, res, clientDir);
    }
    const getProfile = config && req.method === "GET";
    const post = req.method === "POST" && req.headers.origin === origin && req.headers["content-type"] === type;
    if (!getProfile && !post) return res.writeHead(403).end();
    if (getProfile && req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin")
      return res.writeHead(403).end();
    if (pending >= 32) return res.writeHead(503).end();
    let size = 0;
    pending++;
    try {
      if (getProfile) {
        const site = new URL(req.url, origin).searchParams.get("siteRoot");
        return send(res, JSON.stringify(profile(options.home, app.ids(), site)));
      }
      const parts = [];
      for await (const part of req) {
        if (size + part.length > (api ? largeRequest : 65536)) return res.writeHead(413).end();
        if (inflight + part.length > 128 * MiB) return res.writeHead(503).end();
        size += part.length;
        inflight += part.length;
        parts.push(part);
      }
      const request = JSON.parse(Buffer.concat(parts).toString());
      if (!validSize(request, size)) return res.writeHead(413).end();
      if (config) return send(res, JSON.stringify(profile(options.home, app.ids(), request.siteRoot, request)));
      if (typeof request?.action !== "string") return res.writeHead(400).end();
      if (request.action === "generateImage" || request.action === "generateArticle") {
        const control = new AbortController();
        res.once("close", () => control.abort());
        request.signal = control.signal;
      } else delete request.signal;
      const data = await app.invoke(request);
      send(res, JSON.stringify({ data }));
    } catch (error) {
      if (error instanceof SyntaxError) return res.writeHead(400).end();
      const details = error.message?.startsWith("blog_git_diverged:") && error.message.length <= 32768;
      const code = details || /^blog_\w+$/.test(error.message) ? error.message : "blog_local_failed";
      send(res, JSON.stringify({ error: config ? { code } : code }), type, config ? 400 : 200);
    } finally {
      inflight -= size;
      pending--;
    }
  });
  try {
    const listener = await listen(editor, options.port ?? 5181);
    return {
      url: listener.url,
      async close() {
        await listener.close();
        await app.close();
      },
    };
  } catch (error) {
    await app.close();
    throw error;
  }
}
