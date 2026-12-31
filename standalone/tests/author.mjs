import { strict as assert } from "node:assert";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { digest, directory, writeNew } from "../files.mjs";
import { git } from "../sync.mjs";
import { seedSite } from "../sites.mjs";
import { authorOptions, githubLogin, runAuthor } from "../deploy/author-flow.mjs";
import { configuration } from "../deploy/config.mjs";
import { githubFixture } from "../deploy/github-fixture.mjs";
import { receiver } from "../deploy/receiver.mjs";

const scratch = mkdtempSync(join(tmpdir(), "blog-author-"));
after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }));

test("the author command requires a trusted login mode and exactly one explicit review digest", () => {
  const file = join(scratch, "author.json");
  const approval = digest("local approval");
  const args = ["publish", file, "--github-cli", "--approve", approval];
  assert.equal(authorOptions(args).approve, approval);
  assert.equal(authorOptions(["review", file, "--github-cli", "--files"]).files, true);
  assert.equal(authorOptions(["collections", file, "--github-cli"]).action, "collections");
  for (const bad of [
    ["publish", file], ["publish", file, "--github-cli"], ["review", file],
    ["collections", file, "--github-cli", "--files"], ["collections", file, "--github-cli", "--approve", approval],
    ["status", file, "--github-cli", "--approve", approval], ["review", "relative", "--github-cli"],
    ["publish", file, "--github-cli", "--approve", "short"], [...args, "--approve", approval],
    [...args, "--files"], [...args, "--github-cli"], [...args, "--host", "other.invalid"],
  ]) assert.throws(() => authorOptions(bad));
});

test("the GitHub CLI has a fixed host, no ambient login, no shell and no diagnostic leakage", () => {
  const token = randomBytes(16).toString("hex");
  let observed;
  const login = githubLogin("studio-test", (file, args, opts) => {
    observed = { file, args, opts };
    return token + "\r\n";
  });
  assert.equal(login.token === token, true);
  assert.equal(observed.file, "gh");
  assert.deepEqual(observed.args, ["auth", "token", "--hostname", "github.com", "--user", "studio-test"]);
  assert.equal(Object.keys(observed.opts.env).some(key => /^(GH|GITHUB)_/i.test(key)), false);
  assert.ok(!observed.opts.shell);
  assert.deepEqual(observed.opts.stdio, ["ignore", "pipe", "ignore"]);
  assert.throws(() => githubLogin("studio-test", () => { throw Error(token); }),
    error => error.message === "blog_deploy_denied");
  assert.throws(() => githubLogin("--help", () => assert.fail()), /deploy_config/);
});

test("the profile alone cannot request a login, redirect a credential, share a repository, or bypass article protection", () => {
  const dir = mkdtempSync(join(scratch, "profile-"));
  const sourceDir = directory(join(dir, "source"));
  const file = join(dir, "profile.json");
  const author = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const pub = key => key.publicKey.export({ type: "spki", format: "pem" });
  const publishers = [join(dir, "author.pub")];
  const receiver = join(dir, "receiver.pub");
  const signingKey = join(dir, "author.pem");
  writeFileSync(publishers[0], pub(author));
  writeFileSync(receiver, pub(other));
  writeFileSync(signingKey, author.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const sourceGuard = { root: sourceDir, branch: "main", repository: "studio-test/site", repositoryId: 41 };
  const profile = {
    channel: "demo", role: "publisher", protectArticles: true, repository: "Studio-Test/relay", repositoryId: 42,
    sourceDir, sourceGuard, signingKey, publishers, receiver,
  };
  let calls = 0;
  const token = randomBytes(16).toString("hex");
  function login(owner) {
    calls++;
    assert.equal(owner, "studio-test");
    return { token };
  }
  const save = patch => writeFileSync(file, JSON.stringify({ ...profile, ...patch }));
  save({});
  assert.throws(() => configuration(file, "publisher"), /deploy_config/);
  const config = configuration(file, "publisher", login);
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(config).includes(token), false);
  assert.match(config.authorProfile, /^[a-f0-9]{64}$/);
  for (const patch of [
    { protectArticles: false }, { offline: true }, { provider: "s3" }, { credentials: "mixed" },
    { repositoryId: undefined }, { repositoryId: 41 }, { repository: "studio-test/site" },
    { repository: "alternate/relay" }, { sourceGuard: { ...sourceGuard, credentials: "mixed" } },
    { sourceGuard: { ...sourceGuard, repositoryId: undefined } }, { sourceGuard: undefined },
    { endpoint: "https://other.invalid/" }, { role: "receiver" }, { sourceGuard: { ...sourceGuard, branch: "../main" } },
  ]) {
    save(patch);
    assert.throws(() => configuration(file, patch.role ?? "publisher", login), /deploy_config/);
  }
  assert.equal(calls, 1);
  const credentials = join(dir, "delivery.json");
  const sourceCredential = join(dir, "source.json");
  for (const path of [credentials, sourceCredential]) {
    writeFileSync(path, JSON.stringify({ token: randomBytes(16).toString("hex") }), { mode: 0o600 });
  }
  save({ credentials, sourceGuard: { ...sourceGuard, credentials: sourceCredential } });
  assert.equal(configuration(file, "publisher").authorProfile, undefined);
  assert.throws(() => configuration(file, "automation"), /deploy_config/);
  const auto = { role: "automation", credentials, sourceGuard: { ...sourceGuard, credentials: sourceCredential } };
  save(auto);
  assert.deepEqual(configuration(file, "automation").automation, { repository: "studio-test/site", repositoryId: 41 });
  assert.throws(() => configuration(file, "publisher"), /deploy_config/);
  for (const patch of [{ protectArticles: false }, { sourceGuard: undefined }, { repositoryId: 41 }, { offline: true }]) {
    save({ ...auto, ...patch });
    assert.throws(() => configuration(file, "automation"), /deploy_config/);
  }
  save({ credentials, sourceGuard: { ...sourceGuard, credentials } });
  assert.throws(() => configuration(file, "publisher"), /deploy_config/);
});

