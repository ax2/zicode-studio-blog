// Only the operator's commissioning process can consume a pre-fetched GitHub
// snapshot. A profile or a website cannot enable this mode. The pinned release
// and the normal signature, policy, byte, sequence, and HTTPS checks all apply.
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { digest, fail, jsonFile, resolveFile } from "../files.mjs";
import { configuration } from "./config.mjs";
import { blockReader, decodeIndex, maxIndex } from "./github.mjs";
import { isDigest } from "./manifest.mjs";
import { maxMessage } from "./protocol.mjs";

const invalid = () => fail("blog_deploy_invalid");

export function initialStore(config, id) {
  if (!isDigest(id) || !config.publicUrl || config.protectArticles !== true) invalid();
  const dir = config.root + ".install-" + id;
  const blocks = new Map();
  let parts;
  async function load(name, max, signal) {
    const path = resolveFile(dir, name);
    if (lstatSync(path).size > max) invalid();
    const bytes = await readFile(path, { signal });
    if (bytes.length > max) invalid();
    return bytes;
  }
  const file = blockReader(blocks, key => parts?.get(key),
    (sha, max, signal) => load("block-" + sha, max, signal));
  return {
    releaseBuffers: () => blocks.clear(),
    async read(key, max, signal) {
      if (key === "channel.json") {
        const bytes = await load(key, Math.min(max, maxMessage), signal);
        if (digest(bytes) !== id) invalid();
        return { bytes };
      }
      if (key.startsWith("manifests/")) {
        const version = key.slice("manifests/".length);
        if (!isDigest(version)) invalid();
        const raw = await load("version-" + version + ".json", maxIndex, signal);
        const index = decodeIndex(config, raw, version, sha => existsSync(join(dir, "block-" + sha)));
        if (index.bytes.length > max) invalid();
        parts = index.parts;
        return { bytes: index.bytes };
      }
      if (key.startsWith("blobs/")) return file(key.slice("blobs/".length), max, signal);
      if (key === "receipts/" + id) {
        // The transaction has already persisted the signed receipt. It remains
        // pending on GitHub until relayed by the operator or enrolled receiver.
        const state = jsonFile(config.root, "state.json");
        if (state.id !== id || typeof state.receipt !== "string") invalid();
        const bytes = Buffer.from(state.receipt);
        if (bytes.length > max) invalid();
        return { bytes };
      }
      invalid();
    },
    async write() { invalid(); },
  };
}

export function initialReceiver(path, id, parent = null) {
  if (!isDigest(id) || (parent !== null && (!isDigest(parent) || parent === id))) invalid();
  const profile = digest(readFileSync(path));
  const config = configuration(path, "receiver", undefined, true);
  const installed = join(config.root, "state.json");
  config.store = initialStore(config, id);
  let online = false;
  return {
    config,
    async poll(server, signal) {
      if (!online) {
        const state = jsonFile(config.root, "state.json");
        // An installer retry or acceptance build needs an explicit, matching
        // signed predecessor. Normal restarts never search for staged jobs.
        if (state.sequence === 0 && parent !== null) invalid();
        if (state.sequence === 0 || (parent && state.id === parent && !existsSync(config.credentialPath))) {
          const result = await server.poll(signal);
          if (result.id !== id) invalid();
          return result;
        }
        // receiver() verifies the saved signature and all active files before
        // listening. After a restart, no initial download or replay is needed.
        if (!existsSync(config.credentialPath)) return { state: "awaiting_enrollment" };
        if (!existsSync(installed) || digest(readFileSync(path)) !== profile) fail("blog_deploy_config");
        config.store = configuration(path, "receiver").store;
        online = true;
      }
      return server.poll(signal);
    },
  };
}
