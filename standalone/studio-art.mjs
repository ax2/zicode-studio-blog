import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fail, fingerprint } from "./files.mjs";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const unavailable = "blog_image_unavailable";
const modelErrors = new Set([
  "module_model_output_truncated",
  "module_model_request_timeout",
  "module_model_access_denied",
  "module_model_provider_rejected",
  "module_model_proxy_unreachable",
  "module_model_request_failed",
  "studio_models_vault_unavailable",
]);

// Read only the optional public image binding. The SDK projects the text binding.
export function imageBinding(root, scene) {
  if (process.platform !== "win32") return;
  const key = createHash("sha256").update(scene).digest("hex").slice(0, 32);
  const path = join(root || join(homedir(), ".zicode"), "scenes", key, "standalone-settings.json");
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > 4 * 1024 * 1024) return null;
    const doc = JSON.parse(readFileSync(path, "utf8"));
    if (doc.version !== 1 || doc.scene !== scene || !doc.catalog) return null;
    const binding = doc.catalog.blogImage;
    if (binding === undefined || binding?.selection === null) return;
    const { selection, effective } = binding;
    if (!effective || selection.provider !== effective.provider || selection.modelId !== effective.modelId ||
        effective.provider !== "openai-studio" || !/^[a-zA-Z0-9.-]{1,128}$/.test(effective.modelId) ||
        !/^[a-f0-9]{64}$/.test(effective.fingerprint)) return null;
    return { provider: effective.provider, modelId: effective.modelId, fingerprint: effective.fingerprint };
  } catch { return null; }
}

function discover(root, scene) {
  if (process.platform !== "win32") return;
  const key = createHash("sha256").update(scene).digest("hex").slice(0, 32);
  const path = join(root || join(homedir(), ".zicode"), "scenes", key, "blog-art-v1.json");
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > 1024) return;
    const peer = JSON.parse(readFileSync(path, "utf8"));
    if (peer.scene === scene && [peer.id, peer.proof, peer.client].every(v => typeof v === "string" && uuid.test(v)))
      return peer;
  } catch { /* Older desktop or no active scene. */ }
}

// Wait for the desktop greeting before revealing any prompt. Never replay
// a submitted request, including after a disconnect or an ambiguous timeout.
function exchange(peer, payload, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = createConnection("\\\\.\\pipe\\zicode-blog-art-" + peer.id);
    let sent = false;
    let buffer = "";
    function finish(error, value) {
      signal?.removeEventListener("abort", abort);
      socket.destroy();
      if (error) reject(Error(error));
      else resolve(value);
    }
    const abort = () => finish(unavailable);
    signal?.addEventListener("abort", abort, { once: true });
    socket.setTimeout(3000, abort);
    socket.on("error", err => finish(!sent && ["EBUSY", "ENOENT"].includes(err.code) ? "busy" : unavailable));
    socket.once("close", abort);
    socket.setEncoding("utf8").on("data", chunk => {
      buffer += chunk;
      if (buffer.length > (sent ? (payload?.raster ? 8 * 1024 * 1024 : 262144) : 37)) return abort();
      if (!buffer.endsWith("\n")) return;
      if (!sent) {
        if (buffer !== peer.proof + "\n") return abort();
        if (!payload) return finish(null, true);
        sent = true;
        buffer = "";
        socket.setTimeout(155000);
        socket.write(JSON.stringify({ client: peer.client, ...payload }) + "\n");
        return;
      }
      try {
        const result = JSON.parse(buffer);
        if (["blog_image_denied", "blog_image_changed", "blog_image_invalid_drawing"].includes(result.error)) return finish(result.error);
        if (modelErrors.has(result.error)) return finish("blog_" + result.error);
        if (payload.raster) {
          if (typeof result.text === "string" && result.text.startsWith("data:image/png;base64,iVBORw0KGgo"))
            return finish(null, result.text);
          return finish("blog_image_invalid_drawing");
        }
        if (typeof result.text === "string" && result.text.length <= 64000) return finish(null, result.text);
      } catch { /* Do not return provider or transport errors. */ }
      abort();
    });
  });
}

export async function studioArt(message, snapshot, root, raster = false) {
  const { modelId, provider, fingerprint: mark } = snapshot.effective;
  const peer = discover(root, snapshot.scene);
  const writing = message.action === "articleModel" || message.action === "generateArticle";
  const probe = message.action === (writing ? "articleModel" : "imageModel");
  const label = [snapshot.effective.alias, provider + " / " + modelId].filter(Boolean).join(" · ");
  if (peer && (!writing || (peer.writing === true && !raster)) && /^[a-f0-9]{64}$/.test(mark)) {
    const revision = fingerprint([snapshot.scene, peer.id, mark, writing ? "article" : raster ? "image" : "vector"]);
    if (!probe && (message.action !== (writing ? "generateArticle" : "generateImage") || message.approved !== true ||
        message.confirmationId !== revision || typeof message.text !== "string" ||
        !message.text.trim() || message.text.length > 4000)) fail("blog_image_changed");
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const value = await exchange(peer, probe ? null : { fingerprint: mark, prompt: message.text, ...(raster && { raster }), ...(writing && { writing }) }, message.signal);
        return probe ? { label, ready: true, vector: !raster && !writing, desktop: true, revision } : value;
      } catch (error) {
        if (error.message !== "busy") {
          if (!probe) throw error;
          break;
        }
        await delay(50);
      }
    }
  }
  if (!probe) fail(unavailable);
  return { label: modelId, ready: false };
}
