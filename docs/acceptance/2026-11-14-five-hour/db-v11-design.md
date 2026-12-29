# Dexie v11 账号分区与旧草稿恢复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. 本计划由独立审查代理只读编写；主代理已获用户授权可直接执行，不等待常规确认。所有改动保留本地，本计划不要求 commit/push。

**Goal:** 分类/标签同 slug 在不同账号并存，新草稿按 owner 隔离；升级不删除任何旧分类、标签、草稿，未知归属数据默认不上云，可显式恢复；local 数据归属变更与同步排队原子提交。

**Architecture:** 只增加 `categoriesScoped`、`tagsScoped`、`draftsScoped` 三个实体表，保留原 `categories/tags/drafts` 作为 v10 及以前的只读恢复来源。逻辑 slug/id 和云协议不变，复合主键仅在本地 adapter 层。v11 升级负责纯 IndexedDB 搬运与队列隔离，显式恢复、同步回放、UI 状态更新在运行期执行。

**Tech Stack:** 当前工作区 React 19、TypeScript、Dexie 4.4.4、Zustand、Vitest 4/fake-indexeddb；不新增依赖。

**Spec:** 用户本轮“保留用户修改、账号隔离、数据迁移可恢复、真实验证”要求；`/Users/dcq/Desktop/AionUiSpace/AiJi/CLAUDE.md`、`AGENTS.md`；独立审查 `/private/tmp/aiji-account-audit/report.md`、`media-report.md`。源代码阅读快照截至北京时间 2026-11-14 18:36；父代理仍在并行修改身份和 UI，实施前以当前 diff 为准。

## Global Constraints

- “保留工作区中的用户修改。”不得用整文件替换覆盖已在进行的身份、媒体、draft UI 修改。
- “改动保留在本地工作区。”不部署、不发布、不删真实数据库，不访问生产。
- “新增 UI 文案必须同时加 zh + en 两个文件。”新恢复入口采用已有 tokens、Sheet 与 44px 触控规范。
- 不改变网络 SyncChange 的 kind/id 语义，不把 `[ownerId,slug]` 数组发给后端作 id。
- v11 升级事务只做 Dexie I/O 和纯计算；不得 await fetch、OPFS、localStorage、React/store 初始化。
- 本计划区分原始数据副本、可工作数据、可重建缓存；不能用导出当前 entries 的 ZIP 冒充完整旧草稿备份。

## Review Focus

1. v4 数字主键草稿缺 createdAt，直接跨版本升级必须完整留存（Task 1）。
2. 旧全局草稿已有 outbox/tombstone/mediaUpload job，隔离 UI 后仍不得被后台发到某账号（Task 2）。
3. local 与 network 同 slug、同 draft id，adopt 不能覆盖或因复合键冲突丢失一边（Task 4）。
4. 升级、恢复或 adopt 任意一笔写入失败，旧数据与待推队列必须同进同退（Tasks 1/2/4/5）。
5. 升级完成后重开、另一账号登录、旧 bundle 仍开着的 tab、备份导入中途切账号，不能重新灌旧表或串数据（Tasks 3/6/7/8）。

---

## 已核验现状与方案决定

- `db.ts` 当前最高版本 10。categories/tags 是 `slug` 主键，drafts 是 `id`，只有前两表有 ownerId index。
- Dexie 4 当前不能原地改主键：直接把旧表声明为 `[ownerId+slug]` 会抛 UpgradeError。本地 `/tmp/migration.test.ts` 已验证，应加新物理表。
- 历史 `version(5).upgrade` 是 `drafts.clear()`。git 中 39ac238 的真实 v4 Draft 是 `{id:1, parts, title?, location?, updatedAt}`，**没有 createdAt**。
- 当前 saveDraft/listDrafts/getDraft/deleteDraft、sync assemble/apply/migrate 全局访问旧 drafts；仅改列表过滤不够。
- 当前 adoptLocal 把 ownership 移动后，另起事务逐个 enqueue。进程在两段之间中断，会有“本地已移、尚未入队”的窗口。
- 当前 ZIP v2 只含 entries/AI/categories/tags/media，不含 drafts。正常 ZIP 格式在本最小迁移中保持兼容；单独列出遗漏，不声称迁移可靠该 ZIP 回退。

