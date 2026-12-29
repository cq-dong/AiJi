# AiJi 账号与持久化隔离审查（只读）

审查代理：account_audit。北京时间 2026-11-14 10:38 左右开始；本报告首次记录 10:51。共享源码未修改；复现实验全部位于 `/private/tmp/aiji-account-audit/`。当前结果是本地代码 + jsdom/fake-indexeddb/mock 网络复现，不是线上服务验收。父代理正在修改相关模块，以下行号基于 10:44–10:50 的读取快照。

## 已复现的最高优先问题

### P1：会话与当前 owner 脱节会发送/写入错误账号

- `src/adapters/authedHttp.ts:33–58`：A 请求等待 401 时切到 B，随后 `httpAuth.refresh()` 读取当前 B refresh token，用 B JWT 重放 A 请求体。A refresh 已经开始后切 B，A 成功会覆盖 B session，A 失败会清除 B session。
- 同型路径：`httpAuth.ts:50–87` 的 `authedSelfFetch`（change-password/delete-account）、`builtinLlm.ts:47–73`、`builtinStt.ts:38–47`、`geocoding.ts:128–139`。STT/geocoding/builtinLlm 还把任意 refresh 网络错误清会话并误报过期。
- `builtinStt.transcribe` 更早即有风险：先读账号 A，再 await getMedia(A-ref)，此时切 B，随后读当前 session B，**首次请求就把 A 音频上传到 B**，不经过 401。
- `accountStore.hydrate:137–170` boot refresh 只判断当前 account 非 null，不验证仍是原账号；registerGuest 不清旧 session；login/register/bindNetwork 等 await adopt 后不验证操作代次。
- `accountStore.upgradePlan/redeemCode/changePassword/deleteAccount` await 之后写账号、clearSession、整库清理等都没有 scope。`quotaStore.refresh` 迟到 200 可覆盖 B 配额，迟到 401 可标记 B 过期。
- `localSession.set` 与 `localAccount.set` 吞持久化异常。A 已登录后 B 登录，只让 aiji:auth 的 setItem 抛 QuotaExceededError：login 仍成功，owner/account/UI session 都是 B，而 localSession.get() 是 A；后续 B 同步/AI 直接使用 A 凭据。
- 已有 `syncHttp` ownerRevision + refreshToken 防旧刷新保护不应原样重做，但需要统一新公共 helper 及初始身份一致性检查。

复现：`authed-race.test.ts` 3 条，`private-content.test.ts` 的 STT 1 条，`session-persistence.test.ts` 1 条，均断言当前错误行为成立。

### P1：草稿全局、同 slug 覆盖造成跨账号可见和删除

- `data/db.ts:108/175` 草稿无 owner；`dexieStorage:289–314` save/list/get/delete 都全局。A 草稿可由 B 看到并删除。
- `syncEngine.assemblePayload:95` 读全局草稿；applyChange:277 无 owner put；migrate:338 将全部草稿排进当前账号 outbox。旧草稿不能仅靠唯一 outbox owner 推断归属，因为该队列本身受此 bug 污染。
- `syncMediaUploads.hasLiveSource:55–57` 只验证 entry owner，不验证 draft owner，草稿附件继续进入错误账号补传队列。
- `categories/tags` 虽有 ownerId index，主键仍为全局 slug；B 保存相同 slug 覆盖 A，A 类别直接消失，pending outbox 可能被 assemblePayload 判不存在后丢弃。
- `accountStore.deleteAccount:265–268` localStorage.clear + db.delete 删除整台设备所有账号和 local 未同步数据。现 `ports/index.ts:302` 明确写“清本地全部数据”，需结合本轮账号隔离需求主动更新契约，不能只改实现。

复现：`storage-isolation.test.ts` 2 条（草稿可见/删除、同 slug 覆盖）。

### P1：已修外层 processEntry guard 仍挡不住内层副作用和缓存泄露

