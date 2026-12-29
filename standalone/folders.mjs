import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { digest, fail } from "./files.mjs";
import { fileWorker } from "./worker.mjs";

// The native dialog is the sole source of new filesystem permissions. No browser
// value (including the display name) is interpolated into a command or path.
const picker = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()
try {
  $dialog.Description = 'ZiCode Blog · 选择 Astro 或 Hugo 站点根目录，或选择空目录新建站点'
  $dialog.ShowNewFolderButton = $true
  if ($env:STUDIO_BLOG_PICKER_GITHUB -eq '1') {
    $dialog.Description = 'ZiCode Blog · 为本次启动启用 GitHub 同步。请选择含 .git 的可信 HTTPS 仓库根目录。确认推送后可能触发部署。'
    $dialog.ShowNewFolderButton = $false
  }
  if ($env:STUDIO_BLOG_PICKER_CHECK -eq '1') { return }
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.SelectedPath)
  }
} finally { $dialog.Dispose() }
`;

export async function windowsFolder(check = false, github = false) {
  const shell = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  try {
    const { stdout } = await promisify(execFile)(shell, ["-NoProfile", "-NonInteractive", "-STA", "-Command", picker], {
      windowsHide: true, encoding: "utf8", timeout: 300000, maxBuffer: 131072,
      env: { ...process.env, STUDIO_BLOG_PICKER_GITHUB: github ? "1" : "0", STUDIO_BLOG_PICKER_CHECK: check ? "1" : "0" },
    });
    return stdout || null;
  } catch { fail("blog_folder_picker"); }
}

function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

export function folderIdentity(dir) {
  try {
    const info = lstatSync(dir, { bigint: true });
    if (info.isDirectory() && realpathSync(dir) === dir)
      return [info.dev, info.ino, info.birthtimeNs].join("-");
  } catch { /* The folder may have been removed or replaced. */ }
  return null;
}

export function folderId(dir, github = false) {
  return "linked-" + digest((github ? "github:" : "") + dir).slice(0, 32);
}

// A different checkout at a reused path must not inherit drafts or publication history.
export function savedFolderId(dir, identity) {
  return "linked-" + digest(JSON.stringify([dir, identity])).slice(0, 32);
}

export async function inspectSite(dir) {
  // Match the desktop layout where a checkout can contain an astro-site subfolder.
  if (!existsSync(join(dir, "src/content/blog")) && existsSync(join(dir, "astro-site/src/content/blog")) &&
      !["toml", "yaml", "yml", "json"].some(ext => existsSync(join(dir, "hugo." + ext)))) {
    const sub = join(dir, "astro-site");
    if (!lstatSync(sub).isDirectory()) fail("blog_invalid_site");
    dir = realpathSync(sub);
  }
  const worker = fileWorker(dir);
  try {
    const { framework, collection, paths } = await worker.call({ action: "list" });
    return { dir, framework, collection, count: paths.length };
  } finally { await worker.close(); }
}

export function folderReviews(home, known) {
  const root = realpathSync(home);
  const pending = new Map();
  async function inspect(path) {
    if (!isAbsolute(path) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(path)))
      fail("blog_folder_invalid");
    try {
      const dir = realpathSync(path);
      if (inside(root, dir) || inside(dir, root) || !folderIdentity(dir)) fail("blog_folder_invalid");
      if (known(dir)) fail("blog_folder_duplicate");
      if (!readdirSync(dir).length) return { dir };
      const result = await inspectSite(dir);
      if (!inside(dir, result.dir) || inside(root, result.dir) || inside(result.dir, root)) fail("blog_folder_invalid");
      if (known(result.dir)) fail("blog_folder_duplicate");
      return result;
    } catch (error) {
      if (error.message === "blog_folder_duplicate") throw error;
      fail("blog_folder_invalid");
    }
  }

  return {
    async prepare(path) {
      if (!path) return null;
      const info = await inspect(path);
      const identity = folderIdentity(info.dir);
      if (!identity) fail("blog_folder_changed");
      const confirmationId = randomUUID();
      if (pending.size >= 8) pending.delete(pending.keys().next().value);
      pending.set(confirmationId, { ...info, identity, expires: Date.now() + 900000 });
      return { confirmationId, folder: info.dir, name: basename(info.dir), framework: info.framework,
        collection: info.collection, count: info.count };
    },
    async take(key) {
      const review = pending.get(key);
      pending.delete(key);
      if (!review || review.expires < Date.now() || folderIdentity(review.dir) !== review.identity)
        fail("blog_folder_changed");
      const next = await inspect(review.dir).catch(() => fail("blog_folder_changed"));
      if (next.dir !== review.dir || next.framework !== review.framework || next.collection !== review.collection ||
          next.count !== review.count || folderIdentity(next.dir) !== review.identity) fail("blog_folder_changed");
      return review;
    },
    cancel: key => pending.delete(key),
  };
}