### 选定表与类型

| 物理表 | v11 用途 | 主键/索引 | 普通读写 |
| --- | --- | --- | --- |
| categories | 原始恢复副本 | 保持 `slug, usageCount, ownerId` | 禁止业务写入，仅迁移、诊断导出/恢复读取 |
| tags | 原始恢复副本 | 保持 `slug, usageCount, ownerId` | 同上 |
| drafts | 未归属旧草稿原件 | 保持 `id, updatedAt`；保留数字 id | 仅旧稿恢复读取，禁止普通 CRUD/sync |
| categoriesScoped | 当前分类 | `[ownerId+slug], ownerId, usageCount` | 全部分类业务 |
| tagsScoped | 当前标签 | `[ownerId+slug], ownerId, usageCount` | 全部标签业务 |
| draftsScoped | 当前草稿 | `[ownerId+id], ownerId, updatedAt` | 全部草稿业务 |

保留原表名字与声明，新增明确名字；不要用 `db.categories` 别名偷偷指向新表，否则升级脚本、诊断工具、测试读的到底是哪张表容易混淆。

`Draft` 增加 `ownerId?: string`，与 Entry/Category/Tag 的构造期便利保持一致。DB active 表类型用 `Owned<T> = T & {ownerId:string}`，因此 active 行不能没有 owner。`categoriesScoped/tagsScoped` key 类型 `[string,string]`；`draftsScoped` 同样 `[string,string]`。旧 drafts 类型为 `Table<unknown, string | number>`，由恢复 parser 窄化；不要把数值 id 原件伪装成新 Draft。

### 旧草稿归属决定

**所有 v10 及以前旧 drafts 行默认留在旧表，不自动复制到 draftsScoped。** 当前账号、唯一 outbox owner、最近 session 都不能证明原归属；旧版本 migrate 曾把全体草稿排到任意登录账号。即使旧 row 意外带 ownerId，也可能来自旧云 payload 的附带字段，旧客户端并未建立可信归属约束。

正常列表、首页计数、自动 loadDraft、正常账号导出、sync 都不读旧表。UI 只显示“有 N 份本机旧版草稿尚未归属”；正文、标题不自动展示。用户显式“恢复到当前账号”才复制为新 UUID 草稿并排队；原件仍保留。该选择避免静默泄露，也避免以隔离为名丢稿。未知历史归属无法被代码凭空还原，文档需如实说明。

---

## Task 1: 添加 v11 schema，修复跨历史版本的数据保留

**Files:**
- Modify: `src/data/db.ts`、`src/domain/types.ts`、`src/domain/sync.ts`
- Create: `src/data/partitionMigration.ts`（纯 upgrade helper，依赖 `import type {Transaction}`，不 import db 单例）
- Test: `src/data/__tests__/db.upgrade.test.ts`、新增 `src/data/__tests__/db.v11.test.ts`

**Interfaces:**
- `upgradePartitionsV11(tx: Transaction): Promise<void>`：只在 version(11).upgrade 注册；使用 `tx.table(...)`，不触全局 db/store/owner。
- 可选让 `AiJiDB` constructor 接 `name = 'aiji'` 方便隔离测试；应用默认库名不变。

