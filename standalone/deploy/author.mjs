// Trusted author CLI only. No browser command, site script, or receiver entry.
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { authorOptions, githubLogin, runAuthor } from "./author-flow.mjs";
import { configuration } from "./config.mjs";

async function main() {
  const command = authorOptions(process.argv.slice(2));
  // Ignore CI overrides, including in the native worker and Git subprocesses.
  for (const name of Object.keys(process.env)) {
    if (/^(?:GH|GITHUB)_/i.test(name)) delete process.env[name];
  }
  const config = configuration(command.path, "publisher", githubLogin);
  const result = await runAuthor(command, config, dirname(realpathSync.native(command.path)));
  console.log(JSON.stringify(result));
  if (result.blocked) process.exitCode = 2;
}

main().catch(error => {
  const code = /^blog_[a-z_]{1,48}$/.test(error?.message) ? error.message : "blog_deploy_config";
  const id = code === "blog_deploy_uncertain" ? error.id : undefined;
  console.error(JSON.stringify({ phase: "error", error: code, id }));
  process.exitCode = 1;
});
