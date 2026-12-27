// Bundle on the development machine. The receiver needs only Node.js and its own
// configuration. Keep the same relative module location for the config path guard.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = join(root, ".cache/blog-receiver");
const entry = "standalone/deploy/agent.mjs";
const result = await Bun.build({ entrypoints: [join(root, entry)], target: "node", format: "esm" });
if (!result.success || result.outputs.length !== 1) throw Error("Receiver build failed");
mkdirSync(join(target, "standalone/deploy"), { recursive: true });
writeFileSync(join(target, entry), new Uint8Array(await result.outputs[0].arrayBuffer()));
copyFileSync(join(root, "LICENSE"), join(target, "LICENSE"));
copyFileSync(join(root, "node_modules/aws4fetch/LICENSE"), join(target, "LICENSE.aws4fetch"));
const examples = ["examples/staging.nginx.conf", "examples/studio-blog-receiver.service", "examples/production-location.conf"];
mkdirSync(join(target, "examples"), { recursive: true });
for (const path of examples) copyFileSync(join(root, "standalone/deploy", path), join(target, path));
copyFileSync(join(root, "scripts/pull-initial.py"), join(target, "pull-initial.py"));
const sums = [entry, ...examples, "pull-initial.py", "LICENSE", "LICENSE.aws4fetch"].map(name =>
  createHash("sha256").update(readFileSync(join(target, name))).digest("hex") + "  " + name);
writeFileSync(join(target, "SHA256SUMS"), sums.join("\n") + "\n");
console.log(target, sums[0]);
