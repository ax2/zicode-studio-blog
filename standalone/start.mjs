import { useDesktopProfile } from "./desktop-profile.mjs";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkPort, discover, prepare } from "./tools.mjs";
import { project } from "./worker.mjs";

const { values } = parseArgs({ options: {
  port: { type: "string" }, "site-port": { type: "string" }, workspace: { type: "string" },
  site: { type: "string", multiple: true }, "github-site": { type: "string", multiple: true },
  "auto-demo": { type: "boolean" },
  "choose-github-site": { type: "boolean" },
  delivery: { type: "string" }, "live-origin": { type: "string" },
  "settings-github": { type: "string" },
  dev: { type: "boolean" }, mode: { type: "string" },
  astro: { type: "string" }, "astro-direct": { type: "string" }, hugo: { type: "string" },
  strictPort: { type: "boolean" }, help: { type: "boolean" }, info: { type: "boolean" },
} });
if (values.help) {
  console.log("bun run start [--auto-demo] [--port 5181] [--site-port 0] [--workspace .studio-blog] [--site <folder> ...] [--github-site <trusted HTTPS checkout> | --choose-github-site] [--settings-github <id:owner/repo>] [--live-origin <https-origin>] [--delivery <publisher.json>] [--astro <tools> | --astro-direct <tools>] [--hugo <hugo.exe>]");
  process.exit(0);
}
function port(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw Error("Invalid port");
  return n;
}

const home = values.workspace ? resolve(values.workspace) : resolve(project, ".studio-blog");
const editorPort = port(values.port ?? (values.dev && values.mode !== "native" ? 5191 : 5181));
const sitePort = port(values["site-port"] ?? 0);
discover();
if (values.info) {
  console.log({ project, home, editorPort, sitePort, node: process.version, target: process.env.CARGO_TARGET_DIR });
  process.exit(0);
}

if (values["auto-demo"]) {
  if (Object.keys(values).some(key => !["auto-demo", "dev"].includes(key)))
    throw Error("The automatic delivery demo only accepts synthetic data.");
  prepare();
  await import("./deploy/auto-demo.mjs");
  process.exit(0);
}

async function launch() {
  if (values.astro && values["astro-direct"]) throw Error("Choose one Astro execution mode.");
  if (editorPort && editorPort === sitePort) throw Error("编辑器和模拟站点需要使用不同的端口。");
  await checkPort(editorPort);
  await checkPort(sitePort);
  if (values["choose-github-site"]) {
    if (values.site || values["github-site"] || process.platform !== "win32") throw Error("Use the Windows GitHub launcher by itself.");
    const { windowsFolder } = await import("./folders.mjs");
    const folder = await windowsFolder(false, true);
    if (!folder) process.exit(0);
    values["github-site"] = [folder];
  }
  const engines = { astro: values.astro && resolve(values.astro), hugo: values.hugo && resolve(values.hugo),
    directAstro: values["astro-direct"] && resolve(values["astro-direct"]) };
  for (const tool of Object.values(engines)) {
    if (tool && !existsSync(tool)) throw Error("未找到构建工具 " + tool + "，请先准备工具或使用默认主题启动。");
  }
  if (engines.directAstro) console.warn("Direct Astro builds run trusted site code as your current Windows user.");
  console.log("正在启动 ZiCode Studio Blog …");
  prepare();
  const { configuration } = await import("./deploy/config.mjs");
  const deploy = values.delivery ? configuration(values.delivery, "publisher") : null;
  const { bundle } = await import("./bundle.mjs");
  const { host } = await import("./host.mjs");
  await bundle();
  useDesktopProfile();
  return host({ home, sites: values.site, githubSites: values["github-site"], port: editorPort, sitePort, engines, deploy,
    liveOrigin: values["live-origin"], settingsGithub: values["settings-github"] });
}
const app = await launch().catch(error => {
  console.error(error.message === "blog_git_unavailable" ?
    "请选择包含 .git 的可信站点仓库根目录。支持根目录下的 astro-site 子目录。" :
    error.message === "blog_deploy_config" ?
    "交付配置无效。请核对 --site、外部配置和密钥权限，或省略 --delivery 进入本机预检。" : error.message);
  process.exit(1);
});
const mode = (values["github-site"] ? "Explicit GitHub HTTPS sync enabled. " : "") +
  (values["settings-github"] ? "Reviewed settings sync enabled. " : "") +
  (values.delivery ? "Release profile loaded." : "Offline release review.");
console.log("\n  ZiCode Studio Blog  ·  " + app.url + "\n  " + home + "\n  " + mode + " Press Ctrl+C to stop.\n");

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await app.close();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