- [ ] 写 v4→v11、v6→v11、v10→v11、fresh v11 四组 fixture；从旧 Dexie 实例真实建旧 schema/写行/close 后用新 AiJiDB 打开，不能只往最新库放旧对象假装升级。
- [ ] 断言 v4 `{id:1,updatedAt,parts}` 原件深度相等、draftsScoped 为空；v6 categories/tags 经既有 v7 owner backfill 后复制到 `['local',slug]`；v10 明确 owner 行复制到对应复合键，旧表不动。
- [ ] 删除 v5 的 destructive `.upgrade(...clear())` 回调；不需要在 v5 生成 UUID、补 createdAt 或改主键。原 numeric id 留在 legacy drafts，只有显式恢复时正规化。
- [ ] v11 重声明现有所有表（不删除/改旧表 keyPath），加入三个 scoped 表。分类/标签只复制 `typeof ownerId==='string' && ownerId!==''`、合法 slug 的行；异常行留旧表并记录 skipped count，不能 `ownerId ?? 'local'` 猜归属。
- [ ] 将迁移摘要记到 syncState `partitionV11:migration`：`{completedAt, copiedCategories, copiedTags, legacyDraftCount, skippedCategories, skippedTags}`。fresh DB 不跑 upgrade callback，可视无标记且无旧行为空库，不能把缺标记当迁移失败反复重灌。
- [ ] 注入 scoped bulkPut/creating hook 写失败：open reject；重新用 v10 实例打开，版本/原行/原 outbox 不变。重开 v11 不重复复制；之后业务删 scoped 行也不能在下次 boot 从 legacy 恢复。
- [ ] Run: `npx vitest run src/data/__tests__/db.upgrade.test.ts src/data/__tests__/db.v11.test.ts`，全部 PASS 才进入调用点切换。

**证据:** `/private/tmp/aiji-account-audit/v11-strategy.test.ts` 18:35:40 通过 2 条策略实验，证明移除 clear 后 numeric v4 原件可穿过 v5/v11，且复合键直接 owner modify 遇同 slug 会失败。

## Task 2: 隔离旧草稿的后台队列，保留恢复证据

**Files:**
- Modify: `src/data/partitionMigration.ts`
- Test: `src/data/__tests__/db.v11.test.ts`

**Interfaces / keys:**
- 归档原 outbox：`partitionV11:outbox:<seq>` → `{reason, row: OutboxRow}`。
- 归档原上传任务：`partitionV11:mediaUpload:<encodeURIComponent(originalKey)>` → `{reason, key, value}`。
- 这些归档 key 不匹配 `mediaUpload:<owner>:` 或 `mediaRetry:<owner>:` 的运行期扫描前缀，不会自动重发。

- [ ] fixture 包含旧 draft upsert、draft tombstone、category/tag 正常 pending、已丢分类对应的非 tombstone pending、混合 entry/draft 上传 job。
- [ ] 在同一个 v11 upgrade transaction 里，将**全部旧 kind=draft outbox 行（含 tombstone）**原样归档到 syncState，再从 active syncOutbox 移除。旧 drafts 原件不删。不能只修 assemblePayload 的非 tombstone 分支：当前 tombstone 在函数开头直接返回，仍会发出去。
- [ ] category/tag 非 tombstone pending 若在 scoped 表没有 `[row.ownerId,row.id]` 对应实体，归档为 `missing-owner-row` 再移出 active queue，保留本地碰撞线索；匹配实体的 pending 和合法 category/tag tombstone 保留原 seq/timestamp，不生成“新的编辑”。
- [ ] 旧 mediaUpload jobs 先归档完整原值，再去掉 kind=draft source；entry source 必须真实存在且 owner 匹配，才留 active job；无 source 删 active key。其他账号/有效 entry source 的任务不丢。
- [ ] 故障注入任一步失败，原 outbox/jobs 和 archive 同时回滚。fixture 升级后启动 flush，不得产生旧 draft push、旧 draft media upload、旧 draft tombstone。
- [ ] Run 同 Task 1 命令；另加一个 syncEngine 集成测试从已升级 fixture 启动 tick，检查 mock transport 请求内容。

## Task 3: 切换分类/标签/草稿业务 CRUD 与 scoped sync key

