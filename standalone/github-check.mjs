// Manual, opt-in verifier for a new channel in a dedicated private test repository.
// Never installed with the receiver. It takes no source folder and never logs credentials.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { acceptanceTarget, participants, verifyRelay } from "./deploy/acceptance.mjs";
import { fail } from "./files.mjs";

const invalid = () => fail("blog_deploy_config");
const project = realpathSync(fileURLToPath(new URL("../", import.meta.url)));

function credential(file) {
  if (!isAbsolute(file)) invalid();
  const info = lstatSync(file);
  const rel = relative(project, realpathSync(file));
  if ((!isAbsolute(rel) && !rel.startsWith(".." + sep)) || !info.isFile() || info.size > 65536 ||
      info.nlink !== 1 || (process.platform !== "win32" && info.mode & 0o077)) invalid();
  const value = JSON.parse(readFileSync(file, "utf8"));
  if (!value || typeof value.token !== "string") invalid();
  return { token: value.token };
}

function credentials(values) {
  const user = values["gh-user"];
  if (user !== undefined) {
    if (!/^[a-z\d][a-z\d-]{0,38}$/i.test(user) || values.publisher || values.receiver ||
        !values.repository.toLowerCase().startsWith(user.toLowerCase() + "/")) invalid();
    // Explicit operator choice for a single-account rehearsal. Keep the login in
    // the CLI keychain and process memory only. Ignore ambient CI token overrides.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:GH|GITHUB)_/i.test(key)));
    const token = execFileSync("gh", ["auth", "token", "--hostname", "github.com", "--user", user], {
      env, encoding: "utf8", cwd: dirname(process.execPath), windowsHide: true, timeout: 10000,
      maxBuffer: 8192, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return { publisher: { token }, receiver: { token }, mode: "shared-cli-login" };
  }
  const publisher = credential(values.publisher);
  const receiver = credential(values.receiver);
  if (publisher.token === receiver.token) invalid();
  return { publisher, receiver, mode: "separate-credentials" };
}

async function main() {
  const { values } = parseArgs({ options: {
    repository: { type: "string" }, "repository-id": { type: "string" }, channel: { type: "string" },
    "gh-user": { type: "string" }, publisher: { type: "string" }, receiver: { type: "string" },
    confirm: { type: "string" }, help: { type: "boolean" },
  } });
  if (values.help) {
    console.log("bun run test:github --repository OWNER/REPO --repository-id ID --channel accept-UNIQUE " +
      "(--publisher PATH --receiver PATH | --gh-user OWNER) [--confirm OWNER/REPO@ID/accept-UNIQUE]");
    console.log("Default: read only. Confirming writes 3 synthetic commits and signed receipts in a new channel.");
    return;
  }
  if (!/^[1-9]\d*$/.test(values["repository-id"])) invalid();
  const options = { ...values, repositoryId: Number(values["repository-id"]) };
  const target = acceptanceTarget(options);
  const auth = credentials(values);
  const actors = participants(target, auth);
  console.log(JSON.stringify({ channel: target.channel, readOnly: target.readOnly, credentials: auth.mode,
    synthetic: true, origin: "loopback", production: false }));
  const result = await verifyRelay(options, actors, entry => console.log(JSON.stringify(entry)));
  console.log(JSON.stringify(result));
}
main().catch(error => {
  console.error(/^blog_[a-z_]+$/.test(error?.message) ? error.message : "blog_deploy_config");
  process.exitCode = 1;
});
