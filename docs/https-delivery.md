# 在作者电脑无法访问博客服务器时发布

作者在独立版审核静态文件，经 HTTPS 将已批准版本交给独立私有 GitHub 仓库。服务器默认每 60 秒主动检查专用分支，验证签名和文件后切换，再通过 GitHub Deployments 回传签名结果。两边无需建立彼此的网络连接。作者确认交付完成后即可关机。服务器无需安装 Studio、Bun、Git 或博客生成器。

持续运行时，接收端配置中的可选字段 `"pollSeconds": 15` 表示一轮正常结束后再等 15 秒。允许 10 至 60 的整数，默认 60。遇到请求失败或限流时仍等待 60 秒。缩短间隔会增加中转端请求次数，使用前请核对同一凭据下所有任务的可用配额。单次检查不受影响。

签名前重新读取来源、文章和完整文件清单。接收端默认在新目录中复用经摘要校验的本地文件，切换前校验完整候选目录。完成探测且签名状态已写入磁盘后，先回传回执，再清理过期版本。若仅回执上传失败，下一轮按已保存的指令编号补发，不重复切换。

```text
作者 A ─┐                              ┌─ 服务器接收程序 ─ 本机静态服务 ─ 反向代理
        ├─ HTTPS → 私有 GitHub 仓库 ← HTTPS ┘                      ↑
作者 B ─┘          发布分支 + 签名回执              服务器回读指定页面和资源
```

## 可选的接收端暂存复用

在接收端配置中设置 `"reuseStaging": true` 可减少频繁发布时的重复复制，默认关闭。轮询间隔独立设置，例如 `"pollSeconds": 10`。仅在接收端专用目录有足够空间时启用，按当前版、回退版和一份暂存副本预留空间。暂存目录不对访客提供服务。

- 首次建立暂存副本时，接收端在提交签名状态并尝试回传回执后，在后台独立复制文件。连续更新后，退出回退范围的旧目录可以直接作为下一份暂存目录，只需补齐差异。准备期间仍能访问当前版。下一次更新和正常退出会等待后台准备结束。
- 只复用路径、大小和摘要都相同的文件。暂存数据与当前版、回退版不共用硬链接。暂存目录损坏、缺件或多出文件时，接收端会尝试从干净目录重新组装。每次切换都按签名指令指定的清单核对整棵目录，再执行访客探测。下载数据损坏仍会拒绝更新。
- 关闭选项后恢复原流程。需要回收空间时，先停止接收端，核对专用根目录中由程序生成的 `standby-<64 位版本摘要>` 暂存目录。只清理确认属于缓存的目录，保留版本目录、清单和 `state.json`。

## 先在本机试用

1. 按 [README](../README.md) 准备 Windows 环境。运行 `bun run demo:delivery`，打开终端列出的编辑器地址。用合成数据和回环 HTTPS 服务模拟 GitHub 接口。Git 实际创建对象、提交和分支。不会联系真实仓库或目标服务器。
2. 打开“发布中心 → 服务器拉取 → 核对外部产物”。核对目标、版本、数量和清单，勾选确认。等到“服务器已核验”，访问终端列出的只读站点。
3. 使用内置主题构建，核对完整构建后提交第二版。核对上一版和待移除文件，尝试回退。在终端输入 `stop` 退出并清理本次演练目录。
4. 在真实本地站点先用离线模式。未传入 `--delivery` 也能预检。下例在仓库外配置额外保留路径，按需调整。示例中所有路径、仓库标识和域名都需替换，不能照抄成生产配置。

```json
{
  "role": "publisher",
  "sourceDir": "C:/sites/example",
  "channel": "blog-staging",
  "offline": true,
  "exclude": ["apps/", "blog/paths/", "blog/tag/", "sitemap", "robots.txt"]
}
```

```powershell
.\Start-StudioBlog.ps1 -Site C:\sites\example -Delivery C:\private\blog-staging\publisher.json
```

离线模式没有交付按钮。真实预检会读取本地文章目录、图片引用、静态目录和摘要，不运行站点脚本。仍需使用可信的构建流程生成完整站点。

## 核对文章和源码