**Files:**
- Modify: `src/adapters/dexieStorage.ts`、`src/app/syncEngine.ts`、`src/app/syncMediaUploads.ts`、`src/ports/index.ts`
- Test: `src/adapters/__tests__/dexieStorage.partition.test.ts`、`src/app/__tests__/syncEngine.test.ts`

**Interfaces:**
- 普通 list/save/get/delete 方法保持现有 logical id/slug 参数，内部统一复合键。
- `listDrafts()` 仅当前 owner；`getDraft(id)` / `deleteDraft(id)` 仅 `[capturedOwner,id]`；`saveDraft` 落明确 owner。

- [ ] 将旧“不同 owner 相同 slug 覆盖可接受”的测试改为 A/B **同 slug** 分类和标签并存；A 的 rename/delete 不改变 B。
- [ ] 新增 A/B 同 draft id 并存、跨 owner get 返回 undefined、跨 owner delete 无影响、列表排序、重开后保持隔离。
- [ ] 改 dexieStorage 的 list/save/delete、DEV ensureSeeded、importSampleData 中 categories/tags 访问为 scoped 表；事务表参数也同步替换。业务路径绝不双写旧表。
- [ ] 各方法在入口捕获 owner/revision，跨 await 后确认再写；不能从旧 owner 对象强制重盖到新 owner 来“修复”参数。涉及数据作用域的增强与主代理 currentOwner 改动合并，不覆盖其 diff。
- [ ] sync assemble 分类/标签/草稿使用 `[row.ownerId,row.id]`；payload.id/slug 仍原字符串。draft payload 的 ownerId 由客户端当前 scope 覆盖，不相信远端 ownerId 字段。
- [ ] sync apply 的分类/标签/draft upsert 用 scoped 表；tombstone 必须 `delete([scope.owner,id])`。不能继续对动态 union table 一律 `delete(id)`；分别计算物理 key 或按 kind 明确分支，避免 TypeScript 类型断言掩盖键错误。
- [ ] migrate 读取 scoped categories/tags/drafts 的 ownerId index；不再 `drafts.toArray()`。mediaUpload hasLiveSource 对 draft 用 `[owner,id]` 并校验 owner。
- [ ] 验证 pulled draft A 不进入 B，spoofed payload.ownerId=B 仍只落 A；A 的 remote tombstone 不删除 B 同 id。分类/标签同样覆盖。
- [ ] Run: `npx vitest run src/adapters/__tests__/dexieStorage.partition.test.ts src/app/__tests__/syncEngine.test.ts`。

**不在此处假装修好的相邻问题:** Entry/Aggregate/Reminder 仍单 id 主键；`importSampleData()` 固定 seed id 在 B 再导入会覆盖 A 的样例行。需要主代理另修按 owner 稳定映射样例 ids（关联 EntryAi/Reminder/Aggregate 一起映射），或禁止对另一 owner 已占 id 的 upsert。复合分类键本身不解决这件事。

## Task 4: adoptLocal 变为原子、幂等、可保留冲突信息的迁移

**Files:**
- Modify: `src/adapters/dexieStorage.ts`、`src/ports/index.ts`（注释与可选结果）、`src/app/accountStore.ts`（保留现有新身份 guard）
- Test: `src/adapters/__tests__/dexieStorage.partition.test.ts`

**事务范围:** entries、entryAi（仅在未来 id remap 必需，目前可省）、categoriesScoped、tagsScoped、draftsScoped、aggregates、reminders、conversations、memories、embeddings、syncOutbox、syncState。旧 categories/tags/drafts 不参与收养。

**接口决定:** 保持 `adoptLocal(accountId): Promise<void>`，避免本轮大改所有 ports caller。draft id 冲突的 old→new mapping 持久记在 `syncState` receipt，供恢复/调试；UI 在 adopt 后完整 rehydrate 读新 id。若主代理需要转移未保存 capture 的 resumedDraftId，可将返回值扩成明确 `LocalAdoptionResult`，但不得只改实现不改 accountStore/port 测试。