async function scenario(t) {
  const root = mkdtempSync(join(scratch, "flow-"));
  const data = directory(join(root, "author"));
  const dir = realpathSync.native(directory(join(root, "source")));
  seedSite(dir, { framework: "astro", name: "Test" });
  writeFileSync(join(dir, ".gitignore"), "dist/\n");
  for (const name of ["public", "draft"]) {
    const body = ["---", "title: " + name, "description: Test", "slug: " + name, "pubDate: 2020-01-01",
      "draft: " + (name === "draft"), "---", "test"].join("\n");
    writeNew(dir, "src/content/blog/" + name + ".md", body);
  }
  await git(dir, ["init", "--initial-branch=main"]);
  await git(dir, ["add", "--all"]);
  await git(dir, ["commit", "-m", "fixture"]);
  writeNew(dir, "dist/index.html", "home");
  writeNew(dir, "dist/blog/public/index.html", "public test");
  writeNew(dir, "dist/blog/draft/index.html", "excluded article");
  const relay = await githubFixture(root);
  t.after(() => relay.close());
  const config = { ...relay.authors[0], sourceDir: dir, protectArticles: true, authorProfile: digest("profile"),
    sourceGuard: { root: dir, branch: "main", upstream: () => git(dir, ["rev-parse", "HEAD"]) } };
  const run = (action, approve, files) => runAuthor({ action, approve, files }, config, data);
  return { dir, config, relay, data, run };
}

test("external review and one-use approval work with the real worker, local GitHub HTTPS fixture and signed receipt", async t => {
  const { run, data, relay } = await scenario(t);
  const agent = await receiver(relay.server);
  t.after(() => agent.close());
  assert.equal((await run("status")).state, "empty");
  const review = await run("review", undefined, true);
  assert.equal(review.sourceCheck.state, "synced");
  assert.deepEqual(review.articles, { included: 1, hidden: 1, missing: 0, review: 0 });
  assert.deepEqual(review.files.map(file => file.path), ["blog/public/index.html", "index.html"]);
  assert.equal(review.changes.added, 2);
  for (const name of readdirSync(data)) assert.doesNotMatch(readFileSync(join(data, name), "utf8"), /draft|\.md|blog\/public/);
  await assert.rejects(run("publish", review.target), /publish_changed/);
  assert.equal(relay.calls.some(c => c.method !== "GET"), false);
  relay.behavior.disconnect = true;
  const submitted = await run("publish", review.approval);
  assert.equal(submitted.phase, "submitted");
  await assert.rejects(run("publish", review.approval), /publish_changed/);
  const pending = await run("status");
  assert.equal(pending.state, "pending");
  assert.equal(pending.id, submitted.id);
  assert.equal(relay.calls.filter(c => c.path === "/git/refs").length, 1);
  assert.equal((await agent.poll()).state, "verified");
  assert.equal((await run("status")).current, review.target);
  const identical = await run("review");
  assert.equal(identical.unchanged, true);
  assert.equal(identical.approval, undefined);
});

