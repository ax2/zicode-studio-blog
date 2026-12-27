import { setTimeout as delay } from "node:timers/promises";
import { fail, MiB } from "../files.mjs";
import { exchange } from "./storage.mjs";

const configError = () => fail("blog_deploy_config");
export function githubRepository(name) {
  if (typeof name !== "string" || !/^[a-z\d][a-z\d-]{0,38}\/[a-z\d][a-z\d._-]{0,99}$/i.test(name)) configError();
  return name;
}

export function parseJson(bytes) {
  try { return JSON.parse(bytes); } catch { fail("blog_deploy_invalid"); }
}

// API hosts and request pacing are never taken from the website or profile.
// The second argument is for loopback integration tests.
export function githubApi({ repository, credentials }, { base = "https://api.github.com", ca, interval = 1000 } = {}) {
  const { token } = credentials;
  if (typeof token !== "string" || !/^[A-Za-z0-9_]{10,4096}$/.test(token)) configError();
  const root = base + "/repos/" + githubRepository(repository);
  let nextWrite = 0;
  return async function api(path, signal, { method = "GET", data, raw, missing, conflict, max = MiB } = {}) {
    const headers = {
      "user-agent": "ZiCode-Studio-Blog",
      "accept": raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      "authorization": "Bearer " + token,
      "x-github-api-version": "2026-03-10",
    };
    const write = method !== "GET";
    if (write) {
      headers["content-type"] = "application/json";
      const wait = nextWrite - Date.now();
      if (wait > 0) await delay(wait, null, { signal });
      nextWrite = Date.now() + interval;
    }
    const body = write ? Buffer.from(JSON.stringify(data)) : undefined;
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      let result;
      try {
        result = await exchange(root + path, { method, headers, body, signal, ca, max });
      } catch (error) {
        if (error.message !== "blog_deploy_network") throw error;
      }
      const status = result?.status;
      if (status === 200 || status === 201) return raw ? result.bytes : parseJson(result.bytes);
      if (missing && status === 404) return null;
      if (conflict && (status === 409 || status === 422)) return null;
      if (status === 429 || (status === 403 && (result.headers["retry-after"] || result.headers["x-ratelimit-remaining"] === "0")))
        fail("blog_deploy_rate");
      if ([401, 403, 404].includes(status)) fail("blog_deploy_denied");
      if (status === 409 || status === 422) fail("blog_deploy_github");
      // A write may have succeeded while its response was lost. Resolve this at
      // the reference or deployment level. Never blindly repeat a mutation.
      if (write || attempt === 2 || (status && status < 500)) fail("blog_deploy_network");
      await delay(500 * (attempt + 1), null, { signal });
    }
  };
}

export function githubReceipts(api, channel) {
  const environment = "studio-blog-" + channel;
  const task = "studio-blog-receipt";
  async function lookup(sha, signal) {
    const list = await api("/deployments?sha=" + sha + "&environment=" + environment +
      "&task=" + task + "&per_page=5", signal);
    if (!Array.isArray(list)) fail("blog_deploy_invalid");
    if (!list.length) return null;
    const item = list[0];
    if (item.sha !== sha || item.environment !== environment || item.task !== task ||
        !Number.isSafeInteger(item.id) || item.id <= 0) fail("blog_deploy_invalid");
    const payload = typeof item.payload === "string" ? parseJson(item.payload) : item.payload;
    if (typeof payload?.receipt !== "string") fail("blog_deploy_invalid");
    const statuses = await api("/deployments/" + item.id + "/statuses?per_page=1", signal);
    if (!Array.isArray(statuses)) fail("blog_deploy_invalid");
    return { id: item.id, bytes: Buffer.from(payload.receipt), status: statuses[0]?.state };
  }
  return {
    async read(sha, max, signal) {
      const found = await lookup(sha, signal);
      if (!found || !found.status) return null;
      if (found.bytes.length > max) fail("blog_deploy_invalid");
      // Only the separately signed payload can prove a switch, never the
      // GitHub status label or a successful HTTP response.
      return { bytes: found.bytes };
    },
    async write(sha, bytes, signal) {
      const previous = await lookup(sha, signal);
      if (previous && !previous.bytes.equals(bytes)) fail("blog_deploy_invalid");
      if (previous?.status) return null;
      const success = parseJson(parseJson(bytes).payload).state === "verified";
      let id = previous?.id;
      if (!id) {
        const created = await api("/deployments", signal, { method: "POST", data: {
          ref: sha, task, environment, production_environment: false, auto_merge: false, required_contexts: [],
          description: "Studio Blog signed receipt", payload: { receipt: bytes.toString() },
        } });
        if (created.sha !== sha || !Number.isSafeInteger(created.id) || created.id <= 0) fail("blog_deploy_invalid");
        id = created.id;
      }
      const state = success ? "success" : "failure";
      const status = await api("/deployments/" + id + "/statuses", signal, { method: "POST", data: {
        state, auto_inactive: false, description: success ? "Release verified" : "Release declined",
      } });
      if (status.state !== state) fail("blog_deploy_invalid");
      return true;
    },
  };
}
