import { useDesktopProfile } from "../desktop-profile.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as pipeServer } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { imageModel } from "../image-model.mjs";
import { importImage } from "../media.mjs";

test("generation pins the public blog selection, requires confirmation and never follows model URLs", async t => {
  const root = mkdtempSync(join(tmpdir(), "blog-art-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scene = "lab";
  const snapshot = join(root, "scenes", createHash("sha256").update(scene).digest("hex").slice(0, 32));
  mkdirSync(snapshot, { recursive: true });
  const selected = { provider: "local", modelId: "paint" };
  const publish = mark => writeFileSync(join(snapshot, "standalone-settings.json"), JSON.stringify({
    version: 1, scene, locale: "en", theme: "clean", catalog: {
      bindings: { blog: { selection: selected } }, effective: { ...selected, modelId: "other" },
      models: [{ ...selected, name: "Paint", fingerprint: mark.repeat(64) }],
    },
  }));
  publish("a");
  const requests = [];
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  let result = { b64_json: png };
  const service = createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    requests.push(JSON.parse(Buffer.concat(data)));
    res.end(JSON.stringify(req.url.endsWith("completions")
      ? { choices: [{ message: { content: "vector plan" } }] } : { data: [result] }));
  });
  await new Promise(resolve => service.listen(0, "127.0.0.1", resolve));
  t.after(() => service.close());
  const env = { ZICODE_STUDIO_SETTINGS_ROOT: root, ZICODE_STUDIO_SCENE: scene };
  const info = () => imageModel({ action: "imageModel" }, env);
  assert.deepEqual(await info(), { label: "paint", ready: false });
  env.ZICODE_BLOG_IMAGE_URL = "http://127.0.0.1:" + service.address().port + "/image";
  // No fallback to old environment URLs when a Studio choice exists, even offline.
  assert.deepEqual(await info(), { label: "paint", ready: false });
  const clear = () => writeFileSync(join(snapshot,"standalone-settings.json"),JSON.stringify({
    version:1,scene,locale:"en",theme:"clean",catalog:{bindings:{blog:{selection:null}},effective:null,models:[]}
  }));
  env.ZICODE_BLOG_IMAGE_MODEL = "paint";
  clear();
  const { revision } = await info();
  const command = { action: "generateImage", text: "winter forest", confirmationId: revision };
  await assert.rejects(imageModel(command, env), /blog_image_changed/);
  command.approved = true;
  publish("b");
  await assert.rejects(imageModel(command, env), /blog_image_changed|blog_image_unavailable/);
  assert.equal(requests.length, 0);
  clear();
  command.confirmationId = (await info()).revision;
  const uri = await imageModel(command, env);
  assert.deepEqual(requests, [{ model: "paint", n: 1, prompt: "winter forest" }]);
  assert.equal(existsSync(join(root, "public")), false);
  const path = await importImage(root, "astro", uri);
  assert.match(path, /^\/uploads\/[a-f0-9]{64}\.png$/);
  assert.equal(await importImage(root, "astro", uri), path);
  for (result of [{ url: env.ZICODE_BLOG_IMAGE_URL }, { b64_json: "YmFk" }]) {
    await assert.rejects(imageModel(command, env), /blog_image_generation/);
  }
  assert.equal(requests.length, 3);
  env.ZICODE_BLOG_IMAGE_URL += "/chat/completions";
  const chat = await info();
  assert.equal(chat.vector, true);
  assert.equal(await imageModel({ ...command, confirmationId: chat.revision }, env), "vector plan");
  assert.deepEqual(requests[3], { model: "paint", messages: [{ role: "user", content: "winter forest" }] });

  // Both types can work without a desktop. A stale approval cannot switch endpoints.
  mkdirSync(join(snapshot,"agent"),{recursive:true});
  const choice={mode:"local",alias:"Ink",modelId:"brush",endpoint:"http://127.0.0.1:"+service.address().port+"/v1"};
  writeFileSync(join(snapshot,"agent","app-models-blog.json"),JSON.stringify({
    image:choice,text:{...choice,alias:"Writer",modelId:"writer"}
  }));
  await assert.rejects(imageModel(command,env),/blog_image_changed/);
  result={b64_json:png};
  const picture=await info();
  assert.match(picture.label,/Ink/);
  assert.equal(await imageModel({...command,confirmationId:picture.revision},env),uri);
  const writer=await imageModel({action:"articleModel"},env);
  assert.equal(await imageModel({...command,action:"generateArticle",confirmationId:writer.revision},env),"vector plan");
  assert.deepEqual(requests.slice(4).map(r=>r.model),["brush","writer"]);
});