打开“发布中心 → 服务器拉取 → 核对外部产物”。“文章收录”按站点文章目录逐篇对照静态文件。点数字可以筛选，按标题、源文件名或输出路径搜索。每页 12 篇。“定位”会先结束本次审核，再打开对应文章。修改、重新构建后需要重新核对。

| 状态 | 含义 |
| --- | --- |
| 已收录 | 一个可识别的输出路径匹配了这篇文章。 |
| 缺失 | 未找到预计页面。检查构建是否完整，或自定义主题是否改变了路由。 |
| 待复查 | 路径不明确、多篇文章共用一路径、存在多份输出，或外部页面早于源文件。 |
| 暂不公开 | 草稿、下线、标注为私密或计划在未来发表的文章。 |

预检识别常见的 Astro、Hugo 文章路径、目录首页、平铺 HTML 和部分站内自定义地址。修改时间只能提示风险。页面内容、未识别的自定义路由、搜索索引、订阅和附件仍需复核。文章标题、源码路径、正文摘要和 Git 检查报告只供本机核对，不作为附加数据放入交付清单或回执。

可将下列字段加入上面的离线作者配置。示例假定站点在 `C:/sites/example`，Git 仓库就在上一级 `C:/sites`。若站点自身就是仓库，两个路径填写相同的目录。配置文件、所有凭据和签名文件都应放在源码仓库外。

```json
{
  "sourceGuard": { "root": "C:/sites", "branch": "main" },
  "protectArticles": true
}
```

离线模式只比较本机的 `refs/remotes/origin/main` 记录，不能证明远端已经同步。检查不会提交、推送、拉取或执行站点命令。若要在联网交付时强制核对上游，使用下面的 `sourceGuard`。仓库名和数字 ID 指向**源码仓库**。凭据文件使用与交付凭据相同的 JSON 格式，单独授予源码仓库 Contents 只读权限，不能复用交付凭据文件。工作台直接向 GitHub 核对指定仓库与分支，不采用本地仓库设置的远端地址。

```json
{
  "sourceGuard": {
    "root": "C:/sites",
    "branch": "main",
    "repository": "example-owner/blog-source",
    "repositoryId": 123456789,
    "credentials": "C:/private/blog-source/reader.json"
  }
}
```

启用 `sourceGuard` 后，分支错误、工作区有改动、文章未跟踪、无法核实上游或提交不一致都会阻止交付。包含自定义清理过滤器或跳过工作区检查的文章也会阻止审核。确认时和上传完成后，会再次核对文章内容、源码版本和静态产物。变化会使确认失效，已暂存的数据不会触发版本切换。

建议在作者和接收端配置中都启用 `protectArticles`。作者端会阻止带有缺失或待复查文章的发布。两端各自检查当前版本中的受保护 HTML 页面是否仍在下一版。接收端也能挡住没有开启保护的旧客户端。默认关闭以兼容已有配置。

- `true` 覆盖 `blog/`、`posts/`、`post/` 和对应的 `en/` 路径。自定义站点可改为明确的前缀数组，例如 `["blog/", "guides/"]`。使用相对于交付目录的路径，以斜杠结尾。
- 保护范围包含前缀下的 HTML 子页，前缀自身的 `index.html` 除外。使用不同路径时应调整前缀。误删和主动移除会触发相同的保护，计划改名或下线时需先核对保留策略。
- 只有独立核对并确认的上一份已验证版本可以整版回退。回退不依赖当前工作区或新构建。

## 为什么选择私有 GitHub 仓库

原有“本机模拟”由编辑器创建一次性的回环 HTTPS 地址。另一台机器无法访问这个地址，编辑器关闭也会终止源服务。把中转放在双方能访问的第三方服务，可以保留服务器主动拉取模式，避免公开编辑器端口或分发生产 SSH 凭据。

首选独立私有 GitHub 仓库。适合已有 GitHub 账号、以文字和中等规模静态资源为主的个人博客。只上传已审核的静态文件和控制数据，保留提交与部署记录，能用不同权限的身份交付和回执。文章源码同步仍由自己的 Git 工作流负责。单次部署没有 GitHub Release、ZIP 或版本号变更。

