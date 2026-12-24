// Run in a separate process. Control arrives over a private IPC pipe. The public listener is read-only.
import { activeSite, pull, readBack, rollback } from "./receiver.mjs";
import { serveSite } from "./http.mjs";
import { fail, jsonFile } from "./files.mjs";

const [root, site, port] = process.argv.slice(2);
if (!process.send || !root || !site) throw Error("blog_pull_unavailable");
const live = await serveSite(() => activeSite(root), Number(port));
const { url } = live;
process.once("disconnect", () => { void live.close(); });

async function run(message) {
  const { action, current, id, origin, cert, revision } = message;
  const state = jsonFile(root, "state.json", { current: null, history: [] });
  if (action === "status") return { ...state, url };
  if (action === "verify") return readBack(root, url);
  if (state.current !== current) fail("blog_publish_changed");
  if (action === "rollback") return rollback({ root, url, current, site, id });
  if (action === "pull") return pull({ root, url, site, id, origin, cert, revision });
  fail("blog_invalid_request");
}
let queue = Promise.resolve();
process.on("message", message => {
  queue = queue.then(async () => {
    try {
      const data = await run(message);
      if (process.connected) process.send({ key: message.key, data });
    } catch (error) {
      if (process.env.BLOG_DEBUG) console.error("Receiver", error);
      const code = /^blog_\w+$/.test(error.message) ? error.message : "blog_pull_unavailable";
      if (process.connected) process.send({ key: message.key, error: code });
    }
  });
});