test("a rate-limited read after a lost push returns only the command ID for later author status checks", async t => {
  const { run, relay } = await scenario(t);
  const review = await run("review");
  relay.behavior.disconnect = true;
  relay.behavior.beforeCommit = () => {
    relay.behavior.limited = true;
  };
  let id;
  await assert.rejects(run("publish", review.approval), error => {
    assert.equal(error.message, "blog_deploy_uncertain");
    assert.match(error.id, /^[a-f0-9]{64}$/);
    id = error.id;
    return true;
  });
  delete relay.behavior.limited;
  const offset = relay.calls.length;
  await assert.rejects(run("publish", review.approval), /publish_changed/);
  const pending = await run("status");
  assert.equal(pending.id, id);
  assert.deepEqual(pending.submission, { id, matches: true });
  assert.equal(pending.state, "pending");
  assert.ok(relay.calls.slice(offset).every(c => c.method === "GET"));
});

test("collection paths require a verified receipt and include only live categories, pages and tags", async t => {
  const { dir, run, relay } = await scenario(t);
  const agent = await receiver(relay.server);
  t.after(() => agent.close());
  assert.deepEqual(await run("collections"), { format: 1, current: null, paths: [] });
  const paths = ["blog/category/开发/index.html", "blog/category/开发/page/2/index.html", "blog/tag/AI tools/index.html"];
  for (const path of [...paths, "blog/category/index.html", "blog/category/unrelated/post/index.html",
    "blog/tag/Sample/page/1/index.html", "blog/column/Tools/index.html"]) writeNew(dir, "dist/" + path, "page");
  const review = await run("review");
  const sent = await run("publish", review.approval);
  await assert.rejects(run("collections"), /publish_changed/);
  assert.equal((await agent.poll()).state, "verified");
  const offset = relay.calls.length;
  const inventory = await run("collections");
  assert.deepEqual(inventory, { format: 1, current: sent.target, paths });
  assert.ok(relay.calls.slice(offset).every(call => call.method === "GET"));
});

test("stale, superseded, changed-source, changed-content and altered-profile approvals cannot write", async t => {
  const { run, dir, config, data, relay } = await scenario(t);
  const first = await run("review");
  const record = join(data, readdirSync(data).find(name => name.startsWith("author-review-")));
  const stored = JSON.parse(readFileSync(record));
  writeFileSync(record, JSON.stringify({ ...stored, expires: Date.now() - 1 }));
  await assert.rejects(run("publish", first.approval), /publish_changed/);
  const review = await run("review");
  await assert.rejects(run("publish", first.approval), /publish_changed/);
  assert.equal(review.files, undefined);
  config.authorProfile = digest("changed profile");
  await assert.rejects(run("publish", review.approval), /publish_changed/);
  config.authorProfile = digest("profile");
  writeFileSync(join(dir, "dist/index.html"), "other");
  await assert.rejects(run("publish", review.approval), /publish_changed/);
  writeFileSync(join(dir, "dist/index.html"), "home");
  await git(dir, ["commit", "--allow-empty", "-m", "new source"]);
  await assert.rejects(run("publish", review.approval), /publish_changed/);
  writeNew(dir, "status.txt", "local changes");
  const blocked = await run("review");
  assert.equal(blocked.sourceCheck.state, "dirty");
  assert.equal(blocked.approval, undefined);
  assert.equal(relay.calls.some(call => call.method !== "GET"), false);
});

test("the one-use approval binds an explicitly named draft removal", async t => {
  const { dir, config, data, run, relay } = await scenario(t);
  const agent = await receiver({ ...relay.server, protectArticles: true });
  t.after(() => agent.close());
  await run("publish", (await run("review")).approval);
  assert.equal((await agent.poll()).state, "verified");
  const file = join(dir, "src/content/blog/public.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("draft: false", "draft: true"));
  await git(dir, ["commit", "-am", "Unpublish public"]);
  const blocked = await run("review");
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.candidate, "blog/public/index.html");
  assert.equal(blocked.approval, undefined);
  const options = authorOptions(["review", join(data, "profile.json"), "--github-cli", "--unpublish", blocked.candidate]);
  const removal = await runAuthor(options, config, data);
  assert.equal(removal.unpublish, blocked.candidate);
  await run("publish", removal.approval);
  assert.equal((await agent.poll()).state, "verified");
  assert.equal((await fetch(agent.url + "blog/public/")).status, 404);
  await assert.rejects(run("publish", removal.approval), /publish_changed/);
});
