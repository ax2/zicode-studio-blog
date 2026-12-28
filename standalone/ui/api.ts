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
    blog_settings_invalid: l("无法读取站点配置。请核对 studio-site.json 的版本、格式和 2 MiB 上限。", "Check the format, version and 2 MiB limit of studio-site.json."),
    blog_settings_aliases: l("标签别名文件无效，请核对 studio-tag-aliases.json 的名称、路径和写法。", "Check names, paths and spellings in studio-tag-aliases.json."),
    blog_settings_alias_mismatch: l("本机与 GitHub 的标签别名规则不同。请先同步站点模板，再重新核对。", "The tag aliases differ from GitHub. Sync the site template and review again."),
    blog_settings_adapter: l("当前站点未启用管理模板。文章编辑仍可使用。", "This site has no settings adapter. You can still edit articles."),
    blog_settings_changed: l("站点已变更或审核过期。保留了当前草稿，请重新核对后再保存。", "The site changed or the review expired. Your draft is intact. Review it again."),
    blog_settings_busy: l("另一窗口正在写入。请稍后重新核对。", "Another editor is writing. Please review again shortly."),
    blog_settings_managed: l("请在站点管理中调整推荐文章。", "Manage recommendations in Site manager."),
    blog_settings_stale: l("站点配置与产物未匹配。请在站点目录执行 npm run build:delivery，再核对外部构建。", "Run npm run build:delivery in the site folder, then review external output."),
    blog_settings_stats: l("线上统计未返回有效数据，已保留现有读数。", "Could not read live statistics. Existing counts are unchanged."),
    blog_settings_remote: l("无法核对 GitHub 上的站点设置。请检查私有仓库、主分支、登录及启动参数。", "Check the private repository, main branch, login and launcher settings."),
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
    blog_deploy_config: l("请检查启动时指定的中转配置和站点目录。", "Check the delivery profile and site folder."),
    blog_deploy_articles: l("此版本会移除受保护的文章页。线上仍保留上一版，请补齐后重新构建。", "Protected article pages would be removed. The previous site is unchanged. Restore the pages and rebuild."),
    blog_deploy_too_large: l("请缩小交付范围。最多 25,000 个文件、总计 4 GiB，单个文件 100 MiB，清单 12 MiB。", "Reduce the release to 25,000 files, 4 GiB total, 100 MiB per file and a 12 MiB manifest."),
    blog_deploy_busy: l("已有交付任务在运行，请稍后刷新。", "A delivery is in progress. Refresh shortly."),
    blog_deploy_cancelled: l("已取消，未提交发布指令。", "Cancelled before submitting a release."),
    blog_deploy_network: l("中转服务暂时不可用。请先刷新回执，再决定是否重试。", "Relay unavailable. Refresh the receipt before retrying."),
    blog_deploy_uncertain: l("本次指令的提交结果未确认。请先刷新回执，避免重复提交。", "Submission unconfirmed. Refresh the receipt before submitting again."),
    blog_deploy_timeout: l("等待超时，请刷新回执后再操作。", "Timed out. Refresh the receipt before continuing."),
    blog_deploy_invalid: l("无法核实发布指令或回执，请检查站点、签名与版本顺序。", "Check site identity, signatures and release order."),
    blog_deploy_conditions: l("中转服务未通过版本标识和条件写入检查，已停止交付。", "The relay failed its ETag and conditional write checks."),
    blog_deploy_denied: l("无法访问中转目录，请检查读写权限。", "Relay access denied. Check object permissions."),
    blog_deploy_default: l("请先确认私有仓库有默认分支和初始提交，并检查内容读取权限。", "Check the private repository's default branch, initial commit and Contents read access."),
    blog_deploy_private: l("仓库未通过私有性和身份检查。请使用独立、可用的私有仓库。", "Repository identity or privacy check failed. Use a dedicated private repository."),
    blog_deploy_rate: l("GitHub 暂时限制了请求。请稍后刷新回执，再决定是否重试。", "GitHub is rate limiting requests. Refresh the receipt later before retrying."),
    blog_deploy_github: l("GitHub 拒绝了这次请求。请确认仓库已初始化，分支和部署规则允许交付。", "GitHub declined this request. Check repository initialization and branch and deployment rules."),
    blog_deploy_failed: l("交付未完成，请核对目录、剩余空间与中转状态。", "Check the folder, free space and relay status."),
    blog_deploy_expired: l("发布指令已过期。请重新核对文件并提交。", "Release expired. Review and submit again."),
    blog_deploy_pending: l("已有待处理的发布指令，请先刷新服务器回执。", "A release is pending. Refresh the server receipt."),
    blog_deploy_readback: l("服务器回读不符，已恢复切换前的状态。", "Readback failed. The previous state was restored."),
    blog_deploy_probe_missing: l("发布清单缺少服务器要求核对的页面或资源，未切换。请检查构建和回读路径。", "A required page or asset is missing. Check the build and verification paths. The site was not switched."),
    blog_publish_changed: l("文件或目标版本已变化，或确认已过期。请重新核对。", "Content, release or approval changed. Review again."),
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
    if (/^blog_(?:folder_|settings_|local_|pull_|worker_|deploy_|invalid_manifest|site_name|build_metadata|build_route|publish_too_large|publish_changed)/.test(code))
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