- `builtinLlm.classify:214/220` 与 `openAiCompatLlm.classify:197/204` 在 await 模型后直接 saveTag/saveCategory；此时外层 processEntry 尚未拿到返回，无法保护这些写入。storage 强制盖章“写入时当前 owner”会把 A 分类落入 B。
- `store.recomputeAggregate:735–812` 旧摘要结果/失败还原落到当前 B；`sendMessage:1124–1611` 只用 conversation id 防会话切换，仍在结束和 catch 保存 A conversation 到当前 B；异步 memory extraction 也可能写 B。
- `store.saveMemory:1683–1760` 排队任务在真正执行时取当前 memories；若队列等待中切账号，A 内容与 B 记忆判重、写 B。应在 enqueue 时捕获 scope。
- `store.hydrate:274–330` 对跨 owner/并发 hydrate 无代次；旧 A 读结果晚到可重填 UI。`onOwnerChange:1866` 只重置 capture，未立即清旧 entries/ai/categories/aggregates/memories/chat 等。
- `chatHelpers.backfillEmbeddings/embedEntryNow` 模型返回后取 getCurrentOwner；`data/embeddings.saveEmbedding` 还强制重盖 owner。`withSemanticArm` 使用旧 entries 配当前 owner rows，GC 可能误删 B 有效向量（当前只是缓存丢失，但会重复付费）。
- `summaryCache.ts` key 无 owner：B 同 period/level 直接看 A 摘要；周/月无需匹配条目数量。`chatHelpers.chatAnswerCache` key 仅 question/count/latest updatedAt，无 owner/ID；空库或同样样例可直接复用 A 回答。
- `proactive.ts` aiji.pd.cache 私人问候内容全局；weeklyReview rate/seen key 全局导致 B 行为受 A 影响。
- `reminderScheduler` 未在 owner change 时撤销系统预约，A 私密提醒可在 B 登录后显示。前台 timer 读当前列表可避免一部分，但 native 已排任务独立存在。

复现：`private-content.test.ts` 的 summary cache 1 条。其余为代码路径审查，尚未逐项跑浏览器/真实 native 验证。

## 全部直接 db 使用模块（非测试）

| 文件 | 表与需处理调用 |
| --- | --- |
| src/data/db.ts | v1–v10 schema/upgrade；新表命名、迁移、历史 v5 草稿转换 |
| src/adapters/dexieStorage.ts | 所有业务表；categories/tags get/delete/bulkPut/seed/adoptLocal；draft CRUD/owner；owner-scoped erase；EntryAi 父归属验证 |
| src/app/syncEngine.ts | assemblePayload categories/tags/drafts get；applyChange 表选择、tombstone delete、put；migrate draft 列表；cursor/partition migration marker |
| src/app/syncMediaUploads.ts | 草稿来源 owner 判断；syncMedia ref 主键跨 owner 冲突只致重复上传但需边界检查 |
| src/app/syncOutbox.ts | 已按 [ownerId+kind+id] 唯一；不需要换主键，迁移/清理须保留 seq 并发确认保护 |
| src/data/embeddings.ts | get/save/list/GC 的 owner 捕获与检查；数据可重建无需复制到其他 owner |
| src/app/accountStore.ts | deleteAccount 中全库 delete 必须换成精准 owner 删除 |

普通 screen 通过 ports/store；zipImport 按 slug 调 storage，无直接 db，新增复合主键通常不改其业务逻辑，但异步 restore 要捕获 owner，防导入中途切账号。zipExport 不含 drafts，所以不能把现有 ZIP 导出称为完整草稿迁移备份。

## 最小安全迁移方案及已验证限制

