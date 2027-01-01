# AiJi · AGENTS.md — 跨 Agent CLI 协作指令

> 本文件是给 Codex 及任何遵循 AGENTS.md 规范的 agent CLI 的项目指令。
> **CLAUDE.md 是承重约定的事实源**；本文件不复制其内容，只引用 + 补充 +
> 建立两个文件之间的联动协议，使不同 agent CLI 的改动可同步、不漂移。

## 0. 联动协议（核心）

- **CLAUDE.md** = 产品身份铁律 / 架构 / 目录布局 / 设计 tokens / 共享 API /
  TS 严格性 / 布局契约 / 协作铁律 / Figma / 待验假设 —— **唯一事实源**。
- **AGENTS.md（本文件）** = agent 协作元层 + CLAUDE.md 未覆盖的补充
  （后端 / i18n / 测试 / git 工作流 / 质量门 / 同步清单）。
- **同步规则**：改了 CLAUDE.md 里的承重约定 → 检查本文件是否引用同一处并同步；
  改了本文件里的协作流程 → 检查 CLAUDE.md §8（协作铁律）是否需对齐。
  两个文件同一 commit 改时，commit message 注明联动原因。
- **任何 agent CLI 开工前必读**：先 `CLAUDE.md`，再本文件，再按需读 §1 列表。

## 1. 开工前必读

| 文件 | 内容 |
|------|------|
| `CLAUDE.md` | 工程自述：铁律 / 架构 / tokens / TS / 布局 / 协作（§2-9） |
| `README.md` | 产品功能全景 + 安装 + 八屏说明 |
| `docs/superpowers/specs/2026-07-15-aiji-design.md` | PRD（8 节，产品 spec） |

## 2. 技术栈速查（补充 CLAUDE.md §2）

**前端**（根目录）：React 19 + Vite 8 + TypeScript strict + Tailwind v3 +
react-router-dom 7 + Zustand + TanStack Query + Dexie(IndexedDB) + Capacitor。

**后端**（`server/`）：Hono + better-sqlite3 + jose(JWT) + bcryptjs +
ffmpeg-static，Node ≥22。独立 `package.json` / `node_modules` / `tsconfig.json`。

**测试**：Vitest。前端 jsdom + fake-indexeddb；后端 node 环境。

## 3. 双仓库结构

```
/                     前端 PWA（src/ 分层见 CLAUDE.md §3）
  src/ui/screens/     各屏实现（home/capture/detail/categories/summary/search/
                      chat/settings/onboarding/drafts/trash/private/library/review/reminders/login/feedback）
  src/app/            router/store/query/di/i18n/session/accountStore/quotaStore
  src/domain/         types/account/plan/quota/dateRange（零 I/O）
  src/ports/          5 端口接口
  src/adapters/       PWA + Capacitor 适配（dexieStorage/webCapture/builtinLlm/...）
  src/data/           db.ts(Dexie schema) + seed.ts(样例)
server/               后端 API（独立包）
  src/routes/         auth/stt/vlm/llm/geocode/quota/plan/health/sync
  src/lib/            jwt/password/refresh/rateLimit/quota/http
  src/middleware/     auth/cors
  src/db/index.ts     SQLite 连接
  db/schema.sql       建表 DDL
  data/aiji.db        SQLite 数据文件（gitignored）
docs/                 设计稿 / spec / 截图
```

## 4. 常用命令

```sh
# 前端（根目录）
npm run dev            # http://localhost:5173（视口 390×844）
npm run build          # tsc -b && vite build
npm run typecheck      # tsc -b（仅 lead 集成阶段用）
npm run test           # vitest（watch）
npm run test:run       # vitest run（CI / 一次性）
npm run lint           # oxlint

# 后端（server/）
cd server && npm run dev        # tsx watch src/index.ts
cd server && npm run build      # tsc → dist/
cd server && npm run typecheck  # tsc --noEmit
cd server && npm run test       # vitest run
```

**Android 本地编译（2026-10-05 A1 波实锤）**：本机 brew 只有 openjdk@17（capacitor-android
要 source 21，挂）与 openjdk 26（AGP JdkImageTransform 对 android-36 jlink 失败）。
可用姿势 = Temurin 21（此前经代理下载解到 /tmp，重启后需重下或正式装 openjdk@21）：
```sh
cd android && JAVA_HOME=/tmp/jdk21/jdk-21.0.12.1+1/Contents/Home \
  ANDROID_HOME=/opt/homebrew/share/android-commandlinetools \
  ./gradlew :app:compileDebugJavaWithJavac
```
另：`android/app/src/main/res/` 下若出现非法资源目录名（如残留空目录 `xml-huawei/`）
会挡死 `mergeDebugResources`，空目录直接 rmdir。

