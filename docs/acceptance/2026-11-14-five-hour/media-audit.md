# 媒体缓存、OPFS、删除归属审查（只读，2026-11-14 11:03 北京时间）

本次依父代理新任务审查，采用 systematic-debugging skill；共享源码未修改。已与 reliability_audit 对齐，不重复其 deleteEntry 本地共享 ref / 丢弃草稿云配额泄漏复现。experience_audit 正修改 PartView 的失败重试/旧 URL 清理，因此组件源代码是进行中状态，本报告不把旧 UI 行为当其最终结果。

## 新复现

### 1. mediaCache 永久 miss、缓存版本与账号隔离（4 条）

11:00:14，`media-cache-observed.test.ts` 4/4：

- 第一次 getMedia 返回 undefined 后，再保存/下载同 ref，重新 acquire 仍返回 null；storage 只读一次。
- 原 ref 内容更新后，再 acquire 仍拿旧 objectURL，storage 只读一次。
- A 获取 ref 后切 B，B 同 ref 直接得到 A objectURL，storage 只读一次。
- A getMedia Promise 未完成时切 B，B 同 ref 共用 A 的 in-flight；两者得到同一 A URL。

根因：`src/app/mediaCache.ts` cache/inflight 仅按 mediaRef；null 无 TTL/上限也无 invalidation；无 owner revision；URL 版本与文件版本无关联。当前原始注释把 null 永久缓存定义为 seed 性能策略，已有测试也明确要求；需更新该旧契约。

仅“不缓存 null”能修重新进入页面，但原来已挂载的 detail/useEffect 依赖只有 ref，不会在下载落盘后自动重取。仅 `invalidateMediaUrl(ref)` + 手动重试仍缺补传后的自动恢复。

### 2. 远端 entry tombstone 误删共享文件与另一个来源的补传工作（1 条）

11:01:02，`remote-shared-media.test.ts` 1/1：

预置 A 的 entry gone 和 entry keep 都引用 shared，mediaUpload:A:shared 的 sources 指向 keep。pull 仅收到 gone 的 entry tombstone，最终：

- keep entry 仍在；
- deleteMedia('shared') 被调用；
- syncMedia shared 标记被删；
- keep 对应的 durable upload job 被删。

根因：`syncEngine.applyChange` 直接把被删除 entry.parts 的所有 refs 视为可回收，不检查其余 entries/drafts。这个复现与 reliability_audit 的本地 deleteEntry 复现互补。

### 3. OPFS namespace、错误分型、空文件（5 条）

11:01:44，`opfs-observed.test.ts` 5/5，使用真实 dexieStorage + fake-indexeddb + 模拟 OPFS handles：

- A 保存 shared 后，B 自己的 entry 同样引用 shared，B getMedia 直接得到 A bytes。
- B 保存自己的 shared 会覆写 A bytes；A 切回读取的是 B。
- getDirectory 抛 SecurityError，被 getMedia 吞成 undefined，与缺文件无差别。
- removeEntry 抛 UnknownError，deleteMedia 仍 resolve；文件仍在，也没有持久清理 job。
- saveMedia(empty Blob) resolve 成功，但随后 getMedia 返回 undefined（因为 size=0）。

原始 `saveMedia/getMedia/deleteMedia` 都操作 OPFS root/ref。服务端媒体 namespace 是 user/ref，所以两个云账号相同 ref 可以合法指向不同 bytes，本地全局 root/ref 不能表达该状态。owner 化 objectURL cache 不能单独解决底层这一点。

## 可落地最小修改次序

### A. 缓存与 UI（可先独立完成）

