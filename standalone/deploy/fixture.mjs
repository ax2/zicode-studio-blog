// Test-only, in-memory conditional object storage. No user configuration, no external requests.
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer } from "node:https";
import { join } from "node:path";
import { digest } from "../files.mjs";
import { listen, localHost } from "../http.mjs";
import { localCertificate } from "../origin.mjs";
import { storage } from "./storage.mjs";

export async function fixture(root, tls = localCertificate(root)) {
  const objects = new Map(), calls = [];
  const site = generateKeyPairSync("ed25519");
  const authors = [generateKeyPairSync("ed25519"), generateKeyPairSync("ed25519")];
  const behavior = {};
  const channel = "studio-demo";
  const prefix = "/bucket/" + channel + "/";
  const https = await listen(createServer(tls, async (req, res) => {
    const finish = status => res.writeHead(status).end();
    const { headers } = req;
    const who = /Credential=(publisher|receiver)\//.exec(headers.authorization ?? "")?.[1];
    if (!who || !localHost(req) || !req.url.startsWith(prefix)) return finish(403);
    const key = req.url.slice(prefix.length);
    calls.push({ who, method: req.method, key });
    const old = objects.get(key);
    const etag = old && '"' + digest(old) + '"';
    if (behavior.redirect) return res.writeHead(307, { location: "https://invalid.example/" }).end();
    if (req.method === "GET") {
      if (!old) return finish(404);
      if (behavior.failRead?.(key)) return finish(503);
      return res.writeHead(200, { etag }).end(old);
    }
    if (req.method !== "PUT" || key.startsWith("receipts/") !== (who === "receiver")) return finish(403);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (headers["x-amz-content-sha256"] !== digest(bytes)) return finish(400);
    if (behavior.failWrite?.(key)) return finish(503);
    if (key === "channel.json" && behavior.beforeCommit) await behavior.beforeCommit();
    const latest = objects.get(key);
    if (headers["if-none-match"] === "*" ? latest && !behavior.ignoreCreate :
        !behavior.ignoreMatch && (!latest || headers["if-match"] !== '"' + digest(latest) + '"'))
      return finish(412);
    objects.set(key, bytes);
    if (behavior.disconnect?.(key)) return res.destroy();
    if (key === "channel.json" && behavior.channelResponse) return finish(behavior.channelResponse);
    finish(200);
  }), 0, "https");

  const common = {
    channel, endpoint: https.url + "bucket/", region: "us-east-1", ca: tls.cert,
    receiver: site.publicKey, publishers: authors.map(pair => pair.publicKey),
  };
  const client = (role, pair) => ({
    ...common, signingKey: pair.privateKey,
    store: storage({ ...common, role, credentials: { accessKeyId: role, secretAccessKey: randomUUID() } }),
  });
  return {
    objects, calls, behavior, close: https.close,
    authors: authors.map(pair => client("publisher", pair)),
    server: { ...client("receiver", site), root: join(root, "live"), port: 0 },
  };
}