- [ ] 测试 local/A 同 slug、同 draft id、另一 owner B；注入 outbox add 故障，断言所有 ownership、source rows、target rows、queue 均未部分改变；重复 adopt 无重复草稿/alias/队列膨胀。
- [ ] 入口校验 accountId 非空且不等于 local。只读取本事务开始时 local 行；显式 accountId 决定目标，不能在中途重读 currentOwner。
- [ ] 类别无目标：put `{...local, ownerId:accountId}` 后删 `['local',slug]`。有目标：保留目标 label/accent/createdAt/usageCount，aliases 合并目标 aliases + local aliases + local label，去重且排除目标 label。将原 local 行原样存 `partitionV11:adopt:<owner>:category:<encodedSlug>` 冲突备份，然后删 local scoped 行。目标其他字段不被缺省字段擦除。
- [ ] 标签无目标同上；有目标保留目标整条（Tag 没 aliases），把原 local 标签写入对应 conflict backup。不要新增没有 UI 消费的 aliases 字段冒充保留可见标签。
- [ ] 新 local draft：目标无同 id 则保留 logical id；若目标同 id，给 local copy 新 `draft-${crypto.randomUUID()}`，两条都留，receipt 记录 id remap。不得用 compound primary key `.modify({ownerId})` 碰撞覆盖。
- [ ] 其他现有 local 数据仍按既有语义转 owner；embeddings 随所属 local entry 移动，避免剩下永远不可见的 local vectors。数据 id 当前不变。
- [ ] **同一事务内**对本次实际移动/合并的 entry/category/tag/reminder/draft enqueue；不要遍历目标账号全部历史行重排一次，避免给旧云快照人为刷新 updatedAt。队列使用现有 enqueue 的 Dexie.currentTransaction 分支，保留 seq replacement 防迟到 ack 机制。
- [ ] 清理这些已转移实体的 local outbox 行；local tombstone/已无实体的历史行只归档/清理，不转成目标账号删除。embeddings/aggregates/conversations/memories 按现有云协议不新增 sync kind。
- [ ] DB ownership 与 outbox 都成功后，现有 accountStore post-adopt reload 才执行。不要又在 identity publish 时提前 hydrate；主代理刚修过该竞态，必须保留。
- [ ] store 的 `unsavedCaptures['local']` 是 DB 之外的独立风险：已归属目标的 persisted draft 不应在 logout 后从旧内存 shadow 自动变回可被下一账号认领的 local 草稿。新增跨 login→logout→B 的回归，按 resumedDraftId/receipt 清理或转移已收养 shadow；纯未保存 capture 必须先保存/交接，不能盲清文本。此项与父代理的 owner lifecycle 工作合并完成。
- [ ] Run partition tests；失败注入用 fake-indexeddb 中 syncOutbox creating hook 抛异常，不触真实数据库。

## Task 5: 未归属旧草稿的显式恢复入口

**Files:**
- Create: `src/domain/legacyDraft.ts`（原 key 编码、校验/正规化纯函数）
- Modify: `src/adapters/dexieStorage.ts`、`src/ports/index.ts`、`src/app/store.ts`、`src/ui/screens/drafts/index.tsx`、`src/app/i18n/{zh,en}/drafts.ts`
- Test: 新增 `src/adapters/__tests__/legacyDraftRecovery.test.ts`、现有 `src/ui/screens/drafts/drafts.interaction.test.tsx`

**Interfaces:**
```ts
interface LegacyDraftInfo {
  key: string               // 'n:1' 与 's:1' 区分；receipt suffix 再 encodeURIComponent
  updatedAt?: string
  partCount: number
  recoverable: boolean
  recoveredDraftId?: string // 只查询当前 owner receipt
}
listLegacyDrafts(): Promise<LegacyDraftInfo[]>
recoverLegacyDraft(key: string): Promise<Draft>
```