1. key 至少包含 captured owner + ownerRevision + ref；load 完成后检查仍同 scope，迟到结果不落缓存，不交给新身份；不能只在调用前取 owner。
2. 不永久缓存 undefined/null。可不缓存 miss；如确实要防空种子反复读取，短 TTL + 有限容量，成功 save/delete 仍必须失效。
3. 新零依赖 `mediaEvents.ts`（不 import di/mediaCache）维护 `(owner,ref)` revision + listeners。saveMedia 在 writable.close 成功后发布 changed，delete 在实际删除/NotFound 成功后发布 changed。如此 dexieStorage 不反向 import mediaCache→di 造成循环。
4. 缓存订阅事件移除当前版本。UI 使用统一 useMediaUrl hook 或 useSyncExternalStore 订阅该 ref revision；即使 ref 不变，补传落盘也触发重取。owner snapshot 也必须 reactive；仅缓存 key 含 owner、组件却没有重跑是不够的。
5. acquire 最好返回 lease `{url,mime,release}` 或明确 `{cacheKey,...}`；release 闭包绑定**实际 entry 对象**，不要 release(ref) 再按当前 owner 查。否则 A cleanup 晚到 B 同 ref 时会扣 B refs。
6. 文件覆盖/失效时，已交出的旧 URL 标 retired，最后一个 lease release 才 revoke；新 acquire 使用新版本。不能对仍显示的旧消费者立即 revoke 导致裂图。
7. in-flight 捕获 media revision，完成若已过时丢弃/重试；旧 finally 只删除自己的 promise（`inflight.get(key)===p`），不得误删新加载。
8. detail/home effect 或 render 数据带 request key；ref/owner 变更当帧不展示旧 URL，音频暂停并置 playing=false。experience_audit 正实施 ref 状态快照/播放 request identity/重试按钮，需与新 lease 接口对齐。

注意：`null.refs++` 原实现让永久 miss 也占逻辑引用，却不计 CAP，长会话大量缺失 ref 可无限增长。取消负缓存同时消掉此资源问题。

### B. OPFS 的最小安全分区

建议新文件写入 `aiji-media-v2/<safe owner>/ref`（用目录层级或编码后合法文件名），ref 对外仍保持原逻辑 UUID，云协议不变。

- save/get/delete 在**方法入口**捕获 owner/scope，并在 getDirectory/getFileHandle/write/close 各 await 后校验适当边界；不要 await 后再读 currentOwner。同步引擎传已捕获 scope.owner，后台 STT/导出/AI 用其操作 scope。
- owner 目录本身提供可精确账号删除，不要求媒体 schema 迁移。cache key 与目录 owner 对齐。
- 旧 root 文件不可盲目归给当前账号。只有现存 entry/draft/sync catalog 能证明该 ref 唯一属于该 owner，才可懒复制到 owner 目录；不要移动/删除 legacy 原件，直到其他 owner/未知旧草稿引用安全排除。
- 同 raw ref 被多个 owner 引用则 legacy bytes 归属不可判定，保留原件、各账号优先从各自云端重新下载；不能让 B 的 fetchMissingMedia 因 A root 文件存在就跳过下载。local-only 不明归属留恢复记录。
- 新记录 media 写成功而 metadata 写失败可能形成 orphan，必须记录媒体 manifest/cleanup job 才能日后确认归属；单靠 entries 扫描不能判定尚在 capture 的有效文件。
- 如果本轮不做底层 namespace，应把“owner 化 cache 已解决媒体隔离”降格为局部修复，并如实记录同 ref OPFS 冲突残余。

### C. 删除引用与物理清理

复用一个 `collectReferencedMedia`/`isMediaReferenced` 工具，覆盖 entries（**包括可恢复的 trash**）、drafts（包括 legacy-unassigned 的保留副本）。不要只扫 active entries。

