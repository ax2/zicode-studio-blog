import { createPrivateKey, createPublicKey } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { fail } from "../files.mjs";
import { policy } from "./manifest.mjs";
import { httpsBase, storage } from "./storage.mjs";
import { githubStorage } from "./github.mjs";
import { probePaths } from "./probe.mjs";
import { pageProtection } from "./articles.mjs";
import { sourceGuard } from "./source-guard.mjs";

const invalid = () => fail("blog_deploy_config");
const project = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
function inside(parent, path) {
  const rel = relative(realpathSync.native(parent), realpathSync.native(path));
  return !rel || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

// Secrets are read only by the configured process. No credentials in command lines,
// website files, inherited child environments, editor preferences or browser RPC.
export function configuration(path, role) {
  try {
    const excluded = [project];
    function read(file, secret = false) {
      if (!isAbsolute(file) || excluded.some(dir => inside(dir, realpathSync(file)))) invalid();
      const info = lstatSync(file);
      if (!info.isFile() || info.nlink !== 1 || info.size > 65536 ||
          (secret && process.platform !== "win32" && (info.mode & 0o077))) invalid();
      return readFileSync(file);
    }
    const options = JSON.parse(read(resolve(path)));
    if (options.role !== role || !["receiver", "publisher"].includes(role)) invalid();
    if ("offline" in options && (typeof options.offline !== "boolean" || role !== "publisher")) invalid();
    const { channel, exclude, region, endpoint } = options;
    if (typeof channel !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(channel)) invalid();
    policy(exclude);
    const config = { channel, exclude };
    if (options.protectArticles !== undefined) {
      pageProtection(options.protectArticles);
      config.protectArticles = options.protectArticles;
    }
    if (role === "publisher") {
      if ("probePaths" in options || "publicUrl" in options || "probeCA" in options) invalid();
      if (!isAbsolute(options.sourceDir)) invalid();
      config.sourceDir = realpathSync(options.sourceDir);
      excluded.push(config.sourceDir);
      if (inside(config.sourceDir, realpathSync(path))) invalid();
      if (options.sourceGuard !== undefined) {
        if (options.offline !== true && options.sourceGuard?.repositoryId === options.repositoryId) invalid();
        config.sourceGuard = sourceGuard(options.sourceGuard, config.sourceDir, options.offline, (file, root) => {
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
    const credentials = JSON.parse(read(options.credentials, true));
    const provider = options.provider ?? "github";
    if (provider === "github") {
      if (endpoint || region || options.ca) invalid();
      const { repository, repositoryId } = options;
      const store = githubStorage({ channel, role, repository, repositoryId, credentials, exclude });
      return { ...config, store, endpoint: "https://github.com/" + repository + "/", signingKey, publishers, receiver };
    }
    if (provider !== "s3" || options.repository || options.repositoryId) invalid();
    const ca = options.ca ? read(options.ca) : undefined;
    const store = storage({ channel, endpoint, region, role, ca, credentials });
    return { ...config, store, endpoint, signingKey, publishers, receiver };
  } catch { invalid(); }
}