1. categories/tags 不能在原表原地改 PK。当前 Dexie 源码和实测都抛 `UpgradeError: Not yet support for changing primary key`。建议 v11 additive 新 `categoriesScoped/tagsScoped`，PK `[ownerId+slug]`，保留 ownerId、usageCount 等 index；一次 upgrade transaction 拷贝明确 owner 的旧行，保留旧表只读作为恢复来源，不新写旧表。
2. 新草稿可用 `draftsScoped`，PK `[ownerId+id]`，ownerId/updatedAt indexes。旧带明确 owner 的行才能归到该 owner；现有无 owner 草稿留旧表/legacy-unassigned 保留，**不得自动 adopt 到当前账号，也不得自动 sync**。为恢复入口设计显式“恢复本机旧版草稿”动作与中文/英文说明，导入时复制并生成新 id，旧副本保留，避免静默把 A 草稿给 B。单一 outbox owner 不足以证明归属。
3. `adoptLocal(accountId)` 仅收养 migration 后明确 local 的新数据。category/tag 从 local 移入目标时若目标已有同 slug，要合并 aliases、保留目标用户策展字段与时间，不覆盖；不能简单 modify compound PK 引发 ConstraintError。完成归属变更与 outbox 入队应尽量同事务（当前 adopt 后入队在另事务，进程中断可漏上云）。
4. 当前本地 A 同 slug 已被旧 B 覆盖的行无法靠本地复制复原。若云端有 A，需 per-owner 一次性恢复拉取：先 flush 本地 pending，再 since=0 拉服务器当前快照（server sync_rows 每种 id 仅现值），仍遵守 pending 冲突防护；完成后写独立 `partitionV11Recovered:owner` 标记。不要清所有 outbox、不要让旧 migrated 标记阻止草稿 owner 化后的同步。
5. 历史 v4→v5 升级当前直接 `.drafts.clear()`。直接 v4 跳到 v11 也先经过此 destructive callback，新增 v11 backup 无法救回。需修历史 v5 callback 将数字 id=1 转成稳定 `legacy-v4-1` 字符串并保留 parts/timestamps，再由新版本进入 legacy quarantine；不要清表。
6. 回滚：迁移 transaction 抛错时数据库版本及旧行保持原状（实测）。成功后 IndexedDB 不能被旧二进制低版本直接打开；“保留旧表”是恢复来源，不是可直接降级保障。应提供 forward-compatible recovery/备份导出工具和恢复说明，明确不能删 db 再登录作为默认修复。

`migration.test.ts` 已通过 3 条：原地主键变化被拒且旧数据保留；additive 新表复合键 A/B 并存且重开保留；迁移中异常回滚旧版与旧行。`legacy-draft.test.ts` 1 条复现当前 AiJiDB 打开真实 v4 库后草稿清空。

## 契约同步

- CLAUDE.md 共享 API/协作约定补当前身份域、账号切换取消与数据持久化安全边界；AGENTS.md 同步数据库/测试/迁移流程引用，不复制整段事实源。
- `domain/types.ts` Draft 加 owner；Category/Tag 的逻辑 slug 仍不变，复合键只在 adapter/DB 层。
- `ports/index.ts:39–65` 更新 draft owner/adopt 合同；`302` 将注销本地全清改为指定身份精确清除。
- `currentOwner.ts` 的“多用户不在本期”及 storage “强制盖章当前 owner”注释需与本轮合同一致；长异步操作不得靠保存时 current owner 隐式归属。
- `dexieStorage.partition.test.ts` 中把相同 slug 覆盖视为已知限制的测试改成两账号并存验收。
- summaryCache 测试旧 key 要统一通过 key helper 验证 owner partition，旧无 owner cache 留存但不读取。

## 本地实验运行记录

- 10:44:09：authed-race + storage-isolation，5/5；此前两轮 Vite temp realpath/setup 导入问题已修为 root=/private/tmp/aiji-account-audit、setupFiles=./setup.ts（复制项目 vitest.setup.ts）。
- 10:46:53：migration，3/3。
- 10:47:33：private-content，2/2。
- 10:49:06：session-persistence，1/1。
- 10:49:48：legacy-draft，1/1。

这些测试断言“当前漏洞存在”而非修复后验收；修复后应将断言反转/重写为不泄露/不丢失预期。未跑重复全套凑时间，未接触生产。
