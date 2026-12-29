import { setTimeout as delay } from "node:timers/promises";
import { configuration } from "./config.mjs";
import { initialReceiver } from "./initial.mjs";
import { receiver } from "./receiver.mjs";
import { readManifest, remoteStatus } from "./protocol.mjs";

async function main() {
  if (process.argv[2] === "--check") {
    const [, , , role, path] = process.argv;
    if (process.argv.length !== 5) throw Error("blog_deploy_config");
    const config = configuration(path, role);
    if (!config.store) throw Error("blog_deploy_config");
    const signal = AbortSignal.timeout(60000);
    const access = await config.store.readiness?.(signal);
    const { state, sequence, version } = await remoteStatus(config, signal);
    if (version) await readManifest(config, version, signal);
    console.log(JSON.stringify({ role, channel: config.channel, state, sequence, readOnly: true, access }));
    return;
  }
  const once = process.argv[2] === "--once";
  const install = process.argv[2] === "--bootstrap";
  if (install ? ![5, 6].includes(process.argv.length) : process.argv.length !== (once ? 4 : 3))
    throw Error("blog_deploy_config");
  const initial = install ? initialReceiver(process.argv[3], process.argv[4], process.argv[5]) : null;
  const config = initial?.config ?? configuration(process.argv[once ? 3 : 2], "receiver");
  const server = await receiver(config);
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  console.log("Studio Blog origin", server.url, config.channel);
  try {
    while (!stop.signal.aborted) {
      let seconds = config.pollSeconds;
      try {
        const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(30 * 60 * 1000)]);
        const result = await (initial ? initial.poll(server, signal) : server.poll(signal));
        if (once) {
          console.log(JSON.stringify(result));
          if (result.state === "rejected") process.exitCode = 2;
          return;
        }
        if (["verified", "rejected"].includes(result.state)) console.log(JSON.stringify(result));
      } catch (error) {
        if (once) throw error;
        // A faster healthy cadence must not increase retries on outage or rate limits.
        seconds = 60;
        if (!stop.signal.aborted) console.error(code(error));
      }
      await delay(seconds * 1000, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally { await server.close(); }
}

function code(error) {
  return /^blog_[a-z_]+$/.test(error.message) ? error.message : "blog_deploy_failed";
}
main().catch(error => { console.error(code(error)); process.exitCode = 1; });
