import { execFileSync } from "node:child_process";
import { dirname, isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { fail, fingerprint, jsonFile, writeJson } from "../files.mjs";
import { fileWorker } from "../worker.mjs";
import { isDigest } from "./manifest.mjs";
import { readManifest } from "./protocol.mjs";
import { publisher } from "./publisher.mjs";

const invalid = () => fail("blog_deploy_config");
const changed = () => fail("blog_publish_changed");

export function authorOptions(args) {
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true, options: {
    "github-cli": { type: "boolean" }, approve: { type: "string" }, unpublish: { type: "string" }, files: { type: "boolean" },
  } });
  const [action, path] = positionals;
  if (positionals.length !== 2 || !isAbsolute(path) || !["review", "publish", "status", "collections"].includes(action) ||
      !values["github-cli"] || (action !== "review" && (values.files || values.unpublish !== undefined)) ||
      (action === "publish" ? !isDigest(values.approve) : values.approve !== undefined) ||
      tokens.filter(item => item.kind === "option").length !== Object.keys(values).length) invalid();
  return { action, path, approve: values.approve, unpublish: values.unpublish, files: values.files };
}

// Only the CLI entry point calls this function. The profile can never supply
// an executable, host, environment, token, or extra command arguments.
export function githubLogin(owner, run = execFileSync) {
  if (!/^[a-z\d][a-z\d-]{0,38}$/i.test(owner)) invalid();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:GH|GITHUB)_/i.test(key)));
  try {
    const token = run("gh", ["auth", "token", "--hostname", "github.com", "--user", owner], {
      env, encoding: "utf8", cwd: dirname(process.execPath), windowsHide: true, timeout: 10000,
      maxBuffer: 8192, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!/^[a-zA-Z0-9_]{10,4096}$/.test(token)) invalid();
    return { token };
  } catch { fail("blog_deploy_denied"); }
}

function summary(review, details) {
  const { current, target, totalBytes, uploadBytes, skipped, flagged, protectedPages, blocked, articles,
    coverageBlocked, sourceCheck, files, removed } = review;
  const changes = { added: 0, changed: 0, same: 0, removed: removed.length };
  for (const file of files) changes[file.change]++;
  return {
    phase: "review", current, target, candidate: review.candidate, unpublish: review.unpublish, blocked, coverageBlocked, unchanged: current === target,
    sourceCheck, articles: articles.counts, skipped, flagged: flagged.length, protectedPages: protectedPages.length,
    fileCount: files.length, totalBytes, uploadBytes, changes,
    ...(details && { files, removed }),
  };
}

function validate(record, approve) {
  if (!record || record.approval !== approve || !isDigest(approve) || !Number.isSafeInteger(record.expires) ||
      record.expires <= Date.now() || record.expires > Date.now() + 15 * 60 * 1000) changed();
}

// Only the verified public names are needed for a site to preserve links
// across a category rename. Do not send credentials or article paths to it.
async function collectionPaths(config, data) {
  const { state, current, files } = await publisher({ data }, config).status();
  if (state === "empty") return { format: 1, current: null, paths: [] };
  if (state !== "verified" || !isDigest(current)) changed();
  const manifest = await readManifest(config, current, AbortSignal.timeout(30000));
  if (manifest.files.length !== files) changed();
  const collection = /^blog\/(?:tag\/[^/]+|category\/[^/]+(?:\/page\/(?:[2-9]|[1-9]\d{1,4}))?)\/index\.html$/u;
  const paths = manifest.files.map(file => file.path).filter(name => collection.test(name));
  return { format: 1, current, paths };
}

// Only the one-use local review can authorize a write. Recovery IDs are
// for comparison only and never stand in for an approval.
export async function runAuthor({ action, approve, files, unpublish }, config, data, workerFactory = fileWorker) {
  const { authorProfile, sourceDir: dir } = config;
  if (!isDigest(authorProfile) || !config.store || !config.sourceGuard?.upstream || config.protectArticles !== true)
    invalid();
  const recordName = "author-review-" + fingerprint([config.endpoint, config.channel]) + ".json";
  if (action === "status") {
    const writer = publisher({ data }, config);
    const { id } = writer.progress();
    const status = await writer.status();
    return id ? { ...status, submission: { id, matches: id === status.id } } : status;
  }
  if (action === "collections") return collectionPaths(config, data);
  if (action === "publish") {
    const saved = jsonFile(data, recordName);
    validate(saved, approve);
    unpublish = saved.unpublish;
  } else if (action !== "review") invalid();
  const worker = workerFactory(dir);
  let writer;
  try {
    const { framework, collection } = await worker.call({ action: "list" });
    if (!["astro", "hugo"].includes(framework) || !collection) fail("blog_invalid_site");
    writer = publisher({ dir, worker, framework, collection, data }, config);
    writer.prepare({ external: true, unpublish });
    const review = await writer.settled();
    if (review.phase === "error") fail(review.error);
    if (review.phase !== "review") changed();
    const proof = ({ expires, nonce }) => fingerprint([authorProfile, writer.reviewDigest(), expires, nonce]);
    if (action === "review") {
      const result = summary(review, files);
      let record = null;
      if (!review.blocked && !result.unchanged) {
        record = { expires: review.expires, nonce: review.confirmationId, unpublish };
        record.approval = proof(record);
        Object.assign(result, { approval: record.approval, expires: record.expires });
      }
      writeJson(data, recordName, record);
      return result;
    }
    const record = jsonFile(data, recordName);
    validate(record, approve);
    if (review.blocked || review.current === review.target || proof(record) !== approve) changed();
    writeJson(data, recordName, null);
    writer.confirm({ confirmationId: review.confirmationId, approved: true });
    const result = await writer.settled();
    if (result.error === "blog_deploy_uncertain" && isDigest(result.id))
      throw Object.assign(Error(result.error), { id: result.id });
    if (result.phase === "error") fail(result.error);
    if (result.phase !== "submitted") changed();
    return result;
  } finally {
    await writer?.close();
    await worker.close();
  }
}
