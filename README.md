<div align="center">

<img src="public/icon-512.png" alt="AiJi logo" width="96" />

# AiJi · AI 记

**把脑子里的事先记下来，再让它们彼此连起来。**

生活片段、语音、图片、视频和待办，先原样收进自己的记忆库；AI 在之后帮你整理、找回和提醒。

[![Version](https://img.shields.io/github/v/release/cq-dong/AiJi?include_prereleases&display_name=tag&label=version&color=2f6f62)](https://github.com/cq-dong/AiJi/releases)
[![APK Build](https://img.shields.io/github/actions/workflow/status/cq-dong/AiJi/build-apk.yml?label=APK%20build)](https://github.com/cq-dong/AiJi/actions/workflows/build-apk.yml)
[![Platform](https://img.shields.io/badge/platform-Android%20%2B%20PWA-3b6f83)](#安装)

[**下载 Android APK**](https://github.com/cq-dong/AiJi/releases) ·
[**了解它如何工作**](#从一条记忆到真正找回来) ·
[产品设计文档](docs/superpowers/specs/2026-07-15-aiji-design.md) ·
[路线图](docs/roadmap.md)

</div>

---

## 不是又一个要你整理的笔记本

大多数记录工具在保存之前就让你想好标题、目录和标签。AiJi 把顺序倒过来：**先记，后整理；先保存，再让 AI 工作。**

它面向的不是写得工整的日记，而是那些不想忘、当下又没空整理的东西：一句灵感、一段语音、一张现场照片、一件之后要办的事。它们可以先以原来的样子留下来，等你需要时再按时间、主题或问题找回。

## 从一条记忆到真正找回来

```text
随手记下
文字 · 语音 · 图片 · 视频
        ↓
先保存在本地
原始内容不依赖 AI 才能留下
        ↓
AI 在后台整理
转写 · 视觉理解 · 摘要 · 标签 · 涌现类别 · 待办线索
        ↓
在需要时重新遇见
时间线 · 类别 · 摘要 · 搜索 · 记忆问答 · 提醒
```

**记忆先于模型。** 保存会先写入本地数据库，再排队处理 AI 任务。断网或模型调用失败时，原始记录仍然在；处理任务可恢复，也可以手动重跑。AI 是整理和找回记忆的帮手，不是保存内容的前置条件。

## AiJi 的不同之处

- **不先替生活分门别类。** 类别从记录内容中逐渐涌现，你可以再合并、改名或新增。无需为了“放对地方”打断记录。
- **一条记忆可以包含不同媒介。** 文本、语音、图片与视频可以一起进入记录；语音转写和图片理解作为后续处理，不要求先把经历改写成纯文本。
- **问的是自己的记忆。** 对话可以围绕已保存的内容进行语义召回，并支持回忆、搜索、天气和待办确认等意图；答案不是脱离个人记录的泛聊。具体结果取决于已有记录和已配置的服务。
- **从“别忘了”走到提醒。** AI 可以识别待办线索，由你确认后安排提醒；提醒不是把一句模糊想法悄悄变成未经确认的任务。
- **原文和 AI 结果分开。** 自动摘要、分类或模型服务出错，不应抹掉最初记下的内容。

## 能力一览

| 你要做的事 | AiJi 提供的能力 |
|---|---|
| 快速留下片段 | 文本、语音、图片、视频采集；语音转写与图片视觉理解 |
| 不想手动归档 | 后台生成摘要、标签、实体线索和涌现类别；支持重新处理与类别策展 |
| 分享一句话 | 从时间线或详情选取原文、转写，制作[四种句子卡片](docs/design/2026-12-29-quote-cards.md)，可隐藏日期和署名，保存高清 PNG 或调起系统分享 |
| 回看一段时间 | 时间线、类别视图、日/周/月摘要、全文搜索 |
| 想起以前记过什么 | [多轮问答与原文定位](docs/design/2026-12-29-ask.md)、语义召回、滚动摘要、回答制卡与可编辑提醒 |
| 不想漏掉后续行动 | 待办线索确认、定时提醒与错过补推 |
| 换设备或整理数据 | 账号与云同步、离线补传、类别数据导入导出、回收站与草稿 |

## 数据与 AI：边界说清楚

AiJi 采用本地优先设计：记录先保存到设备的 IndexedDB；登录并启用同步后，可通过服务端同步到云端。**本地优先不等于数据永远只在设备上**：使用云同步或 AI 能力时，相应数据会发送到所配置的服务。语音识别、图片理解和语言模型的实际服务路径，取决于你选择的内置云服务或自带密钥（BYOK）。

- 可使用自带模型 / 语音 / 视觉服务密钥，或在账户和服务可用时使用内置云端点。
- AI 处理针对相应任务发送所需内容；不要把“本地优先”理解成“任何内容都不会离开设备”。
- 注册登录、云同步、服务可用性和套餐配额由后端提供；仅本地记录不等于无需外部服务的完整离线 AI。
- 设备提醒、系统权限及后台运行表现会受平台和操作系统限制。

## 开始使用

### Android

前往 [Releases](https://github.com/cq-dong/AiJi/releases) 下载最新 `aiji.apk` 并安装。`-rc` 标记的是预发布测试版本。安装后，可在应用设置中查看更新。

### PWA / 本地开发

```sh
npm install
npm run dev
```

开发服务器默认地址为 `http://localhost:5173`。构建 PWA：

```sh
npm run build
```

如需运行账号、云同步或内置 AI 服务，再启动独立后端：

```sh
cd server && npm install && npm run dev
```

在「设置 → 模型与服务」中，对话、分类、图片识别和视频抽帧共用一个「图文模型」，默认使用 DeepSeek V4.1 Flash（API 名称 `deepseek-flash`）。使用个人密钥时，只需配置一组地址、模型和密钥。自定义服务需支持图片输入才能识别图片和视频帧。语音转写单独配置。

内置服务需同步更新后端，配置 `DEEPSEEK_KEY`，模型默认值为 `DEEPSEEK_MODEL=deepseek-flash`。老客户端的 `/api/vlm/chat` 仍可使用。应用升级后保留旧视觉配置，但不再读取它发起请求。问答会参考记录里已保存的图片和视频描述，追问时不会重复上传原图。

## 技术与项目

前端使用 React 19、TypeScript strict、Vite、Zustand、TanStack Query、Dexie / IndexedDB 与 Capacitor；后端使用 Hono、SQLite 和 Node.js。应用按 UI、应用编排、纯 TypeScript Domain、Port 接口和平台适配器分层，便于在 Android 与浏览器间共享核心行为。

- [产品设计与 PRD](docs/superpowers/specs/2026-07-15-aiji-design.md)
- [开发路线图](docs/roadmap.md)
- [更新日志](docs/CHANGELOG.md)
- [功能设计文档](docs/design/)
- [工程约定](CLAUDE.md) · [协作说明](AGENTS.md)

<div align="center">
  <sub>AiJi：不是替你把生活写漂亮，而是帮你把真实发生过的事留住、找回。</sub>
</div>
