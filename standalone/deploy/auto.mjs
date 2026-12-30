import { isAbsolute } from "node:path";
import { directory, fail } from "../files.mjs";
import { configuration } from "./config.mjs";
import { deliverPush, pushIdentity, stageArtifact, waitForReceipt } from "./auto-delivery.mjs";
import { setTimeout as delay } from "node:timers/promises";

async function main() {
  const [, , profile, state, artifact, mode] = process.argv;
  if ((process.argv.length !== 5 && (process.argv.length !== 6 || mode !== "--runner")) || ![profile, state, artifact].every(isAbsolute)) fail("blog_deploy_config");
  const config = configuration(profile, "automation");
  pushIdentity(config, process.env);
  const pages = stageArtifact(config.sourceDir, artifact, process.env.GITHUB_SHA, mode === "--runner");
  const data = directory(state);
  const signal = AbortSignal.timeout(15 * 60 * 1000);
  let submitted;
  while (!submitted) {
    try { submitted = await deliverPush(config, process.env, data, pages); }
    catch (error) {
      if (error.message !== "blog_deploy_pending") throw error;
      await delay(15000, undefined, { signal });
    }
  }
  const { id, version } = submitted;
  console.log(JSON.stringify({ state: submitted.state, id, version }));
  const status = await waitForReceipt(config, data, submitted, signal);
  console.log(JSON.stringify({ id, state: status.state, current: status.current, probe: status.probe, checks: status.checks }));
  if (status.state !== "verified" || status.current !== version) process.exitCode = 2;
}

main().catch(error => {
  const code = /^blog_[a-z_]+$/.test(error.message) ? error.message : "blog_auto_unverified";
  console.error(JSON.stringify({ code, id: error.id }));
  process.exitCode = 1;
});