`listLegacyDrafts` 不返回正文、标题、位置；新 active draft 常规列表不混入该结构。receipt key 为 `partitionV11:draftRecovery:<encodedOwner>:<encodedKey>`，value `{draftId,recoveredAt,originalCreatedAt?,originalUpdatedAt?}`。

- [ ] 纯函数测试 numeric/string key 不混淆；v4 没 createdAt 但 parts/updatedAt 完整可恢复；无效原记录保留且 recovery 拒绝，不静默丢字段/丢 parts。
- [ ] 正规化：新 id 固定前缀 draft-UUID；owner 为调用起点当前 owner；parts/title/location 按现有域结构校验后保留。createdAt 取合法原 createdAt，否则合法原 updatedAt，否则恢复时刻；updatedAt=恢复时刻。原时间串和完整原件仍在旧表。
- [ ] 在同一 transaction 内验证 owner/revision、读取原件、检查当前 owner receipt、put scoped copy、enqueue draft、put receipt。receipt 已指向现存 draft 则直接返回，双击/重试不产生副本。若 receipt 指向已转成 entry/已删除的 draft，返回明确“此前已恢复”错误，不自动重建；原件仍可由专用恢复工具复制。
- [ ] 旧媒体 ref 不在迁移事务内复制/删除。旧原件必须参与媒体 GC 的保护扫描，避免恢复之前媒体被别的 entry 硬删。未来 OPFS owner namespace 迁移应在恢复准备阶段复制到新 owner 路径/新 ref，失败保留原件；详见 media-report，不能在 IDB 事务里 await OPFS。
- [ ] Drafts 屏在空态/列表上方显示独立卡：`发现 {count} 份本机旧版草稿` / `Found {count} older drafts on this device`；说明“旧版没有记录所属账号，恢复前不会加入当前账号或上传”及对应英文。只有用户点“恢复到当前账号”才调用恢复；显示当前昵称/guest 本机目标，成功后进入新草稿或更新列表。
- [ ] 正文只在已完成明确恢复后显示。按钮 pending 防重复，失败卡保留、可重试；owner 切换使旧请求结果不更新新界面；沿用现有 DraftsContent keyed owner revision 及体验代理刚修的 focus/error 行为。
- [ ] 测试：legacy 默认不在 capture 自动 load、不出云请求；恢复为 A 后 B 不可见；原件逐字不变；恢复写失败没有半条 active/outbox/receipt；重复点击只一份。
- [ ] Run: `npx vitest run src/adapters/__tests__/legacyDraftRecovery.test.ts src/ui/screens/drafts/drafts.interaction.test.tsx src/app/__tests__/captureSave.test.ts`。

## Task 6: 云端回放补齐旧主键碰撞后的各 owner 分类与草稿

**Files:**
- Modify: `src/data/partitionMigration.ts`、`src/app/syncEngine.ts`
- Test: `src/data/__tests__/db.v11.test.ts`、`src/app/__tests__/syncEngine.test.ts`

**决定:** 不改 `migrated:<owner>` 的原含义，不通过重新 enqueue 全量实体强刷 cloud。对升级库已经有 `lastPullSeq:<owner>` 的账号，一次性备份并设 cursor=0；这是客户端重新拉取现有账号云快照，不是远端修改。

