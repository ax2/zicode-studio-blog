import { readFileSync, lstatSync } from "node:fs";
import { readStudioSettings, requestAppModel } from "../sdk/standalone-settings-server.js";
import { fail, fingerprint, MiB } from "./files.mjs";
import { imageBinding, studioArt } from "./studio-art.mjs";
import { checkImage } from "./worker.mjs";

// The Studio snapshot is a public reference only. No inference credentials
// or endpoints are taken from the workspace, web client or desktop profile.
export async function imageModel(message, env = process.env) {
  const snapshot = await readStudioSettings("blog", env.ZICODE_STUDIO_SETTINGS_ROOT, env.ZICODE_STUDIO_SCENE);
  if (snapshot.invalidPreferences) fail("blog_image_changed");
  const choices = snapshot.preferences?.choices ?? {};
  const writing = message.action === "articleModel" || message.action === "generateArticle";
  const raster = !writing && !!snapshot.resolved?.image;
  const kind = raster ? "image" : "text";
  const target = snapshot.resolved?.[kind];
  if (!writing && !raster && (choices.image?.mode === "studio" || (!choices.image && snapshot.imageSelection && !imageBinding(env.ZICODE_STUDIO_SETTINGS_ROOT,snapshot.scene)))) {
    if(message.action==="imageModel")return {label:"",ready:false};
    fail("blog_image_changed");
  }
  if (choices[kind]?.mode === "local" && target) {
    const revision=fingerprint([snapshot.scene,kind,target.fingerprint,snapshot.preferences.revision,writing]);
    const label=target.alias+" · "+target.modelId+" · "+new URL(choices[kind].endpoint).host;
    if (message.action === "articleModel" || message.action === "imageModel") return {ready:true,label,revision,vector:!raster && !writing};
    if (message.approved!==true || message.confirmationId!==revision || !["generateArticle","generateImage"].includes(message.action) ||
        typeof message.text!=="string" || !message.text.trim() || message.text.length>4000)fail("blog_image_changed");
    try {
      const result=await requestAppModel("blog",kind,{prompt:message.text,confirmed:true,expectedRevision:snapshot.preferences.revision,
        expectedModelFingerprint:target.fingerprint,signal:message.signal},env.ZICODE_STUDIO_SETTINGS_ROOT,snapshot.scene);
      if (raster && (await checkImage(Buffer.from(result.text.split(",")[1],"base64")))!=="png") fail("blog_image_invalid");
      return result.text;
    } catch {fail("blog_image_generation");}
  }
  const shared = snapshot.status === "shared" && snapshot.effective;
  if (message.action === "articleModel" || message.action === "generateArticle") {
    if (shared) return studioArt(message, snapshot, env.ZICODE_STUDIO_SETTINGS_ROOT);
    if (message.action === "articleModel") return { label: "", ready: false };
    fail("blog_image_unavailable");
  }
  const model = env.ZICODE_BLOG_IMAGE_MODEL || shared?.modelId;
  // A legacy endpoint is only a last resort on an unconfigured workbench.
  const url = !shared && !raster && !choices.image && !choices.text && !snapshot.selection && !snapshot.imageSelection
    ? env.ZICODE_BLOG_IMAGE_URL : undefined;
  if (!url && snapshot.status === "shared") {
    const image = snapshot.resolved?.image || (choices.image ? undefined : imageBinding(env.ZICODE_STUDIO_SETTINGS_ROOT, snapshot.scene));
    if (image === null) {
      if (message.action !== "imageModel") fail("blog_image_changed");
      return { label: "", ready: false };
    }
    if (image || shared) return studioArt(message, { ...snapshot, effective: image ?? shared }, env.ZICODE_STUDIO_SETTINGS_ROOT, !!image);
  }
  if (!url || !model) {
    if (message.action !== "imageModel") fail("blog_image_unavailable");
    return { label: model ?? "", ready: false };
  }
  const endpoint = new URL(url);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !(endpoint.protocol === "https:" || (endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1")))
    fail("blog_image_unavailable");
  const vector = endpoint.pathname.endsWith("/chat/completions");
  const revision = fingerprint([endpoint.href, model, shared?.fingerprint]);
  if (message.action === "imageModel") return { ready: true, vector, revision, label: model + " · " + endpoint.host };
  if (message.action !== "generateImage" || message.approved !== true ||
      message.confirmationId !== revision || typeof message.text !== "string" ||
      !message.text.trim() || message.text.length > 4000) fail("blog_image_changed");
  try {
    const headers = { "Content-Type": "application/json" };
    const key = env.ZICODE_BLOG_IMAGE_KEY_FILE;
    if (key) {
      const info = lstatSync(key);
      if (!info.isFile() || info.nlink !== 1 || info.size > 8192) fail("blog_image_invalid");
      headers.Authorization = "Bearer " + readFileSync(key, "utf8").trim();
    }
    const timeout = AbortSignal.timeout(120000);
    const result = await fetch(endpoint, {
      method: "POST", headers, redirect: "error", signal: message.signal ? AbortSignal.any([timeout, message.signal]) : timeout,
      body: JSON.stringify(vector ? { model, messages: [{ role: "user", content: message.text }] }
        : { model, prompt: message.text, n: 1 }),
    });
    if (!result.ok || !result.body) {
      await result.body?.cancel();
      fail("blog_image_invalid");
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of result.body) {
      total += chunk.length;
      if (total > 12 * MiB) fail("blog_image_invalid");
      chunks.push(chunk);
    }
    // Never follow a URL supplied by a model.
    const response = JSON.parse(Buffer.concat(chunks));
    if (vector) {
      const text = response.choices?.[0]?.message?.content;
      if (typeof text !== "string" || text.length > 64000) fail("blog_image_invalid");
      return text;
    }
    const encoded = response.data?.[0]?.b64_json;
    if (typeof encoded !== "string") fail("blog_image_invalid");
    const data = Buffer.from(encoded, "base64");
    if (!data.length || data.length > 8 * MiB || data.toString("base64") !== encoded) fail("blog_image_invalid");
    const ext = await checkImage(data);
    if (!["png", "jpg", "webp"].includes(ext)) fail("blog_image_invalid");
    return "data:image/" + (ext === "jpg" ? "jpeg" : ext) + ";base64," + encoded;
  } catch { fail("blog_image_generation"); }
}
