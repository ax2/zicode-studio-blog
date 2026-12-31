# 使用本机 GitHub 登录审核和交付静态站点

适用于同一 GitHub 个人账号下的两个独立仓库。源码仓库提供可核实的提交，另一个私有仓库负责中转已审核的静态文件。接收端继续使用自己的身份。作者无需连接服务器。

## 准备

- 使用可信的 Node.js、Git、GitHub CLI 和博客独立版原生 worker。从独立版项目根目录运行下列命令。若已设置共享的 `CARGO_TARGET_DIR`，继续使用该目录内的 `debug/studio-blog-dev`。Windows 文件名带 `.exe` 后缀。
- 先按[部署说明](https-delivery.md)准备中转仓库、签名身份和接收端。GitHub CLI 登录的个人账号需要读取源码、读写中转仓库 Contents 和读取 Deployments。建议核实本机登录的实际授权范围。若需让源码和交付使用不同的凭据，请使用发布中心的独立凭据文件模式。
- 从可信的已提交源码生成完整的外部产物。Astro 使用 `dist/`，Hugo 使用 `public/`。审核不会执行站点脚本、构建站点、提交、拉取或重置源码。构建过程若会改写跟踪文件，请先在单独的构建目录处理，保留日常工作区的本地内容。审核前仍需人工核实静态产物确实来自该提交。
- 在两个仓库及站点之外创建仅当前用户可访问的可写配置目录。配置、签名私钥和各自的公钥使用绝对路径。以下示例的路径、仓库名称、数字 ID、排除范围及通道需按实际情况替换。不要在配置中添加任何 `credentials` 字段。

```json
{
  "role": "publisher",
  "provider": "github",
  "channel": "example-site",
  "repository": "example-owner/blog-delivery",
  "repositoryId": 123456789,
  "sourceDir": "D:/sites/example/astro-site",
  "sourceGuard": {
    "root": "D:/sites/example",
    "branch": "main",
    "repository": "example-owner/blog-source",
    "repositoryId": 987654321
  },
  "protectArticles": true,
  "exclude": ["apps/", "blog/paths/"],
  "signingKey": "C:/private/example/author.pem",
  "publishers": ["C:/private/example/author.pub"],
  "receiver": "C:/private/example/receiver.pub"
}
```

每次命令必须明确传入 `--github-cli`。程序只向已登录的 GitHub CLI 请求 `github.com` 上所配置仓库所有者的登录，忽略 `GH_*` 和 `GITHUB_*` 环境变量。登录结果只在本进程中使用。站点、网页、接收程序和配置文件均不能启用此选项。

## 保留已有集合地址

站点要改名、合并或隐藏分类与标签时，可在完整构建前执行只读命令。它只返回上一次成功回执对应的分类、分类分页和标签文件名。不会包含文章、正文、密钥或本机目录。

```powershell
$profilePath = 'C:/private/example/publisher.json'
node standalone/deploy/author.mjs collections $profilePath --github-cli
```

输出是 UTF-8 JSON，格式为 `{ "format": 1, "current": null, "paths": [] }`。首次接入时清单为空。存在已验收版本时，`current` 为该版本的清单摘要。待回执、回执拒绝、签名不符或清单损坏时停止，不能把读取失败当作空清单。使用已适配的静态站点构建程序处理这份清单，旧入口可以保留不含正文的兼容页并指向有效站内目标。完整构建仍须生成回执、检查所有文章及受保护路径。命令不会构建或改写站点。

## 核对

```powershell
$profilePath = 'C:/private/example/publisher.json'
node standalone/deploy/author.mjs review $profilePath --github-cli
```

命令返回 JSON。核实 `sourceCheck.state` 为 `synced` 且 `head` 对应预期的源码提交。检查 `articles` 中的收录、隐藏、缺失和待复查数量，核对 `changes`、`fileCount`、`uploadBytes`、`skipped`、`flagged` 和 `protectedPages`。需要逐项核对静态路径、字节数和 SHA-256 时，加上 `--files` 重新审核。此选项包含已筛选的静态清单和拟移除路径，仅供本机查阅。不要把清单或输出粘贴到公开工单。

- `blocked: true` 时退出码为 2。修正源分支、未提交修改、文章缺页、受保护路径移除或非公开内容引用等问题后重新审核。
- `unchanged: true` 表示该清单已在当前版本。无变化或被阻止时均不产生确认摘要。
- `target` 是静态清单的版本标识。只有 `approval` 可用于确认。它还绑定源码证据、交付分支基准、配置、签名身份和有效期。有效期为 15 分钟，`expires` 为 Unix 毫秒时间。仍需逐项核对文件内容、媒体和页面展示。

## 单篇下线

将文章转为草稿并同步，再用当前源码重新构建。普通审核会将单篇下线作为受保护的删除拦截。只有 candidate 对应本次要下线的公开文章页，且其他审核项均通过时，才按其精确路径再次核对。以下示例使用虚构路径。

    node standalone/deploy/author.mjs review $profilePath --github-cli --files --unpublish blog/sample/index.html

核实返回的 unpublish、版本摘要及完整变更，再按下一节使用新生成的一次性确认摘要。不能将该选项传给发布命令。路径必须唯一对应一篇现有草稿，且只能移除一个受保护的常规文章页。自定义路由、集合、首页和多页移除仍被拦截。接收端根据签名指令和当前清单重新核对，未通过时保留现有版本。

## 确认与回执

核对后，手动将下面的占位值替换为本次审核的完整 `approval`。不要将审核命令的输出直接管道到确认命令。

```powershell
node standalone/deploy/author.mjs publish $profilePath --github-cli --approve '<本次审核摘要>'
node standalone/deploy/author.mjs status $profilePath --github-cli
```

同一配置目录下，每个目标通道只保留当前确认记录和防止历史回退的检查点。不要将它们放入仓库或同步给其他工作站。新审核会替换旧记录。确认会重新核对并消耗摘要，上传结束时还会核对源码与文件。配置、版本、内容或凭据对应的签名身份变更后需要重新审核。

`submitted` 表示已提交指令。查询返回 `pending` 时等待接收端处理，`rejected` 时查看错误并核对原站。收到 `verified` 后检查 `current` 与预期 `target` 完全相同，`probe` 为 `https`，核对回读项数量和实际公开页面。仅回环回读不能证明公网已更新。查询期间保留配置和源码目录。

错误以 `phase: "error"` 和简短错误码返回，退出码为 1。网络超时或进程中断后先查询状态，避免在提交结果尚不明确时重复发布。

最终提交响应丢失时，作者端会先只读核对通道。若返回 `blog_deploy_uncertain`，保留错误中的 `id`，运行上面的 `status` 命令。只有完整 `id` 相同，才能把通道结果归到这次提交。另一位作者也可能交付同一个 `target`。指令匹配后仍要核对服务器回执。不要重复使用已消耗的 `approval`。

如果进程在最终提交期间退出，使用相同配置目录、作者、站点和通道运行 `status`。有待核对记录时，结果中的 `submission.id` 是本机保存的指令编号，`submission.matches` 表示本次查询的通道指令是否一致。值为 `false` 时，通道的 `verified` 不能证明本次提交成功。匹配后会清除待核对记录，查询不会重发指令。
