import { sign, verify } from "node:crypto";
import { digest, fail } from "../files.mjs";
import { isDigest, maxManifest, validateManifest } from "./manifest.mjs";

export const maxMessage = 8192;
export const validity = 24 * 60 * 60 * 1000;
const versionOrEmpty = value => value === null || isDigest(value);
const invalid = () => fail("blog_deploy_invalid");
const json = bytes => {
  try { return JSON.parse(bytes); } catch { invalid(); }
};

// The relay cannot approve releases or issue receipts. Sign the exact JSON payload,
// including its purpose and channel, with separate Ed25519 identities for both roles.
export function envelope(key, type, channel, fields) {
  if (key?.asymmetricKeyType !== "ed25519") fail("blog_deploy_config");
  const payload = JSON.stringify({ format: 1, type, channel, ...fields });
  const signature = sign(null, Buffer.from(payload), key).toString("base64");
  return Buffer.from(JSON.stringify({ payload, signature }));
}

function open(raw, keys, type, channel) {
  if (!raw || raw.length > maxMessage) invalid();
  const { payload, signature } = json(raw) ?? {};
  if (typeof payload !== "string" || typeof signature !== "string" ||
      !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
      !raw.equals(Buffer.from(JSON.stringify({ payload, signature })))) invalid();
  const bytes = Buffer.from(signature, "base64");
  if (bytes.toString("base64") !== signature || !keys.some(key =>
    key.asymmetricKeyType === "ed25519" && verify(null, Buffer.from(payload), key, bytes))) invalid();
  const result = json(payload);
  if (result?.format !== 1 || result.type !== type || result.channel !== channel) invalid();
  return result;
}

export async function command(config, signal) {
  const object = await config.store.read("channel.json", maxMessage, signal);
  if (!object) return null;
  const data = open(object.bytes, config.publishers, "release", config.channel);
  if (!isDigest(data.version) || !versionOrEmpty(data.before) || !versionOrEmpty(data.parent) ||
      !Number.isSafeInteger(data.sequence) || data.sequence < 1 ||
      (data.sequence === 1) !== (data.parent === null) || (data.sequence === 1 && data.before !== null) ||
      !["publish", "rollback"].includes(data.operation) ||
      !Number.isSafeInteger(data.issued) || data.issued < 0 || !Number.isSafeInteger(data.expires) ||
      data.expires - data.issued !== validity || data.before === data.version) invalid();
  return { ...data, id: digest(object.bytes), etag: object.etag };
}

export function verifiedReceipt(config, bytes) {
  const ack = open(bytes, [config.receiver], "receipt", config.channel);
  if (!isDigest(ack.id) || !Number.isSafeInteger(ack.sequence) || ack.sequence < 1 ||
      !versionOrEmpty(ack.previous) || !versionOrEmpty(ack.current) ||
      !Number.isSafeInteger(ack.at) || ack.at < 0 || !Number.isSafeInteger(ack.files) || ack.files < 0 ||
      (ack.current === null) !== (ack.files === 0) ||
      !["verified", "rejected"].includes(ack.state) || !["loopback", "https"].includes(ack.probe)) invalid();
  const validCount = n => Number.isInteger(n) && n >= 1 && n <= 13;
  if (ack.checks !== undefined && (ack.state !== "verified" || !validCount(ack.checks) || ack.checks > ack.files)) invalid();
  if (ack.failedCheck !== undefined && (ack.state !== "rejected" || !validCount(ack.failedCheck))) invalid();
  return ack;
}

export async function remoteStatus(config, signal) {
  const next = await command(config, signal);
  if (!next) return { state: "empty", current: null, sequence: 0, id: null, previous: null };
  const { id, sequence, version, operation, etag, before, expires } = next;
  const result = { id, sequence, version, operation, etag, expires };
  const receipt = await config.store.read("receipts/" + id, maxMessage, signal);
  if (!receipt) return { ...result, current: before, state: "pending" };
  const ack = verifiedReceipt(config, receipt.bytes);
  if (ack.id !== id || ack.sequence !== sequence ||
      ack.current !== (ack.state === "verified" ? version : before) ||
      (ack.state === "verified" && (ack.previous !== before || ack.files < 1))) invalid();
  const { current, previous, state, at, files, probe, error, checks, failedCheck } = ack;
  return { ...result, current, previous, state, at, files, probe,
    ...(checks && { checks }), ...(failedCheck && { failedCheck }),
    ...(typeof error === "string" && /^blog_[a-z_]{1,48}$/.test(error) ? { error } : {}) };
}

export async function readManifest(config, id, signal) {
  if (!isDigest(id)) invalid();
  const object = await config.store.read("manifests/" + id, maxManifest, signal);
  if (!object || digest(object.bytes) !== id) fail("blog_pull_mismatch");
  const manifest = json(object.bytes);
  if (!object.bytes.equals(Buffer.from(JSON.stringify(manifest)))) invalid();
  validateManifest(manifest, config.channel, config.exclude);
  return manifest;
}

export function publicStatus({ etag, ...status }) {
  return status;
}

// Bound both memory and simultaneous object requests. Wait for in-flight workers
// before cleaning up the stage directory or reporting cancellation.
export async function parallel(items, work, signal, count = 4) {
  const controller = new AbortController();
  const group = AbortSignal.any([controller.signal, signal]);
  let cursor = 0;
  async function consume() {
    while (cursor < items.length) {
      group.throwIfAborted();
      const item = items[cursor++];
      try { await work(item, group); }
      catch (error) { controller.abort(error); throw error; }
    }
  }
  await Promise.allSettled(Array.from({ length: count }, consume));
  group.throwIfAborted();
}
