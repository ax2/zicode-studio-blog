import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { delimiter, join, resolve } from "node:path";
import { pinWorker, project } from "./worker.mjs";

// Only the blog process inherits these choices. Installed tools on PATH take precedence.
export function discover() {
  const env = process.env;
  const cache = join(project, ".cache");
  const tools = resolve(env.STUDIO_TOOLING || join(project, "../../tooling"));
  if (process.platform === "win32") {
    const cargo = join(tools, "cargo/bin");
    const bun = join(tools, "bun/bun-windows-x64");
    const paths = (env.PATH || "").split(delimiter).filter(Boolean);
    const installed = exe => paths.some(path => existsSync(join(path, exe)));
    if (!installed("cargo.exe") && existsSync(join(cargo, "cargo.exe"))) {
      paths.push(cargo);
      env.RUSTUP_HOME ||= join(tools, "rustup");
      env.CARGO_HOME ||= join(cache, "standalone-cargo");
    }
    if (!installed("bun.exe") && existsSync(join(bun, "bun.exe"))) paths.push(bun);
    env.PATH = paths.join(delimiter);
  }
  env.CARGO_TARGET_DIR ||= join(cache, "standalone-target");
  env.BUN_INSTALL_CACHE_DIR ||= join(cache, "bun");
}

function run(executable, args) {
  try {
    execFileSync(executable, args, { cwd: project, windowsHide: true, stdio: "inherit" });
  } catch (error) {
    if (error.code === "ENOENT") throw Error("找不到 " + executable + "，请检查 README 中的运行环境。");
    throw error;
  }
}

export function prepare() {
  const temp = join(project, ".cache/blog-temp");
  mkdirSync(temp, { recursive: true });
  Object.assign(process.env, { TEMP: temp, TMP: temp, TMPDIR: temp });
  if (["vite", "aws4fetch"].some(name => !existsSync(join(project, "node_modules", name, "package.json"))))
    run("bun", ["install", "--frozen-lockfile"]);
  run(process.execPath, ["scripts/studio-sdk.mjs", "restore"]);
  run("cargo", ["build", "--locked", "--manifest-path", "native/Cargo.toml"]);
  pinWorker();
}

export function checkPort(port) {
  if (!port) return;
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", error => reject(error.code === "EADDRINUSE"
      ? Error("端口 " + port + " 已占用。如果已启动博客，请访问 http://127.0.0.1:" + port +
          "/ 。启动另一个工作区时请用 --port 指定空闲端口。")
      : error));
    probe.listen(port, "127.0.0.1", () => probe.close(resolve));
  });
}
