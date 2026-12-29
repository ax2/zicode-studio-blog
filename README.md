# ZiCode Studio Blog

[开发计划](docs/PLAN.md) · [跨机交接](docs/HANDOFF.md) · [开放事项](https://github.com/ax2/zicode-studio-blog/issues) · [待评审改动](https://github.com/ax2/zicode-studio-blog/pulls)

在自己的电脑上写作、管理多个 Astro 或 Hugo 站点、核对 Git 改动和预览整站。确认发布后，两台作者电脑都能通过私有 GitHub 仓库交付静态文件。服务器主动拉取，不需要作者能登录服务器。独立版只需要这个仓库。独立版和 Studio 内置博客共用写作工作台。Windows 构建和 GitHub 适配代码取自 [ZiCode Studio Desktop 47c8d521](https://github.com/ax2/zicode-studio-desktop/tree/47c8d521/src-tauri/src/blog_workspace)，采用 MIT 许可。

## 在 Windows 上打开

1. 首次开发准备 Node.js 22 或更高版本、Bun 1.4.3、Git for Windows、Rust stable 与 MSVC C++ 生成工具。HTTPS 模拟使用 Git for Windows 附带的 OpenSSL 或 PATH 中的 OpenSSL。运行 `bun install --frozen-lockfile` 安装前端依赖，并按锁恢复 SDK。
2. 双击**本仓库内**的 [Start-StudioBlog.cmd](Start-StudioBlog.cmd)，或在 PowerShell 中运行 `.\Start-StudioBlog.ps1`。保持窗口打开。首轮会编译 Rust 文件服务，出现地址后访问 [本地工作台](http://127.0.0.1:5191/)。
3. 点击左上角站点名切换或新建站点。首次空工作区附带合成的“山海手记”和“北岸通讯”。新建时默认留空，勾选“加入示例文章和插图”可预览最新版模板。升级应用不会改写已有站点的模板。文章、图片、Git 副本、构建和发布历史保存在 `.studio-blog/`，重启后仍在。它已加入忽略清单，备份时请包含整个工作区。未保存的恢复副本保存在当前浏览器对应地址的本地存储中。
4. 按 Ctrl+C 退出服务。如果原启动窗口还在，直接使用其地址。端口冲突时另选空闲端口。启动入口不会关闭其他程序，也不会自动打开浏览器。

```powershell
# 显示实际仓库、工作区和端口，不启动程序
.\Start-StudioBlog.ps1 -Info

# 独立的另一个工作区。5193 是写作台，5194 是首次选中站点的访客入口
.\Start-StudioBlog.ps1 -Port 5193 -SitePort 5194 -Workspace .cache\review

# 关联已有站点。保存和图片导入会写入这个目录，请先备份
.\Start-StudioBlog.ps1 -Site D:\sites\notes
```

启动器优先使用 PATH 里的工具，也识别工作区工具目录 `../../tooling` 或 `STUDIO_TOOLING` 下的 Bun 和 Rust。只调整当前进程的环境。使用单独安装的工具时可直接运行 `bun run dev`。默认编辑器端口为 5191，`bun run start` 默认使用 5181。`--site` 可以重复指定本次启动要加载的站点。

## 站点管理

已接入版本 1 设置的 Astro 站点，在左栏打开「站点管理」。可安排首屏、置顶、推荐、热门和归档，维护专题、专栏、分类、标签、静态页及页头页脚菜单，检查站点地图、搜索摘要和机器可读索引。原文标签工具仍可处理文章源文件。

在概览按标题、专栏或公开网址查找文章引用，在文章展示中预览手选文章与线上周榜的合并顺序。先核对变更，再保存到本机。可选的线上检查、GitHub 设置同步和生产交付分别启用。详见[站点管理与接入约定](docs/site-management.md)。

## 选择已有站点或新建目录

在 Windows 编辑器里点左上角站点名，选择 **打开已有站点**。在系统文件夹窗口选取本机源码目录。核对完整路径、文章目录和篇数，再点 **关联并打开**。工作台只记住目录和显示名称，关联时不会生成模板、初始化 Git 或更改站点配置。保存文章、修改推荐和导入图片会写回原目录。请保留站点备份。站点自有的外部监听或部署工具仍由作者管理。

| 站点 | 应选择的本机目录 |
| --- | --- |
| Astro | 含 `astro.config.mjs` 等 Astro 配置和 `src/content/blog/` 的项目，也支持外层目录下的 `astro-site/` |
| Hugo | 含 `hugo.toml`、`hugo.yaml`、`hugo.yml` 或 `hugo.json`，并有 `content/posts/`、`content/post/` 或 `content/blog/` 的项目 |

仅有线上网址或生成后的静态文件时，需先在本机准备源码。若要另建站点，选择 **新建站点 → 选择目录**，指定空目录。选中已有站点时，界面会自动切换到关联确认。其他非空目录不会写入模板。自选目录的 Git 由作者管理，默认不联网。

从界面关联的目录会在下次启动时保留。要移除关联，请切换到其他站点，再点目标行右侧的 × 并确认。原站点文件保留。目录被移动或替换时请移除旧关联，再选择新位置。网页不能直接传入任意路径，选取结果仅供单次确认，15 分钟后过期。

## 写作与预览

独立写作台、调试预览和桌面内置博客共用[写作工作台](src/BlogWorkbench.tsx)。左侧分别筛选草稿、置顶、推荐和待同步文章。列表支持按日期或标题排序，按 `/` 搜索标题、简介、文件名、分类或标签。搜索框下的分类和标签按完整名称匹配，可以组合使用。窄面板从编辑器返回列表时保留筛选和搜索词。按 Esc 退出专注或返回编辑器。

新文章默认为草稿。展开「属性」可以选择已有分类和标签、点击 × 移除，或直接输入新词。置顶和推荐勾选项随文章保存，分别写入 `pinned` 和 `recommended`，已有布尔字段 `featured` 的文章沿用原字段。站点主题决定这些字段的显示效果。使用站点管理的站点可从属性进入「首页置顶」或「首页推荐」，系统会按当前文章筛选，需单独核对并保存编排。按 Ctrl+S 保存文章到本地。右上角「发布」只打开发布中心，构建、导出与交付各自需要核对。

在「写作」中直接编辑正文，输入 `## ` 开始二级标题，或选中文字后使用工具栏和 Ctrl+B、Ctrl+I。站点图片显示在原文位置，点击工具栏上箭头可收起标题、封面和属性。切换到「源码」可以编辑 Markdown、HTML 片段和主题专用语法，工具栏下方的缩略图可放大。两种模式共用同一份草稿。只切换模式不会重写文章，编辑过的段落可能按 Markdown 规则重新排版。可视化编辑器无法加载时会退回源码。

预览始终展示完整封面，自动检查图片说明和站内链接，有问题时可在文末展开并跳转到源码。文章预览和内置站点主题支持段落、强调、表格、图片及 `post-site-intro` 作者说明等 HTML 片段。仅保留允许的格式，忽略脚本、事件属性、任意样式和远程图片。

- Studio 使用宿主的目录选择器与主题。「设置」中可选择站点或文章库的发布配置，「版本同步」中可核对 Git 改动与 GitHub 提交。宿主只提供引用检查时，在编辑区或「图片」中选择当前 Astro 站点的 `public` 或 Hugo 站点的 `static` 目录。仅读取 `images`、`heroes`、`blog`、`uploads` 下单张不超过 32 MiB 的站点图片。文件留在本机，切换站点或退出后需重新选择。可在「图片」中断开。封面选择和图片导入使用独立版。
- 独立版提供多站点选择、图片管理、模拟站点和 HTTPS 拉取交付。可以在设置中切换中英文，在导航底部切换明暗主题。
- 已安装的桌面应用使用对应版本锁定的博客源包。本地改动或独立启动不会替换安装内容。要查看当前代码的内嵌布局，可在本仓运行 `bun run dev:memory`，访问 `http://127.0.0.1:5191/?lang=zh-CN`。调试入口使用临时样例，不提供真实发布授权。

### 独立版的图片与预览

- “文章属性”管理标识、日期、简介、分类、标签、草稿和封面。Markdown 工具栏可从站点选择图片，也可导入不超过 8 MiB 的 PNG、JPEG 或 WebP。确认导入后，原图立即保存到 `public/uploads` 或 `static/uploads`，同一内容复用一份文件。取消编辑不会删除已导入的图片。发布前请核对原图和元数据。
- 编辑时可以检查链接、图片说明和改址影响。标签管理支持合并与永久链接检查，图片资源显示引用关系。站点支持时可在文章属性中调整首页推荐。标题和正文以外的原有 YAML 字段会保留。外部修改会阻止过期保存，可另存为新草稿。
- 默认构建使用内置主题，渲染 Markdown、支持的 HTML 片段和本地资源，跳过草稿和已下线文章，不运行站点脚本或 MDX 组件。要核对自定义主题，使用对应的官方工具或导入外部已构建目录。未保存文章可以单独预览，预览产物不能转为发布版本。

### 编辑器依赖

两端按需加载同一个 Milkdown 模块。修改 [编辑器实现](editor/engine.ts) 或更新锁定依赖后，执行 `bun run editor:build`，连同生成的 `src/visualEngine.ts` 一起提交。模块包含依赖许可，`bun run pack` 会核对生成结果。桌面源码包逐文件对应仓库，无需在桌面另装 Milkdown。

### 大站点的只读预览

内置主题只收集文章使用的静态图片。Astro 文章带有「私密」标签，或发布时间尚未到达时，不会进入内置主题的公开列表、文章页或图片清单。缺图时，审核界面会列出路径。确认后仍可预览正文，这次构建不能用于导出或发布。补齐图片或更正引用后，请重新构建。

要看本机已有的原主题，请在构建前打开「站点预览」。工作台只读检查已有的 Astro `dist/` 或 Hugo `public/`，仅提供支持的静态文件，限制脚本和外部资源。已有页面可能早于源码，第三方模板生成的内容仍需单独核对。此预览允许目录总量达到 512 MiB，导出和模拟发布仍限 256 MiB。

## 发布单篇文章

1. 平时双击 `Start-StudioBlog.cmd` 可在本地写作。**先保存当前改动**，不同启动模式的本机恢复草稿分开存放。若 Windows 暂时占用原文，工作台会短暂重试并重新核对磁盘内容。若仍失败，保留页面，尝试「另存草稿副本」或使用「展开 Markdown，复制备份」保留正文与属性。
2. 首次准备推送时，关闭本地启动窗口，双击 `Start-StudioBlog-GitHub.cmd`，选择包含 `.git` 的可信仓库根目录。站点位于其直接子目录 `astro-site` 时也选择外层仓库。只对本次启动授权。普通关联目录不会自动启用 Git。Studio 内置版使用宿主提供的 Git 能力。
3. 打开文章，点右上角「发布本篇」。有改动时先保存，草稿需明确同意取消草稿标记。核对当前文章和关联图片后，点「确认推送到 GitHub」。其他文章不会一起提交。已有待推送提交时前往「版本同步」核对并重试。示例站点只同步本机副本，整站预览、导出与交付仍在「整站发布」。
4. 也可从「发布中心」顶部的「发布单篇文章」核对当前文章。支持增量路由的 Astro 站点可选用[单篇文章与图片增量构建](docs/auto-delivery.md#发布单篇文章和增量构建)。推送只更新源码分支。部署端启用[自动构建与签名交付](docs/auto-delivery.md)后，GitHub Actions 构建本次提交，接收端默认每轮等待 60 秒，通过 HTTPS 拉取签名静态版本。工作台的推送成功提示不代表上线，请核对服务器回执与访客页面。

**本机试用**　双击 `Start-StudioBlog-AutoDemo.cmd` 或运行 `bun run demo:auto`，打开终端里的写作台和模拟站点。等待首次 `verified`，在「山海手记」修改一篇文章并点「发布本篇 → 同步到本地副本」。接收端每 2 秒检查一次，下一次 `verified` 后刷新模拟站点。无需真实 GitHub 账号，退出时删除本次演练数据。普通写作台与手工交付流程保持原样。

## 从私有 GitHub 仓库拉取发布

打开 **发布中心 → 服务器拉取**。默认只在本机预检，选择“核对外部产物”检查已有的 Astro `dist/` 或 Hugo `public/`，也可核对本次完整构建。清单支持文件筛选、仅看变更和分页，列出将被移除的内容。发现已识别的非公开页面引用时会阻止交付。

- **先演练**。运行 `bun run demo:delivery`，打开终端列出的编辑器地址。使用合成站点、独立 Git 对象库和本机 HTTPS 接口。无需 GitHub 账号，不会连接生产环境。
- **跨机交付**。首选单独的私有 GitHub 仓库。用 `--site` 关联站点，`--delivery` 指定站点专属配置。作者核对并确认后，服务器从中转仓库读入新版本，验证、切换、回读并签名回传结果。等待回执时可以关闭编辑器。另一台电脑可以查看同一通道和发起回退。
- **部署接收端**。运行 `bun run build:receiver`，由服务器管理员按[部署与验收手册](docs/https-delivery.md)独立安装。服务器只需要 Node.js 22 或更高版本、独立凭据和配置。编辑器不持有服务器登录凭据。可选 S3 兼容存储使用相同的审批与签名协议。

## 在本机模拟服务器主动拉取

1. 保存文章，打开“发布中心 → 本机模拟”。选择“审核并构建站点”，核对来源、配置和文件后确认。通过“站点预览”检查私有预览。也可核对已有的 `dist/`（Astro）或 `public/`（Hugo）。外部产物可能早于当前文章，需单独确认。
2. 选择“核对本次构建”，检查访客地址、现有版本、目标版本、文件清单和摘要。确认后点击“通过 HTTPS 拉取并切换”。保存、Git 同步、构建和本次发布各自独立。
3. 打开“查看模拟站点”。也可以复制“本机模拟站点”的地址，像访客一样访问。尝试再改一篇文章，保存和预览时访客仍看到旧版。发布第二版后，可在“切换记录”中回退，再选“回读核验”检查页面和附件。
4. 如需交给已有运维渠道，展开“导出到本地目录与历史复查”。每次导出使用工作区下的新目录，界面显示完整位置。可复查差异，在导出区重新定位移动过的目录，或从核验通过的历史版本再次导出。

编辑器、预览和访客站点使用不同的本机 HTTP 地址，均只监听 `127.0.0.1`。**HTTPS 用于独立的模拟服务器进程主动下载产物**。确认后编辑器提供短时只读 HTTPS 源，接收端只得到本次证书、版本和地址，按清单拉取并校验文件。证书只在这次拉取中受信任，不安装到系统。接收端切换版本后逐文件从访客入口回读，失败时恢复原指针。重复拉取同一版本不会增加发布记录。模拟站点上限为 5,000 个文件、单文件 100 MiB、总计 256 MiB。预览和访客页面限制脚本及外部资源。

静态产物仍需人工核对。工具会过滤能识别的草稿专用图片和未引用的工作台导入图片，无法推断自定义脚本生成的所有私密内容。不要把源码、密钥、配置或私人附件放进静态目录。

## 可选的官方生成器

Windows x64 支持固定版本的 Hugo 和 Astro。工具仅放入忽略的 `.cache/standalone-engines/`，首次准备公开依赖需要网络。构建使用经过审核的文件副本，站点自己的安装脚本不会运行。

- Hugo 使用 [0.170.1 Windows amd64](https://github.com/gohugoio/hugo/releases/tag/v0.170.1) 的标准版，将 `hugo.exe` 放到上述目录。工作台校验可执行文件摘要，并限制 Hugo 外部命令和 HTTP 请求。支持内置布局、基础 `hugo.toml` 或 `hugo.json` 配置。
- Astro 使用 [5.16.6](https://www.npmjs.com/package/astro/v/5.16.6)、Bun 1.4.3 和仓库内的依赖锁。在 PowerShell 7.4 或更高版本运行下方准备命令，目标目录应为新目录。支持静态 `astro.config.mjs` 的 `output`、`site`、`base` 和 `trailingSlash` 字段。更复杂的项目可以导入外部构建结果。

```powershell
$tools = Join-Path $PWD '.cache/standalone-engines/astro-fixed'
.\scripts\prepare-astro.ps1 -Destination $tools -Bun (Get-Command bun.exe).Source

# 隔离构建。在隔离环境不可用时会报错并停止
bun run dev --astro $tools

# 直接构建。仅在信任站点代码及依赖时使用
.\Start-StudioBlog.ps1 -AstroDirect -Hugo
```

最后两条是不同启动方式，按需选择一条。只启用一个工具时可省略另一个开关。若 Windows 在 `CreateAppContainerProfile` 返回 `0x80070005`，表示当前进程无权创建 [AppContainer 配置](https://learn.microsoft.com/en-us/windows/win32/api/userenv/nf-userenv-createappcontainerprofile)。确认站点可信后可单独用 `-AstroDirect` 或 `bun run dev --astro-direct $tools` 启动。每次构建都要核对并勾选授权，隔离失败不会自动切换。直接模式以当前用户权限执行站点模板和依赖，能访问文件和网络。工具摘要、构建副本、进程数量、内存、超时和取消限制仍然有效。无需修改系统安全设置。

## Git 同步和真实发布边界

内置站点用独立的本地 Git 仓库和只在本机传递文件的副本验证同步。它们没有远端。保存后打开“版本同步”，选择文章和关联图片，核对删除项和内容后提交。暂存区或已审核内容变化时先刷新。若提交成功、传送失败，重试复用原提交，新编辑留在工作区。拉取只允许干净工作区快进。定时检查和拉取限当前可见且空闲的工作台，不自动提交或发布。

如需在 Windows 上启用已有站点的真实 GitHub 同步，先确认该站点仓库的推送是否会触发部署。**只有明确允许连接该仓库时才使用** `bun run dev --github-site D:\sites\trusted-blog`。所选仓库根目录须包含自己的 `.git` 目录，已配置相同的 GitHub HTTPS 拉取和推送地址及对应上游分支。工作台不创建远端，不采集 Git 密码。可查看差异、审核、确认推送、重试、核对已推送提交并查看已有 Actions 运行链接。核对提交不会手动触发工作流。仓库已有的推送触发器仍可能上线。

在“服务器拉取”中可以离线查找漏建、重复或早于源文件的文章页面，按标题和路径搜索后直接定位到编辑器。按需启用[源码版本核对和已发布页面保护](docs/https-delivery.md#核对文章和源码)，站点位于 Git 仓库的一级子目录时也可使用。

文章源码同步、确认交付和桌面集成分开授权。私有仓库中转不会修改源码仓库、推送工作区改动或调用 SSH。凭据只从启动配置引用的外部文件读取。仅有服务器本机回读时不表示公网已验收。真实站点和两机验收继续由 [#2](https://github.com/ax2/zicode-studio-blog/issues/2) 与 [#3](https://github.com/ax2/zicode-studio-blog/issues/3) 跟踪。

## 独立开发和测试

```powershell
bun run verify
bun run test:native
bun run smoke:native
bun run test:acceptance
bun run test:standalone
# 已准备固定工具时，运行真实生成器和已构建目录测试
bun run test:engines
```

- `verify` 检查 SDK、类型、界面测试、构建和打包。`test:native` 和 `smoke:native` 核对 Rust 业务模块、读写与本机接口。
- `test:acceptance` 通过 SDK、真实组件和临时 Rust 站点验证 Astro 与 Hugo 的编辑、冲突保护、批量修改和恢复。每站使用 11 篇合成文章。
- `test:standalone` 验证独立 HTTP 接口、本机 Git、图片导入、合成站点、构建、导出、HTTPS 拉取、回读与回退，不需要生成器。`test:engines` 使用本仓固定模板验证 Hugo、Astro 直接模式与预构建导入。在支持 AppContainer 的机器上另运行 `bun run test:isolated-astro`。
- `bun run dev:memory` 和 `bun run dev:native` 分别保留临时内存和临时 Rust 调试入口，支持 Vite 热更新。持久工作台修改界面后可运行 `bun run build:standalone` 并刷新，后端更新后重启。所有测试均不需要桌面应用。

## 应用包和 SDK

发布时更新 package.json 的版本并推送相同版本的 vX.Y.Z 标签。Windows CI 验证通过后发布 studio-blog.json，其中只收录应用源码、测试、样式、翻译和五个 Rust 业务模块。无需 npm 发布权限，调试宿主不会进入桌面安装包。

应用只依赖 @zicode/studio-sdk 的公开入口。sdk/index.ts 由应用的版本锁固定。sdk/dev.ts 用于独立环境，桌面环境由 Studio 提供本地化、Markdown 和 Articles API。

桌面仓库验证版本、SDK 和摘要后，为每个子应用单独提交锁文件升级 PR。桌面构建只恢复已合入锁文件的版本。本仓库的开发分支和本地调试不会改变桌面发版内容。标签发布要求工作树干净，包小于 8 MiB 且最多 500 个文件。详见[交付流程](https://github.com/ax2/zicode-studio-desktop/blob/main/docs/studio-apps.md)。

运行 `bun install --frozen-lockfile` 时从 [Studio SDK](https://github.com/ax2/zicode-studio-sdk) 的正式发布包按锁恢复。切换分支后可运行 `bun run sdk:restore`，使用 `bun run sdk:verify` 检查。首次离线恢复可用 `STUDIO_SDK_ARCHIVE` 指定对应版本的 `studio-sdk.json`，仍会检查摘要和版本。

[使用清单](studio-sdk.files.json)中的路径都由[版本锁](studio-sdk.lock.json)管理。请在 SDK 仓库修改共享模块，本地编辑会阻止覆盖。[自动升级](.github/workflows/studio-sdk.yml)每六小时检查正式版，兼容升级只修改 SDK 锁，检查通过后合并。应用包声明接口版本 `1.0.0`，不包含 SDK 源码。更新 SDK 不会发布应用或桌面安装包。

## Studio 共享设置

独立调试与本地运行默认使用本机 Studio 的 programming 场景，可用 ZICODE_STUDIO_SCENE 指定场景，ZICODE_STUDIO_SETTINGS_ROOT 指向隔离配置的 system 目录。刷新页面读取主题和语言，显式语言参数优先。“Studio 设置”按需读取可用模型、默认模型和本应用选择。只读，不传递密钥，不改变离线样例或真实发送权限。旧版只能显示已保存的模型引用。独立工作台入口在“设置 → Studio 共享设置”，本地指定过的语言和明暗偏好优先。