## 5. 后端约定（CLAUDE.md 未覆盖）

- `server/src/routes/*.ts`：Hono 路由，按资源拆分。新增 API 加新路由文件并在
  `server/src/index.ts` 挂载。
- `server/src/lib/*.ts`：业务工具（JWT 签发/校验、密码哈希、刷新令牌、限流、配额、
  HTTP 错误响应）。
- 普通内置 STT 单文件上限 25 MiB、解码时长上限 30 分钟；转码和上游调用应响应请求取消并有时限。配额退款走原扣费日的预扣凭证；LLM 流式响应开始后沿用按次计费。
- `server/src/middleware/auth.ts`：JWT 校验中间件，受保护路由 `use(auth)`。
- 会议录音使用鉴权的 `GET /api/stt/meeting` 检查配置和 `POST /api/stt/meeting` 整段识别，单文件 25 MiB、最多 60 分钟，按实扣语音额度。不要把已标为会议的录音发送给普通 STT，也不要自动重传待识别会议。后端运行时需要 `ali-oss`，生产开通和验证见[会议录音](docs/design/2026-12-31-meeting.md)及 CLAUDE.md §2。
- 图文请求共用 `POST /api/llm/chat`，旧客户端的 `POST /api/vlm/chat` 复用同一处理器。请求体总计不超过 20 MiB，除图片数据外不超过 1 MiB。图片仅接受 user 消息中的内联 data URL。
- 流式问答默认透传 SSE。客户端同时传 `stream: true` 与 `compactStream: true` 时，仅下发正文、结束原因和上游实际返回的 `[DONE]`。上游明确返回临时 5xx 且未指定 Retry-After 时最多重试一次，两次共用原额度预扣和超时。已开始的流不自动重放。
- 提醒支持独立创建。`entryId` 为第一条关联笔记，`sourceEntryIds` 可选，存其他来源。任一来源撤回须隐藏并停止调度。Web 仅由 reminderScheduler 计时，原生仍保留系统预约。前端构建 `VITE_AIJI_MEETINGS=off` 时隐藏会议入口，不影响旧录音读取。
- 录音书签 `AudioPart.bookmarks` 可选。正式记录和草稿在同步收发、导入、恢复时保留不超过 60 个有效、不重复的整秒，升序并小于音频时长。无效书签不能导致录音或笔记丢失。见 CLAUDE.md §2。
- 云同步由 `server/src/routes/sync.ts` 处理。新端使用 `POST /api/sync/push-guarded`，旧端的 `POST /api/sync/push` 也校验删除条件。先部署服务端，旧服务不理解条件操作，禁止把条件删除回退到旧地址。过期清理须比对服务端 seq、deletedAt、updatedAt 和 30 天期限。正式条目、回收站、草稿共用媒体不能提前释放。失去最后引用的媒体立即退出用户配额，保留 30 天供离线设备补报引用，清理失败可重试。另有 `GET /api/sync/pull`、`GET /api/sync/status` 和 `GET|PUT /api/sync/media/:ref`。
- 收藏和项目随 entry 同步。纯整理写入携带 `libraryOnly` 与基准版本，服务端只更新收藏、项目和修改时间。私密与删除冲突不能恢复到普通草稿。跨端联测在前后端依赖装好后，从根目录运行 `npx vitest run --config tests/integration/vitest.config.ts tests/integration`。
- `server/src/db/index.ts`：better-sqlite3 单例 + schema 初始化。
- `server/db/schema.sql`：DDL 事实源；改表结构先改这里。
- `server/.env`：环境变量（gitignored），`server/.env.example` 为模板。
- 后端 TS 配置独立（`server/tsconfig.json`，TS ~5.6），不受前端 strict 选项约束，
  但同样遵守 `import type` 等良好实践。
- **部署**（腾讯云 106.54.26.195，平铺 `/opt/aiji`，pm2 `aiji-api`）：**严禁远端
  `npm ci`**（会挂且先删 node_modules）→ 本机 `cd server && npm run build` →
  `sshpass rsync -az dist/ root@106.54.26.195:/opt/aiji/dist/` → `pm2 restart aiji-api`。
  动过服务器 node_modules 后必验 ffmpeg-static 二进制（权限 + `-version` 可打印），
  坑与重下命令见 CLAUDE.md §12。

## 6. i18n 体系（CLAUDE.md 未覆盖）

