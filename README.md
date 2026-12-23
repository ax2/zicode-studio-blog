# ZiCode Studio Blog

Studio 的独立博客应用。源自 [ZiCode Studio Desktop 1f007cd8](https://github.com/ax2/zicode-studio-desktop/tree/1f007cd8)，采用 MIT 许可。开发环境从 [Studio SDK](https://github.com/ax2/zicode-studio-sdk) 的正式发布包按锁恢复，无需克隆桌面仓库。

## 本地开发

博客可在本仓库独立开发和测试，无需启动桌面或其他子应用。安装 Bun 1.4.3、Node.js 22 或更新版本。原生模式另需 Rust stable 和 Windows C++ 生成工具。

```powershell
bun install --frozen-lockfile
# 前端内存模式
bun run dev --port 5191 --strictPort
# 或先构建 Rust 文件服务，再以原生模式启动
cargo build --locked --manifest-path native/Cargo.toml
bun run dev --mode native --port 5181 --strictPort
```

打开终端输出的本机地址。上述端口为博客专用建议值，端口占用时可更换为其他空闲端口。内存模式刷新即重置，原生模式在临时 Astro 站点运行真实的文件读写、版本冲突检查和图片扫描，进程退出后清理。页面支持中英切换、开发源码映射和 Vite 热更新。浏览器本地存储可保留未保存草稿。调试入口不连接真实凭据、Git 或线上发布服务。真实站点选择、工具链、发布及同步在 Studio 内验收。

## 跨功能验收

运行 `bun run test:acceptance` 可独立核对 Astro 和 Hugo 的本地编辑流程。每组用例由 Rust 调试宿主新建临时目录，载入 11 篇合成文章和配套图片、模板。测试通过 SDK 加载博客界面，在 jsdom 中操作实际组件，调用 Rust 读写文件和扫描图片。它会核对失效链接定位、图片说明修订、资源引用、重复永久链接、改址影响和标签合并。两个批量操作交错修改同一篇文章，检查旧预览无法覆盖新内容。重新挂载应用后，再逐字节核对全部文件。进程退出时清理样站。

最后，测试在编辑期间从外部改写原文，依次尝试覆盖原文、保存到已有文件名、另存为新草稿，重新打开后核对两个版本。该命令与日常 `smoke:native` 分开执行。只为显示预检面板提供空闲构建状态，不启动站点构建、Git 或发布。桌面窗口、原生目录选择和实际部署另行验证。

## 本机无法通过 SSH 连接服务器时，如何发布文章

先在 Studio 打开自己的 Astro 或 Hugo **站点目录**。下列入口取决于宿主能力，独立调试站点已禁用对外发布。本仓库的工作流只验证和打包博客应用，发布文章要使用站点自己的部署渠道。

### 已有站点仓库和部署流程

1. 确认站点仓库允许通过 [HTTPS 访问 GitHub](https://docs.github.com/en/get-started/git-basics/about-remote-repositories)，并先检查推送是否会自动部署。如果生产上线需要单独确认，先由站点维护者设置手动发布或审批。
2. 保存文章，打开“站点操作”中的“同步文章到 GitHub”，核对文章、图片、删除项和目标，再确认推送。若结果不明，先用“刷新博客 Git 状态”检查本地状态，再核对 GitHub 上的提交。重试只发送已有提交，后续编辑需要另行审核。
3. 在“通过 GitHub Actions 发布”中选择“核对已推送的提交”，打开该提交的检查记录。核对本身不会启动部署。若已有部署运行，先查看结果，避免重复发布。若需[手动运行工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)，默认分支上的工作流需要支持 `workflow_dispatch`，执行人需要写入权限。启动前核对站点、分支和提交编号，防止分支已指向其他版本。
4. 保留现有服务器时，可以由站点工作流生成静态文件，再由获准的服务器端部署程序通过 HTTPS 拉取已审批版本。该程序需要另外配置。纯静态站点也可选择 [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)。工作流列表中可能只有测试，请先确认哪个流程负责上线。

### 只能通过现有运维渠道导入静态文件

1. 在“站点详情”中构建并预览，选择“将本次构建发布到目录”。使用外部工具构建时，选择“将已构建站点发布到目录”，先确认产物包含最新修改。
2. 核对文件清单和新目标目录。如果核对期间又保存了文章，取消旧核对，重新构建后再选择产物。保存文章不会自动更新已构建的文件。
3. 点击“确认本地发布”。本地回读通过后，只将这份静态产物交给获准的发布渠道。不要上传整个源码目录、凭据或草稿。需要回退时，可以从“最近本地发布”中选择已核验的历史版本，重新发布到新文件夹。

两条路径都需要核对实际部署的版本，再打开线上文章和图片检查内容。保留上一次通过核验的版本以便回退。Git 推送成功、检查通过或本地回读成功都不能单独证明线上内容已更新。

## 应用测试和发布

```powershell
bun run verify
bun run test:native
bun run smoke:native
```

第一条命令检查类型、运行前端测试、构建并打包。可用 `bun run test src/Blog.test.tsx` 单独运行博客界面测试，其中提交失败和重试使用模拟宿主。第二条运行 Rust 单元测试。第三条构建原生宿主并通过本地 HTTP 接口验证读写、过期写入和越界拒绝。

发布时更新 package.json 的版本并推送相同版本的 vX.Y.Z 标签。Windows CI 验证通过后发布 studio-blog.json，其中只收录应用源码、测试、样式、翻译和五个 Rust 业务模块。无需 npm 发布权限，调试宿主不会进入桌面安装包。

应用只依赖 @zicode/studio-sdk 的公开入口。sdk/index.ts 由应用的版本锁固定。sdk/dev.ts 用于独立环境，桌面环境由 Studio 提供本地化、Markdown 和 Articles API。

桌面仓库验证版本、SDK 和摘要后，为每个子应用单独提交锁文件升级 PR。桌面构建只恢复已合入锁文件的版本。本仓库的开发分支和本地调试不会改变桌面发版内容。标签发布要求工作树干净，包小于 8 MiB 且最多 500 个文件。详见[交付流程](https://github.com/ax2/zicode-studio-desktop/blob/main/docs/studio-apps.md)。

## 单独运行和升级 SDK

在本仓库使用 Node 22、Bun 1.4.3、Git 和 curl。运行 `bun install --frozen-lockfile` 时从 [Studio SDK](https://github.com/ax2/zicode-studio-sdk) 的正式发布包按锁恢复，无需桌面源码或相邻工作目录。

- `bun run dev` 启动[内存模式](http://127.0.0.1:5191/)。在 `src/` 设置断点，开发宿主位于 `dev/`。
- `bun run dev:native` 启动[独立 Rust 服务](http://127.0.0.1:5181/)。服务只监听本机。按 Ctrl+C 停止。操作系统的窗口和授权仍需在桌面验收。
- 切换分支后可运行 `bun run sdk:restore`。通过 `bun run sdk:verify` 检查文件，通过 `bun run verify` 验证应用。首次离线恢复可用环境变量 `STUDIO_SDK_ARCHIVE` 指定对应版本的 `studio-sdk.json`。摘要和版本检查仍会执行。

[使用清单](studio-sdk.files.json)中的路径都由[版本锁](studio-sdk.lock.json)管理。请在 SDK 仓库修改共享模块，本地编辑会阻止覆盖。[自动升级](.github/workflows/studio-sdk.yml)每六小时检查正式版，兼容升级只修改 SDK 锁，检查通过后合并。应用包声明接口版本 `1.0.0`，不包含 SDK 源码。更新 SDK 不会发布应用或桌面安装包。