- [ ] v11 upgrade 内备份 `partitionV11:previousCursor:<encodedOwner>`，将对应 `lastPullSeq:<owner>` 设 0，写 `partitionV11:replay:<encodedOwner>={started:true}`。只做一次；重开不重复归零。fresh DB 无历史 cursor 不需要该步骤。
- [ ] 现有 tick 顺序 `migrate→flush→pull` 保留：先提交已有 dirty/pending，再从 0 回放。pending gate 仍阻止 remote 覆盖本地待推编辑，pull 失败只推进已成功 apply 的 seq。
- [ ] 全部 pages 成功后清 replay flag；失败/断网从当前已提交 cursor 继续，不能每次看 flag 就重置0造成重复全量请求。
- [ ] 服务器 `sync_rows` 每 user/kind/id 仅保留现值，回放不会回演全部历史版本。分类/标签 A 曾被 B 本地覆盖但云端仍有的，可分别回到 A/B scoped 表。云上没有的旧本地被覆盖值无法复原，应在迁移报告注明。
- [ ] 旧云 draft 经认证账号 scope 重新落 scoped 表；payload ownerId 忽略。本地 legacy 副本继续保留，不因 id 相同就删除或自动标“已恢复”。此前旧版本已把内容上传错误账号的历史泄露无法自动判定/撤回，绝不据猜测删除云数据。
- [ ] 测试：现有 migrated=1、cursor=42，升级后不新 enqueue 干净分类，但 pull 从0；一页失败后重试从已成功seq；本地 pending 分类优先；A/B 同slug replay都存在；draft只在当前owner。

## Task 7: store 与 ZIP 路径的兼容性验收

**Files:**
- Modify: `src/app/store.ts`、`src/adapters/zipImport.ts`、`src/adapters/zipExport.ts` 的 owner guard/注释（按主代理当前 diff 增量合并）
- Test: `src/app/__tests__/captureSave.test.ts`、`src/adapters/__tests__/zipImport.test.ts`、`src/adapters/__tests__/zipExport.test.ts`

- [ ] hydrate 每次捕获 owner/revision，结果只提交当前 scope；owner 变化同步清 drafts 等私人快照。`loadDraft()` 仅 scoped 最新稿，legacy 只展示恢复数量，不自动装 capture。
- [ ] 保留已有 capture save 双提交防护、media先持久化、entry成功后才删除 resumed draft。改表后测试仍需证明：entry写失败保留draft；draft删除失败不丢entry；另一owner同id草稿不被清。
- [ ] ZIP 导入仍通过 StoragePort 分类/标签方法，因此自然落当前账号复合键；同owner冲突保留现有，别的owner同slug不构成当前owner冲突。全部传入 ownerId 明确丢弃后按捕获scope写。
- [ ] restoreBackup 开始捕获 scope，媒体 await 和每次 save 前后检查，切账号后停止；已经写入部分仅属于原owner，返回明确中止，不继续给新owner。导出同样捕获scope，读取所有媒体及 saveBlob 前校验，不能混合两个账号的快照与文件。
- [ ] 正常 ZIP v2 格式保持，继续验证 manifest.version=2 的兼容导入。迁移验收文档明确当前普通备份不含 drafts/legacy quarantine，恢复依靠保留原表+显式恢复接口；不要把恢复范围写成“全库可恢复”。
- [ ] 如果本轮决定补完整 draft ZIP，作为独立 v3 格式任务：drafts.json、draftCount、导入确认计数、媒体、旧 v2 兼容齐备，不能只加导出文件而不实现导入。本最小 schema 方案不依赖它。
- [ ] Run: `npx vitest run src/app/__tests__/captureSave.test.ts src/adapters/__tests__/zipImport.test.ts src/adapters/__tests__/zipExport.test.ts`。

## Task 8: 集成、恢复证明与交付文档

**Files:**
- Modify: `CLAUDE.md`、`AGENTS.md`、本轮 acceptance 目录下新增 `db-v11-migration.md`。

