import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const project = fileURLToPath(new URL("../", import.meta.url));

function executable() {
  const target = process.env.CARGO_TARGET_DIR || resolve(project, "native/target");
  return resolve(target, "debug", process.platform === "win32" ? "studio-blog-dev.exe" : "studio-blog-dev");
}

export function checkImage(data) {
  return new Promise((resolve, reject) => {
    const invalid = () => reject(Error("blog_image_invalid"));
    const child = execFile(executable(), ["--check-image"], { windowsHide: true, timeout: 15000, maxBuffer: 1024 },
      (error, out) => error ? invalid() : resolve(out.trim()));
    child.stdin.on("error", invalid);
    child.stdin.end(data);
  });
}

export function fileWorker(dir, tool, scratch, github = false, direct = false) {
  const exe = executable();
  const args = ["--workspace", dir];
  if (github) args.push("--github");
  if (direct) args.push("--astro-direct");
  if (tool && scratch) args.push(tool, scratch);
  const worker = spawn(exe, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const pending = [];
  let closed = false;
  function stop() {
    closed = true;
    for (const request of pending.splice(0)) request.reject(Error("blog_worker_closed"));
  }
  worker.on("error", stop).on("exit", stop);
  worker.stdin.on("error", stop);
  createInterface({ input: worker.stdout }).on("line", line => {
    const request = pending.shift();
    if (!request) return;
    try {
      const result = JSON.parse(line);
      if (result.error) request.reject(Error(result.error));
      else request.resolve(result.data);
    } catch { request.reject(Error("blog_worker_closed")); }
  });
  return {
    call(message) {
      return new Promise((resolve, reject) => {
        if (closed || pending.length >= 32) return reject(Error("blog_worker_closed"));
        const line = JSON.stringify({ ...message, site: "debug-site" }) + "\n";
        pending.push({ resolve, reject });
        worker.stdin.write(line);
      });
    },
    async close() {
      if (closed) return;
      const done = new Promise(resolve => worker.once("exit", resolve));
      worker.stdin.end();
      await done;
    },
  };
}