test("Windows Studio discovery, consent, disconnect and changed model", { skip: process.platform !== "win32" }, async t => {
  const root = mkdtempSync(join(tmpdir(), "blog-pipe-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scene = "lab";
  const profile = join(root, "Studio");
  mkdirSync(join(root, "zicode"));
  mkdirSync(profile);
  writeFileSync(join(profile, "profile.json"), "{}");
  writeFileSync(join(root, "zicode", "desktop-profile.json"), JSON.stringify({ schemaVersion: 1, profileRoot: profile }));
  const dir = join(profile, "system", "scenes", createHash("sha256").update(scene).digest("hex").slice(0, 32));
  mkdirSync(dir, { recursive: true });
  const selected = { provider: "local", modelId: "ink" };
  const publish = (mark, blogImage) => writeFileSync(join(dir, "standalone-settings.json"), JSON.stringify({
    version: 1, scene, locale: "en", theme: "clean", catalog: {
      bindings: { blog: { selection: selected } }, effective: null, blogImage,
      models: [{ ...selected, name: "Ink", fingerprint: mark.repeat(64) }],
    },
  }));
  publish("a");
  const peer = { scene, id: randomUUID(), client: randomUUID(), proof: randomUUID() };
  writeFileSync(join(dir, "blog-art-v1.json"), JSON.stringify(peer));
  let proof = peer.proof;
  const requests = [];
  const controller = new AbortController();
  const server = pipeServer(socket => {
    socket.on("error", () => {});
    socket.write(proof + "\n");
    socket.once("data", data => {
      const request = JSON.parse(data);
      requests.push(request);
      if (request.raster) return socket.end(JSON.stringify({ text: "data:image/png;base64,iVBORw0KGgo" + "A".repeat(300000) }) + "\n");
      if (request.prompt === "cancel") return controller.abort();
      if (request.prompt === "drop") return socket.destroy();
      if (request.prompt === "length") return socket.end(JSON.stringify({ error: "module_model_output_truncated" }) + "\n");
      if (request.prompt === "unsafe") return socket.end(JSON.stringify({ error: "private provider details" }) + "\n");
      socket.end(JSON.stringify(request.prompt === "deny" ? { error: "blog_image_denied" } : { text: "plan" }) + "\n");
    });
  });
  await new Promise(resolve => server.listen("\\\\.\\pipe\\zicode-blog-art-" + peer.id, resolve));
  t.after(() => server.close());
  const env = { LOCALAPPDATA: root, ZICODE_STUDIO_SCENE: scene };
  useDesktopProfile(env);
  const info = await imageModel({ action: "imageModel" }, env);
  assert.equal(info.desktop, true);
  assert.equal(info.vector, true);
  assert.equal(JSON.stringify(info).includes(peer.client), false);
  const generate = (text, approved = true) => imageModel({
    action: "generateImage", approved, text, confirmationId: info.revision,
  }, env);
  await assert.rejects(generate("not approved", false), /blog_image_changed/);
  proof = randomUUID();
  await assert.rejects(generate("secret"), /blog_image_unavailable/);
  assert.equal(requests.length, 0);
  proof = peer.proof;
  assert.equal(await generate("sky"), "plan");
  assert.deepEqual(requests[0], { client: peer.client, fingerprint: "a".repeat(64), prompt: "sky" });
  await assert.rejects(generate("deny"), /blog_image_denied/);
  await assert.rejects(generate("drop"), /blog_image_unavailable/);
  await assert.rejects(imageModel({ action: "generateImage", approved: true, text: "cancel",
    confirmationId: info.revision, signal: controller.signal }, env), /blog_image_unavailable/);
  publish("b");
  await assert.rejects(generate("stale"), /blog_image_changed/);
  assert.equal(requests.length, 4);
  publish("a");
  await assert.rejects(generate("length"), /blog_module_model_output_truncated/);
  await assert.rejects(generate("unsafe"), /blog_image_unavailable/);
  const selection = { provider: "openai-studio", modelId: "gpt-image-2" };
  publish("a", { selection, effective: null });
  assert.equal((await imageModel({ action: "imageModel" }, env)).ready, false);
  publish("a", { selection, effective: { ...selection, fingerprint: "c".repeat(64) } });
  await assert.rejects(generate("old approval"), /blog_image_changed/);
  const image = await imageModel({ action: "imageModel" }, env);
  assert.equal(image.vector, false);
  const png = await imageModel({ action: "generateImage", text: "night", approved: true, confirmationId: image.revision }, env);
  assert.ok(png.length > 300000);
  assert.deepEqual(requests.at(-1), { client: peer.client, fingerprint: "c".repeat(64), prompt: "night", raster: true });
  const lookup = () => imageModel({ action: "articleModel" }, env);
  assert.equal((await lookup()).ready, false);
  writeFileSync(join(dir, "blog-art-v1.json"), JSON.stringify({ ...peer, writing: true }));
  const draft = await lookup();
  assert.equal(draft.label, "local / ink");
  assert.equal(draft.ready, true);
  const write = { action: "generateArticle", text: "Write a blog draft in Markdown.\nRain", confirmationId: draft.revision, approved: true };
  await assert.rejects(imageModel({ ...write, approved: false }, env), /blog_image_changed/);
  await assert.rejects(imageModel({ ...write, confirmationId: info.revision }, env), /blog_image_changed/);
  assert.equal(await imageModel(write, env), "plan");
  assert.deepEqual(requests.at(-1), { client: peer.client, fingerprint: "a".repeat(64), prompt: write.text, writing: true });
  publish("b");
  await assert.rejects(imageModel(write, env), /blog_image_changed/);
});