- [ ] `rg -n 'db\.(categories|tags|drafts)' src`：非测试只允许 migration/recovery/明确 legacy GC 保护读取。ensureSeeded、adopt、普通screen/store/sync绝不能留下旧表业务访问。
- [ ] 更新 Domain Draft、Sync DraftPayload、StoragePort adopt/draft、db v5/v7 旧注释与 currentOwner 的承诺边界。旧版本历史注释可说明“v7当时draft全局”，不能继续作为当前合同。
- [ ] 运行针对性套件后一次全量 `npm run test:run`、`npx tsc -p tsconfig.app.json`、`npm run lint`、`npm run build`；测试 TS 若项目已有基线通过，再跑 `npm run test:typecheck`，如有既存问题单列，不用类型断言把新复合键错误压掉。
- [ ] 浏览器新建隔离测试 profile/origin：先原生 IndexedDB 建 v4/v10 fixture，再加载实际 app 升级。检查 objectStoreNames 旧+新都在、数据行数/内容、A/B同slug/同draftid、legacy卡、恢复失败重试、reload。截图放 `.e2e_shots/` 本轮目录。
- [ ] 用两tab验证旧连接 versionchange/blocked：阻塞时显示可恢复升级状态，不调用 db.delete 清库；新版本成功后旧bundle若 VersionError，提示重新加载应用。旧tab不能继续写旧schema使新表漏数据。
- [ ] 故障恢复：upgrade写入失败→旧版数据库版本/原行可读；修复故障重新打开→正常迁移。成功升级后**不能**直接降到旧二进制，IndexedDB 不支持低版本打开；保留旧表是 forward recovery 来源，不是任意降级保证。
- [ ] 验收记录计数：各 legacy 表原始行数、scoped复制数、quarantine draft数、归档outbox/jobs数、各owner replay状态、恢复后实际data/outbox证据。不记录正文或凭据到日志。

## 现有测试更新范围总结

| 文件 | 必须改/加的断言 |
| --- | --- |
| data/__tests__/db.upgrade.test.ts | 现仍写“真实db声明到v7”的旧注释更新；既有legacy backfill断言保留，再验证scoped副本；新增v4缺createdAt原件保留 |
| data/__tests__/db.v11.test.ts（新） | 升级链、完整回滚、旧表不变、quarantine队列、cursor备份/reset、fresh/reopen |
| adapters/__tests__/dexieStorage.partition.test.ts | 删除已知同slug覆盖可接受前提，改同slug双owner；draft同id隔离；adopt冲突/幂等/故障原子性 |
| app/__tests__/syncEngine.test.ts | scoped keys/payload/tombstone、draft伪owner、旧队列不再发、cursor回放和pending保护 |
| adapters/__tests__/legacyDraftRecovery.test.ts（新） | numeric/string旧key、缺时间字段、重复恢复、写失败、原件不变、owner切换 |
| app/__tests__/captureSave.test.ts | scoped稿恢复/保存，旧稿不自动加载，entry后删draft不碰别的owner同id |
| ui/screens/drafts/drafts.interaction.test.tsx | 新恢复入口、未知内容默认隐藏、明确目标、重试/focus/owner切换；保留体验代理当前新增行为 |
| adapters/__tests__/zipImport/zipExport.test.ts | v2兼容、同slug跨owner、导入/导出中途切账号终止、不宣称包含草稿 |
| adapters/__tests__/dexieStorage.removeMedia.test.ts | legacy drafts 参与保护、恢复副本共享ref不被误删（与媒体修复整合） |
| app/__tests__/accountStore.test.ts | adopt仍在身份提交后、post-adopt重载前；不恢复早期publish提前hydrate竞态 |

## 交付前的已知边界

- 旧版本已经覆盖掉且没有云副本的分类/标签无法推导复原；旧表保留只能保住升级前仍存在的数据。
- 未归属旧草稿不可能同时做到自动归账号和严格避免猜错；本方案默认隔离，显式恢复才创建当前owner副本。
- 普通 ZIP v2 不是全部草稿/全部账户备份；不能作为删库重建的依据。
- OPFS 全局 ref namespace/媒体 GC 是并行修复项，v11 owner metadata 不自动证明 bytes 已隔离。
- 本文件是实施设计与策略实验，不宣称共享工作区已完成 v11 或通过生产验收。