- `src/app/i18n/{zh,en}/`：按屏拆分翻译文件（home/capture/detail/categories/
  summary/search/chat/settings/onboarding/drafts/trash/private/library/review/reminders/login/feedback/common）。
- `src/app/i18n/useT.ts`：翻译 hook，`const t = useT()` → `t('key')`。
- `src/app/i18n/index.ts`：聚合导出 + 语言切换。
- **铁律**：新增 UI 文案必须同时加 zh + en 两个文件，缺一会导致运行时缺词。
- `src/app/i18n/errorText.ts`：错误消息双语化。

## 7. TypeScript 自检（重申 CLAUDE.md §6）

- **前端并行自检**：`npx tsc -p tsconfig.app.json`（不写共享 tsbuildinfo，无竞态）。
  **不要**用 `npm run typecheck` / `tsc -b` 做并行自检（写共享缓存会竞态）。
- **后端自检**：`cd server && npx tsc --noEmit`。
- `verbatimModuleSyntax: true` → 类型 import 必须 `import type`。
- `erasableSyntaxOnly: true` → 禁 enum / 构造函数参数属性 / namespace。
- `noUnusedLocals` / `noUnusedParameters: true` → 无未用变量。

## 8. Git 工作流与发版

- 用户要求大版本变更新开功能分支。涉及多个核心流程、同步或数据结构的改动，动手前先核对当前分支和已有工作区，单独切到 `feat/*`，保留可回退的基线。
- 主开发分支：`v2.5`（当前）。功能分支 `feat/*` 开发 → 发版分支 `vX.Y` 承载发布。
- **发版流程（APK）**：`npm pkg set version=X.Y.Z` → commit → `git tag vX.Y.Z` →
  push 分支 + tag → CI 出 `aiji.apk`。**tag 触发时 CI 断言 tag == package.json，
 必须先 bump 再打 tag**。`-rc` tag = debug 签名 + prerelease（测试包）；
 正式 tag = release 签名 + Latest release。详见 CLAUDE.md §12（事实源）。
- **push 坑（本机必用）**：github.com smart-HTTP 在本机挂，统一：
  ```sh
  git -c http.version=HTTP/1.1 -c http.proxy=http://127.0.0.1:7897 \
    push "https://cq-dong:$(gh auth token)@github.com/cq-dong/AiJi.git" <branch> <tag>
  ```
- leader 负责 commit/push；子智能体写完代码 + 自测只回报「完成」，不自行 commit/push。
- commit message 风格：`type(scope): 描述`（见 git log：feat/fix/chore/docs）。
- **不入库**：`release/`（本地 APK 产物）、`.codex/`、`server/.env`、前端 `.env.local`。

## 9. 质量门（改完必跑）

| 改动范围 | 自检命令 |
|----------|----------|
| 前端 TS | `npx tsc -p tsconfig.app.json` |
| 前端 lint | `npm run lint` |
| 前端测试 | `npm run test:run` |
| 后端 TS | `cd server && npx tsc --noEmit` |
| 后端测试 | `cd server && npm run test` |
| 截图验收 | 存 `.e2e_shots/`，**禁止**丢仓库根目录 `/*.png`（CLAUDE.md §8） |

## 10. Agent CLI 同步清单（改完自查）

- [ ] 新增/修改了**产品铁律或承重工程约定** → 写进 `CLAUDE.md`，检查本文件引用。
- [ ] 改本地账号分区时 → 按 CLAUDE.md §2 的 Dexie v11 约定校验历史库升级、回滚和旧草稿恢复。
- [ ] 新增/修改了**agent 协作流程 / 命令 / 后端 / i18n / git** → 写进本文件，检查
      `CLAUDE.md` §8 是否需对齐。
- [ ] 新增了**屏 / 路由** → 更新 CLAUDE.md §3 目录布局 + §7 布局契约 + 本文件 §3。
- [ ] 新增了**i18n 文案** → 确认 zh + en 双语都加（本文件 §6）。
- [ ] 新增了**后端 API** → 更新本文件 §5 路由列表。
- [ ] 两个文件都改 → 同一 commit，message 注明联动。

## 11. 环境变量（补充 CLAUDE.md）

前端 `.env.local`（gitignored）：`VITE_LLM_KEY` / `VITE_STT_KEY`（BYOK 必填）+
`VITE_FEEDBACK_GITHUB_TOKEN` / `VITE_FEEDBACK_GITHUB_REPO`（反馈功能）。
模板见 `.env.example`。

后端 `server/.env`（gitignored）：模板见 `server/.env.example`。
