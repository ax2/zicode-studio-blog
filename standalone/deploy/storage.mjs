import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import { AwsV4Signer } from "aws4fetch";
import { digest, fail } from "../files.mjs";

// The operator supplies a private bucket/prefix, never a URL from an article or a release.
export function httpsBase(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      !url.pathname.endsWith("/") || !/^\/[a-z0-9._/-]*$/i.test(url.pathname)) fail("blog_deploy_config");
  return url;
}

// No redirects, automatic decompression, or unbounded response bodies. Used for the
// storage adapter and the optional probe FROM the receiver to its own public URL.
export function exchange(url, { method = "GET", headers, body, signal, ca, max }) {
  return new Promise((resolve, reject) => {
    const stop = () => reject(Error("blog_deploy_network"));
    const req = request(url, {
      method, headers, ca, minVersion: "TLSv1.2", rejectUnauthorized: true,
      signal: AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]),
    }, response => {
      const { statusCode: status, headers } = response;
      const chunks = [];
      let length = 0;
      response.on("error", stop);
      if (status < 200 || status >= 300 || method === "HEAD") {
        resolve({ status, headers });
        response.destroy();
        return;
      }
      response.on("data", chunk => {
        length += chunk.length;
        if (length > max) {
          reject(Error("blog_pull_mismatch"));
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on("end", () => resolve({ status, headers, bytes: Buffer.concat(chunks) }));
    });
    req.on("error", stop);
    req.end(body);
  });
}

const probeKey = "conditions-v1";
const validKey = /^(?:channel\.json|conditions-v1|(?:manifests|receipts|blobs)\/[a-f0-9]{64})$/;
export function storage({ endpoint, channel, region, ca, credentials, role }) {
  if (typeof channel !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(channel) ||
      typeof region !== "string" || !/^[a-z0-9-]{1,60}$/.test(region) ||
      !["publisher", "receiver"].includes(role)) fail("blog_deploy_config");
  const base = new URL(channel + "/", httpsBase(endpoint));
  const { accessKeyId, secretAccessKey, sessionToken } = credentials;
  if (typeof accessKeyId !== "string" || !accessKeyId || typeof secretAccessKey !== "string" || !secretAccessKey ||
      (sessionToken != null && typeof sessionToken !== "string")) fail("blog_deploy_config");
  const cache = new Map();
  async function send(method, key, max, signal, body, match) {
    if (!validKey.test(key)) fail("blog_invalid_path");
    const put = method === "PUT";
    if (put && (key.startsWith("receipts/") !== (role === "receiver"))) fail("blog_deploy_config");
    const headers = { "x-amz-content-sha256": digest(body ?? "") };
    if (put) {
      if (match) headers["if-match"] = match;
      else headers["if-none-match"] = "*";
      headers["cache-control"] = "no-store";
      headers["content-type"] = "application/octet-stream";
    }
    const url = new URL(key, base);
    for (let i = 0; i < 3; i++) {
      signal?.throwIfAborted();
      const signer = new AwsV4Signer({ accessKeyId, secretAccessKey, sessionToken, cache, service: "s3",
        region, url, method, headers });
      const signed = await signer.sign();
      let result;
      try {
        result = await exchange(url, { method, headers: Object.fromEntries(signed.headers), signal, ca, max, body });
      } catch (error) {
        if (put && key === "channel.json" && error.message === "blog_pull_mismatch") fail("blog_deploy_uncertain");
        if (error.message !== "blog_deploy_network") throw error;
      }
      const status = result?.status;
      if (status === 200) {
        if (!put && (key === "channel.json" || key === probeKey) &&
            !/^"[^"\r\n]{1,160}"$/.test(result.headers.etag ?? ""))
          fail("blog_deploy_conditions");
        return { bytes: result.bytes, etag: result.headers.etag };
      }
      if (!put && status === 404) return null;
      if (put && status === 412) return null;
      if (put && status === 409 && key !== probeKey) return null;
      if (status === 401 || status === 403) fail("blog_deploy_denied");
      // Resolve a lost channel response by reading the signed command. Repeating
      // the PUT here would hide the uncertain result from the publisher.
      if (put && key === "channel.json")
        fail(!status || (status >= 200 && status < 300) || status === 408 || status >= 500
          ? "blog_deploy_uncertain" : "blog_deploy_network");
      if (status && status < 500 && status !== 429) fail("blog_deploy_network");
      if (i < 2) await delay(250 * (i + 1), null, { signal });
    }
    fail("blog_deploy_network");
  }
  return {
    read: (key, max, signal) => send("GET", key, max, signal),
    write: (key, body, signal, match) => send("PUT", key, 4096, signal, body, match),
    async checkConditions(signal) {
      // Some S3-compatible endpoints silently ignore one or both conditions.
      // Check only after approval, on a fixed harmless marker, before any site data.
      const body = Buffer.from("Studio Blog conditional writes v1\n");
      const marker = await send("GET", probeKey, 128, signal);
      if (!marker) await send("PUT", probeKey, 4096, signal, body);
      const saved = marker ?? await send("GET", probeKey, 128, signal);
      if (!saved?.bytes.equals(body)) fail("blog_deploy_conditions");
      const stale = '"' + (saved.etag[1] === "0" ? "1" : "0").repeat(32) + '"';
      if (await send("PUT", probeKey, 4096, signal, body) ||
          await send("PUT", probeKey, 4096, signal, body, stale)) fail("blog_deploy_conditions");
    },
  };
}

// Verify an existing object after a conditional conflict, including ambiguous
// successful writes whose response was lost. Never overwrite an immutable key.
export async function writeOnce(store, key, bytes, signal) {
  if (await store.write(key, bytes, signal)) return true;
  const saved = await store.read(key, bytes.length, signal);
  if (!saved?.bytes.equals(bytes)) fail("blog_pull_mismatch");
  return false;
}
