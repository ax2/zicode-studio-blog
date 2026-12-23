# ZiCode Studio Blog

Studio 的独立博客应用。源自 [ZiCode Studio Desktop 1f007cd8](https://github.com/ax2/zicode-studio-desktop/tree/1f007cd8)，采用 MIT 许可。仓库内包含第一方 SDK 1.0.0 的固定快照，无需克隆 Studio。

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

## 测试和发布

```powershell
bun run verify
bun run test:native
bun run smoke:native
```

第一条命令检查类型、运行前端测试、构建并打包。可用 `bun run test src/Blog.test.tsx` 单独运行博客界面测试，其中提交失败和重试使用模拟宿主。第二条运行 Rust 单元测试。第三条构建原生宿主并通过本地 HTTP 接口验证读写、过期写入和越界拒绝。

发布时更新 package.json 的版本并推送相同版本的 vX.Y.Z 标签。Windows CI 验证通过后发布 studio-blog.json，其中只收录应用源码、测试、样式、翻译和五个 Rust 业务模块。无需 npm 发布权限，调试宿主不会进入桌面安装包。

应用只依赖 @zicode/studio-sdk 的公开入口。sdk/index.ts 与 Studio 的 packages/studio-sdk/index.ts 同步。sdk/dev.ts 用于独立环境，桌面环境由 Studio 提供本地化、Markdown 和 Articles API。

桌面仓库验证版本、SDK 和摘要后，为每个子应用单独提交锁文件升级 PR。桌面构建只恢复已合入锁文件的版本。本仓库的开发分支和本地调试不会改变桌面发版内容。标签发布要求工作树干净，包小于 8 MiB 且最多 500 个文件。详见[交付流程](https://github.com/ax2/zicode-studio-desktop/blob/main/docs/studio-apps.md)。
