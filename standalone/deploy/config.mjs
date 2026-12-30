import { createPrivateKey, createPublicKey } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { digest, fail, fingerprint } from "../files.mjs";
import { policy } from "./manifest.mjs";
import { httpsBase, storage } from "./storage.mjs";
import { githubStorage } from "./github.mjs";
import { githubRepository } from "./github-api.mjs";
import { probePaths } from "./probe.mjs";
import { pageProtection } from "./articles.mjs";
import { sourceGuard } from "./source-guard.mjs";

const invalid = () => fail("blog_deploy_config");
const project = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
function inside(parent, path) {
  const rel = relative(realpathSync.native(parent), realpathSync.native(path));
  return !rel || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

// A profile cannot opt into a shared login. Only the author command supplies
// the callback, and only for two pinned personal repositories on GitHub.
function loginOwner(options, role) {
  const { sourceGuard, repositoryId } = options;
  if (role !== "publisher" || options.offline || (options.provider ?? "github") !== "github" ||
      options.protectArticles !== true || !sourceGuard || "credentials" in options ||
      "credentials" in sourceGuard || !Number.isSafeInteger(repositoryId) || repositoryId < 1 ||
      "endpoint" in options || "region" in options || "ca" in options) invalid();
  const delivery = githubRepository(options.repository).toLowerCase();
  const source = githubRepository(sourceGuard.repository).toLowerCase();
  const owner = delivery.split("/")[0];
  if (source === delivery || !source.startsWith(owner + "/")) invalid();
  return owner;
}

// Secrets are read only by the configured process. No credentials in command lines,
// website files, inherited child environments, editor preferences or browser RPC.
export function configuration(path, role, login, install = false) {
  try {
    const excluded = [project];
    function read(file, secret = false) {
      if (!isAbsolute(file) || excluded.some(dir => inside(dir, realpathSync(file)))) invalid();
      const info = lstatSync(file);
      if (!info.isFile() || info.nlink !== 1 || info.size > 65536 ||
          (secret && process.platform !== "win32" && (info.mode & 0o077))) invalid();
      return readFileSync(file);
    }
    const profile = read(resolve(path));
    const options = JSON.parse(profile);
    if (install && (role !== "receiver" || login || options.protectArticles !== true ||
        !options.publicUrl || (options.provider ?? "github") !== "github" ||
        !Number.isSafeInteger(options.repositoryId) || options.repositoryId <= 0 ||
        !isAbsolute(options.credentials))) invalid();
    if (options.role !== role || !["receiver", "publisher", "automation"].includes(role)) invalid();
    if ("offline" in options && (typeof options.offline !== "boolean" || role !== "publisher")) invalid();
    const automation = role === "automation";
    if ("compressBlocks" in options && (!automation || typeof options.compressBlocks !== "boolean")) invalid();
    if (automation) {
      if (login || install || options.offline || options.protectArticles !== true ||
          (options.provider ?? "github") !== "github" || !Number.isSafeInteger(options.repositoryId) ||
          options.repositoryId < 1 || !options.sourceGuard) invalid();
      role = "publisher";
    }
    const owner = login === undefined ? null : loginOwner(options, role);
    let shared;
    const { channel, exclude, region, endpoint } = options;
    if (typeof channel !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(channel)) invalid();
    policy(exclude);
    const config = { channel, exclude };
    if (automation) config.automation = { repository: options.sourceGuard.repository, repositoryId: options.sourceGuard.repositoryId };
    if (options.protectArticles !== undefined) {
      pageProtection(options.protectArticles);
      config.protectArticles = options.protectArticles;
    }
    if (role === "publisher") {
      if ("reuseStaging" in options || "pollSeconds" in options || "probePaths" in options || "publicUrl" in options || "probeCA" in options) invalid();
      if (!isAbsolute(options.sourceDir)) invalid();
      config.sourceDir = realpathSync(options.sourceDir);
      excluded.push(config.sourceDir);
      if (inside(config.sourceDir, realpathSync(path))) invalid();
      if (options.sourceGuard !== undefined) {
        if (options.offline !== true && options.sourceGuard?.repositoryId === options.repositoryId) invalid();
        config.sourceGuard = sourceGuard(options.sourceGuard, config.sourceDir, options.offline, (file, root) => {
          if (owner) {
            if (inside(root, realpathSync(path))) invalid();
            shared = login(owner);
            return shared;
          }
          if (!isAbsolute(file) || inside(root, realpathSync(file)) ||
              realpathSync.native(file) === realpathSync.native(options.credentials)) invalid();
          return JSON.parse(read(file, true));
        });
        // For a nested site, keep the profile and all delivery secrets out of
        // the parent source repository too.
        if (inside(config.sourceGuard.root, realpathSync(path))) invalid();
        excluded.push(config.sourceGuard.root);
      }
      if (options.offline === true) return config;
    } else {
      if (options.sourceGuard !== undefined) invalid();
      if (!isAbsolute(options.root) || !Number.isInteger(options.port) || options.port < 1024 || options.port > 65535)
        invalid();
      config.root = realpathSync(options.root);
      if (inside(project, config.root) || inside(config.root, realpathSync(path))) invalid();
      excluded.push(config.root);
      config.port = options.port;
      const { pollSeconds = 60 } = options;
      if (!Number.isInteger(pollSeconds) || pollSeconds < 10 || pollSeconds > 60) invalid();
      config.pollSeconds = pollSeconds;
      if ("reuseStaging" in options && typeof options.reuseStaging !== "boolean") invalid();
      config.reuseStaging = options.reuseStaging === true;
      if (options.publicUrl) config.publicUrl = httpsBase(options.publicUrl);
      if ("publicUrl" in options && !config.publicUrl) invalid();
      if (options.probeCA && !config.publicUrl) invalid();
      probePaths(options.probePaths);
      config.probePaths = options.probePaths;
      if (options.probeCA) config.probeCA = read(options.probeCA);
    }
    const signingKey = createPrivateKey(read(options.signingKey, true));
    const publicKey = file => {
      const pem = read(file);
      if (!pem.toString().startsWith("-----BEGIN PUBLIC KEY-----")) invalid();
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType !== "ed25519") invalid();
      return key;
    };
    const publishers = options.publishers.map(publicKey);
    const receiver = publicKey(options.receiver);
    const identity = createPublicKey(signingKey);
    if (signingKey.asymmetricKeyType !== "ed25519" || !publishers.length ||
        publishers.some(key => key.equals(receiver)) ||
        !(role === "publisher" ? publishers.some(key => key.equals(identity)) : receiver.equals(identity))) invalid();
    const credentials = install ? undefined : shared ?? JSON.parse(read(options.credentials, true));
    const provider = options.provider ?? "github";
    if (provider === "github") {
      if (endpoint || region || options.ca) invalid();
      const { repository, repositoryId } = options;
      if (install) {
        githubRepository(repository);
        return { ...config, signingKey, publishers, receiver, credentialPath: options.credentials };
      }
      const store = githubStorage({ channel, role, repository, repositoryId, credentials, exclude,
        compressBlocks: options.compressBlocks });
      if (owner) {
        const keys = [identity, receiver, ...publishers].map(key => key.export({ type: "spki", format: "pem" }));
        config.authorProfile = fingerprint([digest(profile), config.sourceGuard.root, config.sourceDir, keys]);
      }
      return { ...config, store, endpoint: "https://github.com/" + repository + "/", signingKey, publishers, receiver };
    }
    if (provider !== "s3" || options.repository || options.repositoryId) invalid();
    const ca = options.ca ? read(options.ca) : undefined;
    const store = storage({ channel, endpoint, region, role, ca, credentials });
    return { ...config, store, endpoint, signingKey, publishers, receiver };
  } catch { invalid(); }
}
