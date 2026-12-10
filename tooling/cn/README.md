<h1 align="center">
Plate
</h1>

<p>
<div align="center">
  <a href="https://www.npmjs.com/package/platejs"><img src="https://img.shields.io/npm/dm/platejs.svg" alt="总下载量"></a>
  <a target="_blank" href="https://github.com/udecode/plate/releases/latest"><img src="https://img.shields.io/github/v/release/udecode/plate" /></a>
  <a target="_blank" href="https://discord.gg/mAZRuBzGM3"><img src="https://img.shields.io/badge/chat-on%20discord-7289da.svg?sanitize=true" /></a>
  <a target="_blank" href="https://github.com/udecode/plate/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
</div>

## 启动器与模板

使用 shadcn CLI 创建新项目，或在 [platejs.org/create](https://platejs.org/create) 自定义配置：

```bash
npx shadcn@latest create @plate/editor-markdown --preset b0 --base ui-sdk
```

| 选项 | Plate | 插件 | AI | 后端 |
| --- | --- | --- | --- | --- |
| [Plate Space、Paper 与 Agent (Pro)](https://platejs.org/cn/pricing) | ✅ | ✅ | ✅ | ✅ |
| [AI 编辑器启动器 (`@plate/editor-ai`)](https://platejs.org/create?editor=editor-ai) | ✅ | ✅ | ✅ |  |
| [MIT 编辑器启动器 (`/create`)](https://platejs.org/create) | ✅ | ✅ |  |  |

## 文档

您可以通过查看我们的[文档](https://platejs.org/cn/docs)了解更多关于 Plate 的信息。

## 版本

新的开发都发布在 `platejs@beta`，文档见 [beta.platejs.org](https://beta.platejs.org/docs)。

`platejs@latest` 是 v53，由 `main` 分支构建。`main` 只接收安全修复、依赖更新和贡献者的拉取请求。如果问题或报告涉及的 v53 API 已被 `platejs@beta` 取代，团队会将其标记为过时并关闭。

## 贡献

发现错误或想要新功能？请提交一个附带复现的 issue，或向 `next` 分支提交 **Draft PR** 作为测试收集入口，详见[贡献指南](./CONTRIBUTING.md)（英文版见 [../../CONTRIBUTING.md](../../CONTRIBUTING.md)）。

### 贡献者

我们希望您能加入我们！无论是给我们一个 🌟 星标，提交一个附带复现的 🐛 issue，还是**分享您的插件**，您的帮助总是值得称赞的。

[![Star历史图表](https://api.star-history.com/svg?repos=udecode/plate&type=Date)](https://star-history.com/#udecode/plate&Date)

需要更多帮助？加入我们的[Discord](https://discord.gg/mAZRuBzGM3)。我们随时为您提供指导（可以在中文频道使用中文提问）。

## 许可证

本仓库中的开源 Plate 包、复制式 UI 组件与公开技能均采用 [MIT 许可证](../../LICENSE)。

商业模板、`@plate-pro/*` 模块、`@plate-business/*` 安全模块与 `plate verify` CI 由 **UDECODE SRL** 依据[商业许可](https://platejs.org/docs/license)与[服务条款](https://platejs.org/terms)授权（以英文正本为准）。另见[隐私政策](https://platejs.org/privacy)与[安全说明](https://platejs.org/security)。