- 删除 entry/draft metadata 后，只有其 owner 下无存活引用时才生成该 owner 的 media tombstone。finalize draft 时刚新建 entry 仍引用同 ref，绝不能把媒体随 draft 一起删除。
- 物理 legacy root 文件要检查**所有 owner**引用；新 owner 目录只检查该 owner。poster 跟随主 ref 的生存状态，主 ref 仍有任何引用就不能删 poster。
- 本地 deleteEntry/purge、远端 entry/media tombstone、账号删除共用同样规则，不能三处复制不一致。
- remote applyChange 应只清属于已删除 source 的 upload source；尚有 keep entry/draft 的 job 必须保留。不要直接按 ref bulkDelete 整 job。
- metadata 事务内计算候选，写 durable GC job；OPFS 不在 Dexie 事务内，成功删除后 ack job，失败保留并在启动/手动重试触发。仅 NotFoundError 是成功；SecurityError/UnknownError 不应静默当删完。
- 再删文件前重新检查 refs。跨 tab 的“新引用刚创建”与文件删除仍有 IDB/OPFS 非原子边界；若要完整保证，链接引用与清理需要每 ref 共享锁（Web Locks）或媒体引用登记协议。无法证明无引用时宁可保留待清理，不要以节省空间为由冒险删最后副本。

后端多设备迟到引用是更强边界：媒体 tombstone 永久胜出时，新设备带旧 ref 的记录可能在删除后才同步。仅前端扫描无法保证所有设备引用都已收敛，建议服务端检查未删 entry/draft payload 是否仍引用 ref，并有可恢复媒体 GC 延期；此项交父代理/可靠性代理权衡，不作为本地已验证结论。

### D. 注销账号的文件归属

当前 accountStore 原逻辑只 db.delete + localStorage.clear，未清 OPFS；这会留下所有账号文件，而且删 catalog 后无法再知道哪些属于已注销 A。

精准清除应在删 A metadata 前捕获 A 的 refs（entry/trash/draft/syncMedia/jobs），同时捕获其他 owner 的保护引用。先停止 A 的后台写/同步/播放，清 A 的 URL leases/未保存 capture 管理，再删 A catalog，排 A GC；不能全删 root。新分区可直接删除 A owner directory，但仍要防 A 的旧 write 晚到重新落盘。可在 erase scope 中取消/等候 A 的写入队列，或使用 owner-exclusive lock；普通 logout 只切身份，不删文件。

旧 unowned files 没有可靠证据时保留到 legacy recovery 区，不以“注销A”理由删除 B/local/未知草稿文件。说明已知归属数据删除与历史孤立文件的恢复/清理界限。

## 需修改调用点

- mediaCache.ts；新增零依赖 mediaEvents 或 revision registry；PartView AudioPlayer/VideoThumb；TimelineCard MediaThumb。
- dexieStorage save/get/deleteMedia；removeMediaForEntry/deleteSyncedEntry/deleteDraft/purge；OPFS scope和失败类型。
- syncEngine fetchMissingMedia/applyChange；syncMediaUploads source prune、owner/ref tracking。
- accountStore owner-specific erase；store unsavedCaptures/captureMedia 的 owner lifecycle。
- capture/index.tsx poster 的 fire-and-forget saveMedia 应传同 captured owner；zipImport/zipExport/llmShared/STT 同样传操作 scope。
- ports 媒体方法和空文件/缺失/异常契约；旧 mediaCache spec 与原“null永久缓存”测试更新。

## 后续验收矩阵

- 首次媒体404/暂不可读→下载/保存成功：同一详情页自动由不可用变可播放，不需要重启。
- 同 owner 同 ref 更新：新消费者拿新URL，旧lease释放前不裂；全部release后旧URL revoke恰一次。
- A pending load→B→A：旧代次结果不污染任何新acquire；B same-ref不同bytes被正确隔离。
- A cleanup迟到不扣B refs；文件写事件发生在load中途，旧finally不删新pending。
- 删除一个 entry/draft、另一个 entry/draft/trash仍引用：本地文件/poster/上传job/云媒体都保留。
- 最后引用删除：正常清理；OPFS IO失败留GC、重启重试；不存在文件视成功。
- 账号A删除：只清A目录/catalog/cache，B/local/unknown legacy完整；A旧write晚到不复活文件。
- 空blob保存必须失败或明确跳过，不可报保存成功后立即不可读。
- 真机 OPFS SecurityError/QuotaExceeded、后台音频行为和多tab锁仍需真实环境验证，本报告 mock不替代线上/真机结论。
