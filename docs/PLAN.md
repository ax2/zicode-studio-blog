# 博客开发计划

[实时 Issue](https://github.com/ax2/zicode-studio-blog/issues) · [开放 PR](https://github.com/ax2/zicode-studio-blog/pulls) · [仓库里程碑](https://github.com/ax2/zicode-studio-blog/milestones) · [Project #4](https://github.com/users/ax2/projects/4) · [跨机交接](HANDOFF.md)

独立写作台与内置博客共用文章处理逻辑。这个仓库维护文章、分类、标签、专题、导航、静态页面、站点校验、预览与确认交付。桌面适配、工作区权限与平台能力由宿主维护。

## 开发顺序

1. **可靠交付**　以 [#90](https://github.com/ax2/zicode-studio-blog/issues/90) 的响应中断回归为基线。提交结果不明时用本次指令的标识只读核对，区分已经生效、仍在处理与无法确认。保留作者的编辑，避免重复发布。
2. **完整写作流程**　[#3](https://github.com/ax2/zicode-studio-blog/issues/3) 覆盖从创建站点、编辑文章到审核 Git 差异、提交及推送后的回读。区分保存、同步、预览和生产发布这四个动作。
3. **跨机续写**　[#2](https://github.com/ax2/zicode-studio-blog/issues/2) 需要独立 Windows 设备和专用测试仓库。验证两端接续编辑、同时修改、断网重试、冲突保护与发布结果。两份本机检出只能覆盖部分路径。
4. **站点维护**　维护首页编排、推荐与置顶、专题、分类、标签、导航、静态页、阅读数和站点地图。用测试站点检查新增、删除、改址、草稿切换和搜索摘要，防止生成结果与公开地址不一致。

## 工作清单

以下为 2026-12-28 的交接快照。接手时先查看[按最近更新排序的开放事项](https://github.com/ax2/zicode-studio-blog/issues?q=is%3Aissue+is%3Aopen+sort%3Aupdated-desc)。保留每项的验收要求、原始评论和 GitHub 依赖。

| Issue | 工作内容 | 交接时状态 |
| --- | --- | --- |
| [#2](https://github.com/ax2/zicode-studio-blog/issues/2) | 一级内置博客：从文章写作、跨机接续到确认发布 | 受阻 |
| [#3](https://github.com/ax2/zicode-studio-blog/issues/3) | 优化博客新建到 GitHub 提交和发布的工作流 | 受阻 |
| [#90](https://github.com/ax2/zicode-studio-blog/issues/90) | 独立版交付响应中断后只读核对本次指令，避免误报失败或重复提交 | 本机合成中转与接收端已验证 |

## 与桌面的边界

按本仓的编号里程碑和实际验收排期。旧里程碑即使与桌面同名也仅用于追溯本仓计划。独立应用和 SDK 自行发布，桌面只集成 GitHub 最新稳定源包。草稿、工作分支和未发布的主线提交留在各自仓库。

- [桌面 #779 · 真实双机续写与失败恢复](https://github.com/ax2/zicode-studio-desktop/issues/779)
- [桌面 #1465 · 站点地图变更回读](https://github.com/ax2/zicode-studio-desktop/issues/1465)
- [桌面 #1466 · 全站同步与差异通知](https://github.com/ax2/zicode-studio-desktop/issues/1466)
