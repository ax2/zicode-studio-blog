import { t } from "@zicode/studio-sdk";
import type { Request, Site } from "../../src";
import { messageForError } from "../../src/messages";

export type SiteInfo = {
  id: string; name: string; framework: "astro" | "hugo"; linked?: boolean;
  folder?: string; removable?: boolean; unavailable?: boolean;
};
export type Directory = { selected: string; sites: SiteInfo[]; canPickFolder?: boolean };
export type FolderReview = {
  confirmationId: string; folder: string; name: string;
  framework?: "astro" | "hugo"; collection?: string; count?: number;
};
export type Action = Request & { name?: string; framework?: string; starter?: boolean; rollbackId?: string; external?: boolean };
export const l = (zh: string, en: string) => document.documentElement.lang === "zh-CN" ? zh : en;
export function asset(site: string, name?: string) {
  if (!name?.startsWith("/") || name.startsWith("//")) return undefined;
  let path: string;
  try { path = decodeURIComponent(name.split(/[?#]/, 1)[0]); } catch { return undefined; }
  if (!/^\/(?:images|heroes|uploads|blog)\/.+\.(?:png|jpe?g|webp|svg|gif|avif)$/i.test(path) || path.includes("..")) return undefined;
  return "/__studio/image?" + new URLSearchParams({ site, name: path });
}

export function explain(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  const labels: Record<string, string> = {
    blog_folder_picker: l("未能打开文件夹选择器。请关闭其他选择窗口再试。", "Close any other folder picker and try again."),
    blog_folder_changed: l("目录已移动、内容变化或确认已过期。请重新选择。", "The folder changed or the review expired. Select the folder again."),
    blog_folder_invalid: l("请选择包含 Astro 或 Hugo 配置和文章的本机目录，或用空目录新建站点。", "Choose a local Astro or Hugo site with its configuration and articles, or an empty folder."),
    blog_folder_duplicate: l("该目录已在站点列表中。请直接切换，或先移除旧关联。", "This folder is already listed. Switch to it or remove the old link first."),
    blog_folder_active: l("请先切换到另一个站点，再移除关联。", "Switch sites before removing this link."),
    blog_image_invalid: l("请选择有效的 PNG、JPEG 或 WebP 图片，大小不超过 8 MiB。", "Choose a valid PNG, JPEG or WebP image up to 8 MiB."),
    blog_build_route: l("文章地址有冲突或格式不正确。请先检查永久链接。", "Check duplicate or invalid permalinks."),
    blog_build_metadata: l("文章信息无法解析。请检查 YAML、日期、草稿状态与推荐列表。", "Check frontmatter, draft status and recommendations."),
    blog_local_git_failed: l("本地 Git 操作未完成，请刷新状态并检查副本。", "Local Git failed. Refresh and check the replica."),
    blog_local_sync_pending: l("已生成本地提交，副本尚未接收。请核对后重试。", "Local commit saved. Check the replica and retry."),
    blog_pull_unavailable: l("下载或回读失败。请检查模拟站点并刷新当前版本。", "Download or readback failed. Refresh the live version."),
    blog_pull_mismatch: l("文件内容与审核清单不符，已停止切换。", "The files differ from the approved manifest."),
    blog_invalid_manifest: l("发布清单有误，请重新构建并核对。", "Invalid manifest. Build and review again."),
    blog_local_tls_unavailable: l("未能生成本机证书。请检查 OpenSSL 安装。", "Check that OpenSSL is installed."),
    blog_site_name: l("请填写 1 到 50 个字符的站点名称。", "Use 1 to 50 characters for the site name."),
    blog_local_failed: l("本地操作未完成，请刷新状态并重试。", "Local operation failed. Refresh and retry."),
    blog_worker_closed: l("文件服务已停止，请重启博客应用。", "File service stopped. Restart the blog app."),
    blog_publish_too_large: l("站点超出 5,000 个文件或 256 MiB 的模拟发布上限。", "Site exceeds 5,000 files or 256 MiB."),
    blog_build_review_changed: l("文件已变化，请重新构建后再核对。", "The files changed. Build again before reviewing."),
  };
  return labels[code] ?? t(messageForError(error));
}

let selected: string | undefined;
export async function invoke<T>(message: Action): Promise<T> {
  const request = message.site || !selected ? message : { ...message, site: selected };
  const response = await fetch("/__studio/blog", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  });
  if (response.status === 413) throw Error("blog_file_too_large");
  if (!response.ok) throw Error(l("本地服务暂时不可用。", "The local service is unavailable."));
  const result = await response.json();
  if (result.error) {
    // Preserve conflict codes for the shared editor. Translate standalone errors at the host boundary.
    const code = String(result.error);
    if (/^blog_(?:folder_|local_|pull_|worker_|invalid_manifest|site_name|build_metadata|build_route|publish_too_large)/.test(code))
      throw Error(explain(code));
    throw Error(code);
  }
  if (message.action === "choose" || (message.action === "list" && !selected)) selected = (result.data as Site).root ?? undefined;
  return result.data;
}
export function preference(name: string, fallback: string) {
  try { return localStorage.getItem("blog.studio." + name) ?? fallback; }
  catch { return fallback; }
}
export function remember(name: string, value: string) {
  try { localStorage.setItem("blog.studio." + name, value); } catch { /* Optional display preferences only. */ }
}
export function readableTime(value: string) {
  return new Date(value).toLocaleString(document.documentElement.lang, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
