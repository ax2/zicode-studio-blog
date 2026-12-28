# 博客跨机交接

[开发计划](PLAN.md) · [调试与架构说明](../README.md) · [稳定版本](https://github.com/ax2/zicode-studio-blog/releases/latest) · [构建记录](https://github.com/ax2/zicode-studio-blog/actions/workflows/release.yml)

## 从哪里开始

2026-12-27 核对的正式版本为 [v0.1.6](https://github.com/ax2/zicode-studio-blog/releases/tag/v0.1.6)，发布提交 [1f4ad001be](https://github.com/ax2/zicode-studio-blog/commit/1f4ad001bedc1c5a369b67e3f4f8a2fe836decb2)。新开发先获取远端 main，再确认对应 Issue 和 PR 的最新提交。复现已发布版本时使用标签。

建议单独开一个博客应用独立会话。只改本仓，先读 [AGENTS.md](../AGENTS.md) 和 [计划](PLAN.md)。从 [Project #4](https://github.com/users/ax2/projects/4) 按 Repository 筛选 ax2/zicode-studio-blog，核对模块、负责会话、优先级与依赖。无需复制另一台机器的会话、开发缓存或整套桌面仓库。

## Windows 独立启动

准备 Git、GitHub CLI、Node.js 22.13 或更高的 22.x 版本及 Bun 1.4.3。原生调试还需要 Rust stable 与 Visual Studio C++ 构建工具。模拟 HTTPS 时另需 Git for Windows 附带的 OpenSSL。首次安装需要联网。以下命令适用于空目录。

~~~powershell
git clone --config core.longpaths=true https://github.com/ax2/zicode-studio-blog.git
Set-Location -LiteralPath .\zicode-studio-blog
git status --short --branch
gh issue list -R ax2/zicode-studio-blog --state open --limit 100
gh pr list -R ax2/zicode-studio-blog --state open --limit 100
bun install --frozen-lockfile
bun run dev
~~~

若已有检出，先查看本地差异、当前分支和上游，执行 `git fetch origin` 后再选择工作分支。不要覆盖未推送提交。开发入口为 `src/`、`standalone/`、`native/` 与 `dev/`。默认访问 [127.0.0.1:5191](http://127.0.0.1:5191/)，以终端实际地址为准。

## 最小验证

打开空白测试工作区，创建示例站点和草稿，重启核对正文、标签与预览。运行 `bun run test:standalone` 后可用 `node --test standalone/tests/submission.mjs` 单独回放最终响应丢失、只读核对、竞争提交与回退。进入 `bun run demo:delivery` 的临时工作台可手动核对发布清单与服务器回执，退出时输入 `stop`。

真实站点在独立私有源码仓库中。先获取授权并干净检出，点击“打开已有站点”，选择含 `astro-site/` 的外层目录或 Astro 项目目录，确认文章路径和数量。关联后保存会写回源码。工作台数据、日常文章和本地媒体不会随应用仓迁移。

交付采用作者端签名、私有 GitHub 交付仓库和接收端 HTTPS 拉取。新作者机按[交付说明](https://github.com/ax2/zicode-studio-blog/blob/main/docs/https-delivery.md)配置独立身份，接收端须认可作者公钥。日常发布无需服务器 SSH。不要复制凭据、私钥或确认文件。接手和回归只用隔离测试环境。另见[站点管理约定](https://github.com/ax2/zicode-studio-blog/blob/main/docs/site-management.md)和[作者命令行](https://github.com/ax2/zicode-studio-blog/blob/main/docs/author-cli.md)。

结束调试后按改动范围运行以下检查，记录实际使用的提交、测试数据类型和仍未覆盖的场景。单独运行原生调试可用 `bun run dev:native`。

~~~powershell
bun run verify
bun run test:native
bun run smoke:native
~~~

## 在途分支

核对时没有开放 PR。请在[当前分支列表](https://github.com/ax2/zicode-studio-blog/branches)和[最新 PR](https://github.com/ax2/zicode-studio-blog/pulls)检查交接后的工作，勿把归档或临时测试分支当成主线。

## 完成交接

将改动、验证和限制记录到本仓对应 Issue，提交到自己的分支。日常开发保持当前版本。正式发布时按 [README](../README.md) 和发布工作流生成带版本与摘要的源包。桌面使用已发布版本，仓库间只交换稳定源包与公开协议。