Git 历史会保留旧内容。删文、回退、移除分支都不能视为彻底清除。不要发送私密内容。频繁变化的大图和视频容易增加历史体积，建议交给独立静态资源服务，或使用下文可选的 S3 存储。GitHub 也有[请求频率限制](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)。应用把小文件合并到最多 12 MiB 的数据块并串行写入，避免一次构建触发数千次写请求。每次提交只上传有变化的内容、索引和控制数据。服务器本地版本完好时复用已有文件。

## 首次配置

由仓库所有者与服务器管理员分别准备。这里不要求作者登录服务器。

### 私有仓库

- 创建**专用、非 fork、可写的私有仓库**，用 README 初始化默认分支。保持仓库私有，不要启用 Pages。检查其中的 Actions、机器人和 Webhook，确保分支推送与 deployment 事件不会触发其他上线任务。不要把源码仓库、博客应用的公开仓库或已有自动发布仓库当作中转。
- 通过仓库设置或 `gh api repos/OWNER/REPO --jq '{id,full_name,visibility}'` 核对身份。建议两端都填入不可变的数字 `repositoryId`。名称或可见性发生变化时先暂停交付。仓库改名导致的跳转不会被跟随。
- 每个站点、每个环境使用不同的 `channel` 和签名密钥。通道为 1 到 63 个小写字母、数字或连字符，不能以连字符开头。应用管理 `studio-blog-<channel>` 分支及同名 deployment 环境。不要把该分支设为默认分支，不要手工改写、强推或重置它。初次发布创建独立根提交，后续只允许快进。
- 双方只需出站 HTTPS 到 `api.github.com`。如配置了 `publicUrl`，另由接收端访问自己的站点 HTTPS 首页和指定路径。代理应允许请求携带认证头和足够大的请求体。要保持系统时钟同步。

