// A short-lived CLI process. Neither a host request nor a website profile
// can provide a host, account, remote, path, executable or authentication.
import { githubLogin } from "../deploy/author-flow.mjs";
import { githubApi } from "../deploy/github-api.mjs";
import { fail, MiB } from "../files.mjs";
import { settingsRepository, settingsRequest } from "./github-settings.mjs";

async function main() {
  const [spec, layout] = process.argv.slice(2);
  if (process.argv.length !== 4 || !["nested", "direct"].includes(layout)) fail("blog_settings_remote");
  const { repository } = settingsRepository(spec);
  const input = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    // The serialized settings and the local comparison keys for up to 25,000 articles.
    if (size > 8 * MiB) fail("blog_settings_invalid");
    input.push(chunk);
  }
  const request = JSON.parse(Buffer.concat(input));
  const credentials = githubLogin(repository.split("/")[0]);
  return settingsRequest(spec, layout === "nested", request, githubApi({ repository, credentials }), AbortSignal.timeout(90000));
}

main().then(data => process.stdout.write(JSON.stringify({ data }))).catch(error => {
  const code = /^blog_[a-z_]{1,48}$/.test(error?.message) ? error.message : "blog_settings_remote";
  process.stdout.write(JSON.stringify({ error: code }));
});