每台电脑和服务器分别使用仅适用于中转仓库的细粒度令牌。按 [GitHub Git 数据权限](https://docs.github.com/en/rest/git/blobs) 和 [部署记录权限](https://docs.github.com/en/rest/deployments/deployments) 设置。接收端必须能创建[部署状态](https://docs.github.com/en/rest/deployments/statuses)。

| 角色 | Contents | Deployments | Metadata |
| --- | --- | --- | --- |
| 作者 A、B 各自使用独立身份 | 读写 | 只读 | 只读 |
| 接收端 | 只读 | 读写 | 只读 |

每一端将自己的令牌放在独立的 UTF-8 JSON 文件中，只有一个名为 `token` 的字符串字段。不要把值放在启动参数、项目、站点、截图或工单中。服务器的存储权限和作者的存储权限分开配置，应用也拒绝反向写入。GitHub 接收端无法修改发布分支。发布端不能替服务器签发回执。

### 签名身份

A、B 和接收端各自在本机的**新建私有目录**生成一对 Ed25519 密钥。以下示例只在全新的目录执行一次，每端替换相应的文件名。不要覆盖旧密钥。仅交换 `.pub` 文件，通过可信渠道核对公钥。

```sh
openssl genpkey -algorithm ED25519 -out author-a.pem
openssl pkey -in author-a.pem -pubout -out author-a.pub
```

配置文件、密钥、凭据及 CA 文件使用仓库和站点之外的普通单链接文件。内层文件路径必须为绝对路径。Windows 仅允许相应用户访问私有目录。Unix 在生成前使用 `umask 077`，凭据与私钥仅授予进程用户读写权限。接收端的公钥不能混入作者列表。增加工作站时，先将新公钥同步给所有参与端。保留验证当前发布指令和本地回执所需的公钥。轮换接收签名身份前，建议在新通道和空运行目录试切并保留旧环境。

### 作者配置

```json
{
  "role": "publisher",
  "provider": "github",
  "repository": "example-owner/blog-delivery",
  "repositoryId": 12345678,
  "channel": "blog-staging",
  "sourceDir": "C:/sites/example",
  "exclude": ["apps/", "blog/paths/", "blog/tag/", "sitemap", "robots.txt"],
  "credentials": "C:/private/blog-staging/github.json",
  "signingKey": "C:/private/blog-staging/author-a.pem",
  "publishers": ["C:/private/blog-staging/author-a.pub", "C:/private/blog-staging/author-b.pub"],
  "receiver": "C:/private/blog-staging/receiver.pub"
}
```

先运行 `node standalone/deploy/agent.mjs --check publisher C:\private\blog-staging\publisher.json`，再用上面的 PowerShell 命令启动，或者使用 `bun run dev --site C:\sites\example --delivery C:\private\blog-staging\publisher.json`。只给启动时指定且目录身份匹配的站点交付能力。其他站点仍然离线。B 更换自己的目录、凭据和私钥，通道、仓库、排除项与公钥保持一致。配置变化后重启。

### 在独立私有测试仓库验收

使用仅用于验收的身份，先检查仓库的自动任务、外部集成和可见性。以下命令都在应用仓库运行，不读取文章目录。仓库名、数字 ID、凭据文件和通道名需自行替换。选一个从未使用、以 `accept-` 开头的短通道名。

```powershell
$target = @('--repository', 'example-owner/blog-delivery', '--repository-id', '12345678', '--channel', 'accept-check-001')
$roles = @('--publisher', 'C:\private\test-publisher.json', '--receiver', 'C:\private\test-receiver.json')
node standalone/github-check.mjs @target @roles
```

默认只读。分别用两个角色检查仓库身份和私有状态、默认分支、部署记录和通道空闲状态。读检查不能证明有权写入，也不能证明接收程序在线。遇到权限错误先核对目标和授权，不要开放仓库可见性。

确认允许在指定测试仓库保留三个提交和对应部署记录后才能追加确认串。

```powershell
node standalone/github-check.mjs @target @roles --confirm 'example-owner/blog-delivery@12345678/accept-check-001'
```

演练会用两套临时作者签名和一套临时接收端签名，检查第一位作者关闭后由第二位作者查询、拒绝过期确认、第二版只传增量、回退不重传站点文件。每次都在本机回读合成首页、文章和图片。默认分支不参与交付。中断或完成后请换新通道，避免覆盖既有验收记录。

单账号演练可以用 `--gh-user example-owner` 代替整个 `@roles` 参数，只接受与仓库所有者一致的 GitHub CLI 登录。两个角色将共享本机已有的 GitHub 身份。此方式只验证真实中转与本机接收，不能证明权限已隔离、真实双机或公网接收已通过。日常使用请按上表分别授权，勿复制作者的登录到博客服务器。

### 接收端配置

```json
{
  "role": "receiver",
  "provider": "github",
  "repository": "example-owner/blog-delivery",
  "repositoryId": 12345678,
  "channel": "blog-staging",
  "root": "/var/lib/studio-blog-staging",
  "port": 8217,
  "publicUrl": "https://staging.example.org/",
  "probePaths": ["blog/sample/", "assets/logo.svg"],
  "exclude": ["apps/", "blog/paths/", "blog/tag/", "sitemap", "robots.txt"],
  "credentials": "/etc/studio-blog/github.json",
  "signingKey": "/etc/studio-blog/receiver.pem",
  "publishers": ["/etc/studio-blog/author-a.pub", "/etc/studio-blog/author-b.pub"],
  "receiver": "/etc/studio-blog/receiver.pub"
}
```

`root` 为已存在、仅由接收端写入的专用空目录，不能指向现有站点、仓库、父级数据目录或其他应用。每个目录只运行一个实例。预留当前版本、上一版本及一次完整暂存的空间。不要让 Web 服务器直接公开此目录。配置文件、凭据和服务程序分开存放。备份时保护整个运行目录，包括 `state.json` 和版本清单。

在开发仓库运行 `bun run build:receiver`。通过管理员已有的软件交付渠道将 `.cache/blog-receiver/` 中的运行文件、`examples/`、两份许可证和 `SHA256SUMS` 一同交给服务器，保持目录结构。另经可信渠道对照构建输出摘要。在已安装 Node.js 22 或更高版本的服务器运行下列命令。

```sh
cd /opt/studio-blog-receiver
sha256sum -c SHA256SUMS
node standalone/deploy/agent.mjs --check receiver /etc/studio-blog/receiver.json
```

`--check` 只读配置和中转状态。如果通道中有指令，会核对签名、已有回执和指令引用的清单。它不会上传、拉取全部站点、绑定端口或执行切换，也不能证明写权限或真实域名可用。新通道预期显示 `empty`。

核对结果并确认启用后，执行 `node standalone/deploy/agent.mjs /etc/studio-blog/receiver.json`。保持接收进程常驻。可由已有的服务管理器使用专用非特权用户运行，限制写入范围到 `root`，异常退出时重启。停止进程会停止这个只读站点入口，维护前先准备反向代理回退。程序不运行构建脚本或上传的服务器端代码。

### 并行运行与切流

先用与正式站点分开的通道、签名身份、空目录与合成内容试运行。接收程序包内提供 [Nginx 测试前缀](../standalone/deploy/examples/staging.nginx.conf) 和 [systemd 服务](../standalone/deploy/examples/studio-blog-receiver.service) 示例，构建不会安装或启用它们。示例使用非特权用户、专用状态目录和回环端口 8217。由管理员核对服务账号、路径、Node 版本、网络出口与代理配置。按实际路径替换，并在启用前验证 Nginx 配置。仅在指定的 HTTPS 虚拟主机内引入测试前缀，保留原来的根路由和所有特殊位置。撤回时先恢复原代理，再停止演练服务，保留状态以便复核。

前缀模式的 `publicUrl` 形如 `https://staging.example.org/studio-blog-check/`。只用于合成站点，使用相对链接。它会禁止脚本与索引，不能验证依赖站点根路径的正式主题。测试地址仍可能被访问，禁止放置私密内容。完整验收还要经过独立域名或经批准的正式路由。

默认回读首页。`probePaths` 可再设 1 至 12 个必须命中的相对路径，文章目录须以斜杠结束，文件以实际文件名结束。示例中的文章和图片必须替换成站点中稳定存在的页面和资源，或者去掉该字段。只检查清单中的文件。回读不会跟随跳转，每项都要满足版本头与文件摘要一致。缺项在切换前拒绝，回读不符恢复原状态。签名回执包含成功检查数或失败位置，首页固定为第 1 项。回退目标也须满足当前回读策略。

`node standalone/deploy/agent.mjs --once /etc/studio-blog/receiver.json` 仅供受控验收。它会真正处理一条待执行指令、写状态和回执，然后退出并关闭站点入口。新指令被拒绝时退出码为 2，配置或通信失败为 1，空通道和无新指令均不代表已上线。不要让它与常驻实例同时使用同一目录或端口。常规站点应使用常驻模式。

首次先在独立测试域名验证。首次成功激活前只读入口返回 503。保留原站点和反向代理配置，明确哪些路径仍由原服务负责，再在测试虚拟主机中配置代理。示例只适用于由接收端完整管理的根路径，其他专用 `location` 应独立保留。

```nginx
location / {
    proxy_pass http://127.0.0.1:8217;
    proxy_set_header Host 127.0.0.1:8217;
    proxy_cache off;
}
```

代理必须保留 `X-Blog-Version`，首页回读应返回未经改写的 HTML 和对应版本头。该入口只接受精确的回环 Host，仅支持 GET 和 HEAD，没有管理或写入路由。不要代理工作台端口。按 [Nginx proxy 模块说明](https://nginx.org/en/docs/http/ngx_http_proxy_module.html) 在测试域名校验代理规则、缓存和响应头。外部主题的前端脚本会在访客浏览器中运行，需要审核来源。

**排除项不会自动从旧站回源。** 例如站点的独立应用、小说、保留页面和 SEO 文件，应单独保留 URL 路由，确认能从原服务访问。对私密目录禁止兜底回旧站。每次修改保护规则先核对线上独有页面和资源，不能从增量构建推断可删除的完整范围。

`publicUrl` 可选，必须是以斜杠结尾、无需跳转的 HTTPS 首页。配置它时接收端先验证本机入口，再回读该地址。私有 CA 可通过接收端 `probeCA` 指定，不关闭 TLS 校验。省略时只证明服务器本机的首页可访问。若公网地址仍指向旧站、被缓存、被改写或认证拦截，接收端会拒绝本次切换并恢复原版。切换与公网回读之间可能有短暂的候选可见窗口。每次请求使用一个版本，不保证跨请求的浏览器会话始终命中同一版。

## 作者操作与故障恢复

1. 先同步文章源码、处理冲突、完成完整构建。作者电脑之间如果源码不同，先核对会移除哪些文件。程序不能用版本号推断文章的新旧。工作台不替你提交源码。
2. 在“服务器拉取”检查目标仓库、通道、本机目录、文件数量、版本、差异和移除清单。只检查可识别的草稿、已下线、定时和私密路由及资源。外部模板可能把内容内嵌到其他格式或输出中，还需人工核实正文、搜索、RSS、索引和附件。预览专用构建不能交付。
3. 勾选确认后提交。每次确认只能使用一次，15 分钟内有效。切换站点会撤销未提交的审核。扫描和传输可取消，提交指令期间要先核对结果。若另一台电脑同时推进分支，后提交的一方必须刷新并重审。进度按已处理的文件计算，预计上传量不含索引及协议开销。
4. **等待服务器回执**表示指令已交付。服务器按配置轮询，只有信任的作者签名、通道、顺序、前置版本、有效期、清单和内容全部匹配才切换。网络中断时保留原版并重试。服务器收到已过期的指令时签发拒绝回执。指令有效期 24 小时，单次处理限时 30 分钟。等待中不能用后一次发布覆盖旧指令。
5. **服务器已核验**表示已取回并验证接收端签名，说明中区分服务器本机和 HTTPS 回读。它是一次历史回执，不等于持续可用性监测。服务器已切换但回执上传失败时会在重启或下次轮询补发，避免重复切换。状态丢失或不确定时先“刷新回执”。客户端记录该站点已见的最高序号，遇到倒退要查明原因，避免重置数据目录。
6. **回退到上一版**也要重新核对，提交新的签名指令，服务器只接受上一份已验证版本。回退不依赖作者电脑上还有旧源码。接收端平时保留最近两个已验证版本。应急时可由运维将流量切回原服务，不要手工删除服务端状态或强推中转分支。

### 提交指令时连接中断

如果中转可能已经写入指令，但工作台没有收到完整响应，工作台会另用最多 30 秒读取通道，并校验签名和本次指令的完整标识。即使上传刚好超时，也会保留这段核对时间。不会自动重发发布或回退指令。核对一致后仍需等待服务器回执。

看到“本次提交待核对”时，先点“刷新回执”。如遇限流，等恢复后再刷新。另一台电脑即使提交了完全相同的文件，也有可能使用不同的指令。若“本次指令”和“通道指令”不同，请与另一位作者核对通道和当前版本。把指针停在编号上可查看完整标识。只有确认仍需要发布时才重新审核，旧确认无法复用。

如果在提交期间退出，用相同工作区、站点、通道和作者身份重新打开发布中心。工作台会先读本机保存的待核对编号，再查询通道。结果一致后仍须等待服务器签收。切换配置或换电脑无法带走这条记录。记录只包含指令摘要，不能用于再次发布。

## 范围与协议

- 最多 25,000 个静态文件，原始总量 4 GiB，单文件 100 MiB，清单 12 MiB，遍历有独立上限。这些是程序上限。实际容量还受仓库政策、网络、限流、构建工具和超时影响。原有本机模拟发布和导出限制不变。
- 拒绝目录越界、隐藏文件、符号链接、路径大小写或 Unicode 冲突。外部产物中多硬链接文件必须在站点的公共源目录里具有同路径、同文件标识的副本。默认排除私密与小说目录、草稿专属资源、未引用的工作台导入物及不支持的类型。`exclude` 用相对路径前缀，以 `/` 结尾表示整个目录，否则匹配字符串前缀。整目录被跳过时按一项计数。两端都检查路径策略。
- 上传使用 [Git blobs](https://docs.github.com/en/rest/git/blobs)、[树](https://docs.github.com/en/rest/git/trees)和[提交](https://docs.github.com/en/rest/git/commits)。树中只有控制文件、版本索引和分块。路径与分块的对应由接收端检查，文件按签名绑定的清单做 SHA-256 复核。不受信的中转不能替代作者批准，也不能替服务器签署成功。仓库和网络仍可能造成拒绝服务。
- 只有最后一次[新建或快进引用](https://docs.github.com/en/rest/git/refs)会将候选交给接收端。目录里最多引用候选、当前和上一版本。被中断的对象、未合入的提交、历史和分块仍可能在 GitHub 保存。程序不自动删远端数据。需要归档或换仓时用新通道并单独验收。
- 接收端只在处理完成后，以对应提交为 `ref` 写入 `studio-blog-receipt` 部署记录和状态，禁用合并默认分支。回执包含指令标识、序号、当前与上一版、结果、时间、回读方式及错误码。受信依据是签名负载，GitHub 的绿勾不能单独证明网站上线。若部署事件可能触发外部系统，应先移除此联动，或改用独立仓库。
- 日志不记录凭据、正文或私有 HTTP 响应。GitHub 拒绝访问时检查专用仓库、密钥身份、Contents 与 Deployments 权限。遇到限流请等待恢复后再刷新。首次交付出错时确认已初始化默认分支。若已核验的文件在运行目录中被修改，恢复可信的完整备份再重启。

## 可选的私有 S3 兼容存储

两端把 `provider` 显式设为 `s3`，去掉 `repository` 和 `repositoryId`，增加 `region` 与指向已创建私有桶或固定前缀的 `endpoint`，例如 `https://bucket.example.org/studio/`。凭据文件字段为 `accessKeyId`、`secretAccessKey` 和可选的 `sessionToken`。自建 CA 可在此模式指定 `ca` 文件。不要使用签名 URL 或可跳转地址。

- 使用 HTTPS 和 SigV4，要求支持 [S3 条件写入](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)、强一致的读取和带引号的 ETag。确认后先用固定无站点内容的 `conditions-v1` 对象测试服务是否拒绝重复创建和错误 ETag。通道首写使用 `If-None-Match`，更新使用 `If-Match`。
- 双方可读各自通道。作者只能写 `conditions-v1`、`blobs/*`、`manifests/*` 与 `channel.json`，接收端只能写 `receipts/*`。都不授予删除权限。需要能区分对象不存在与无权访问。在 AWS S3 中，[缺少 ListBucket 时不存在的对象也可能返回 403](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html)。建议专桶隔离。中转不应自动过期仍在使用的清单、内容、指令和回执。
- `bun run test:storage C:\tools\rustfs.exe` 使用自行核对来源的 [RustFS 1.1.0](https://github.com/rustfs/rustfs/releases/tag/1.1.0) 独立进程，在临时目录验证 SigV4、条件写入、脱离源码运行包、HTTPS 代理回读和回退。此测试只使用一次性身份和回环地址，不读取真实云配置。

## 验收分层

在装有 Nginx、OpenSSL、Bun 和 Node.js 的 Linux 测试环境可运行 `bun run test:receiver-linux`。该流程把接收程序复制到临时目录，启动只监听回环地址的 Nginx，检查首页与前缀隔离、文章和图片回读、两次发布、进程重启、回退及签名回执。采用合成内容、本机 HTTPS 存储和临时证书，不操作系统 Nginx 和线上站点。

`bun run test:standalone` 覆盖本机 GitHub 接口模拟、真实 Git 对象与分支、角色隔离、Astro 和 Hugo 完整构建、断网、并发、篡改、重启与回退。`bun run test:delivery-scale` 可另用 5,201 个合成文件演练首版和增量，需临时容纳约三份 325 MiB 站点与测试开销。结束时清理本次临时目录。

上线前另用获准的私有测试仓库、独立测试域名和两台电脑完成实测。确认 A 交付后关机，B 能读取同一回执并提交增量。核对并发冲突、失败恢复、保留路径、接收端无 Contents 写权限、作者无 Deployments 写权限、HTTPS 实际首页及上一版回退。所有演练先使用合成内容，单独批准生产切流。
