# AiJi 媒体版本存储与同步独立审查

审查时间：2026-11-14 北京时间 18:28–18:34。基于本轮共享工作区当前代码，只读审查；实验全部位于 `/tmp/aiji-sync-review4.FMtPyw`，没有复制 `.env`、调用生产服务或修改共享源码。下文工具接口是待实现方案，并非已存在或已运行的生产工具。

## 结论与处理顺序

1. 优先修复 push rejection 的原因歧义，以及 LWW 胜方已在 pull cursor 之前时无法收敛的问题；当前会出现没有待同步提示但内容从未上云的状态。
2. 正文先推送，媒体单独有限重试；修复下载队列固定前 20 项造成的饥饿。
3. `@versions` 已避开 legacy ref 命名冲突，PUT 的 `BEGIN IMMEDIATE` 已把账号、tombstone、容量检查和文件/元数据提交串行化。应补版本清理与离线回滚导出，不能直接回滚旧二进制。
4. 多进程读请求的“查旧指针→另一进程替换并删旧文件→读文件”窗口仍可能产生假 404；可在 ENOENT 后重读元数据并有限重试。

## 已复现的同步问题

### A. 慢媒体阻塞无关正文（P2）

位置：`src/app/syncEngine.ts:163` 先 await retryMediaUploads，然后第 165 行 pushChanges。

隔离实验：同批放入一条音频记录和一条纯文字记录，上传 Promise 保持未完成。已进入 uploadMedia，但 pushChanges 调用次数为 0，两个 outbox 行都仍在；释放上传后正文才推送。并非只有网络异常，慢请求本身便阻塞 metadata。

最小修法：先持久化 owner/ref 上传任务，再推完 metadata 并按 seq 确认，最后独立执行媒体队列。更好的 tick 顺序为 metadata flush → metadata pull → 上传/下载补偿。每次媒体请求有独立 deadline，整轮有有限任务/时长预算；到期保留任务并结束当前媒体阶段，不能把客户端超时当作会话过期。新编辑触发后续 tick 时，不应排在一个无期限上传后面。

现有服务端在媒体成功后会生成独立 `kind=media` 的新 seq，接收端也支持正文到达时媒体暂时 404，随后收到 media change 再下载，因此不需要继续依赖“所有媒体先于正文成功”的顺序。

验收：上传保持 pending 时，纯文字已经完成 push/ack；媒体任务仍存在。超时后可继续 pull 正文。刷新后任务仍可补传。不能 fire-and-forget 无归属请求，也不能让账号切换后的旧阶段更新新账号状态。

### B. 下载队列饥饿（P2）

位置：`src/app/syncEngine.ts:281`，按 key 固定 `limit(20)`，重试后未改变调度顺序。

隔离实验：21 条 `mediaDownload:u1:retry-00..20`，前 20 条下载失败，最后一条可成功。连续两次 pull，共调用 downloadMedia 40 次，全部为前 20 条；第 21 条从未调用，saveMedia 0 次，21 个任务全部留存。

最小修法：把旧字符串 value 向后兼容读取为 `{ref, queuedAt, lastAttemptAt?, nextAttemptAt?, attempts?}`；按未尝试优先、最久未尝试其次选择，发起尝试前持久化 lastAttemptAt，失败设置有限退避。不能在排序前先 limit 20。复用上传队列已有的 lastAttemptAt 思路即可。旧 value 为字符串的任务继续支持，逐次尝试时升级。

验收：前 20 永久失败时，21 号在下一轮可下载；重启后顺序仍前进；临时失败不丢标记；账号隔离；已删除引用不继续下载。404 是否永久删除任务，应配合后端假 404 修复，不能误把 I/O 故障归为媒体已删除。

### C. invalid 与 LWW rejected 同形，错误清 ack（P1/P2）

服务端 `sync.ts` 对非法条目和正常 LWW 败方均返回 `{kind,id}`。前端第 169 行无条件删除所有发送 seq，随后仅 console.info rejected。

前端隔离实验：本地条目 `title:null`、有效文本 parts；mock HTTP 200 rejected 后 outbox=0，但条目仍仅在本地。真实 Hono/SQLite 实验确认该 payload 返回同形 rejected，数据库没有此条目。

最小协议调整：`rejected` 增加可选 `reason: 'invalid' | 'conflict'`；invalid 给稳定字段/错误码，避免透传敏感正文；conflict 附服务端 winning change（包含 seq、updatedAt、deletedAt、payload）。旧客户端忽略新增字段，wire 兼容。

客户端不能只保留一条永远失败的 outbox 并每轮重投，这会让坏记录堵住整个批次。建议在一个 Dexie 事务中把被拒绝的发送快照放入 owner 隔离的失败/冲突记录（可用 syncState 新 key，无 schema 升级），保留正文和 sourceSeq、原因、时间，再删除对应旧 seq；新增编辑产生的新 seq 不得被旧响应删除。UI 显示未同步/可恢复数量；修复、重试或成功确认后再清失败状态。没有可恢复快照或明确失败态时，不允许清 ack 并宣称已同步。

如果选择保留 outbox，而非失败快照队列，必须同时处理：过滤 blocked 后再 limit、编辑新 seq 自动解除阻塞、pull 遇到 blocked 本地记录不能阻塞所有后续记录。后一方案改动更复杂。

### D. LWW 胜方已在 cursor 之前，下一轮 pull 拿不到（P2）

这是与 invalid 不同的合法冲突路径。LWW 拒绝旧时间戳符合现有策略；问题是拒绝后不能保证客户端获得实际胜方。

真实 Hono/SQLite 实验：先提交 updatedAt=2099 的 remote winner，客户端 pull 得到 cursor=1；后来本机编辑以当前时间提交，服务端返回 conflict 的现有 `{kind,id}` 形状；客户端再 `pull?since=1` 返回 changes=[]。前端对应实验确认清掉 outbox 后仍保留未上云的本地文本，没有待同步标记。设备时钟快、手动改时钟或旧数据时间异常都可触发。

最小修法：按 C 的 conflict 响应直接携带 winner，客户端用现有“应用远端但不覆盖新 outbox”的守卫应用它，并保留被拒绝的本地快照供恢复。此为 out-of-band conflict resolution，不能用 winner.seq 把正常 lastPullSeq 写小；为 applyChange 增加不推进全局 cursor 的路径。若在请求期间又有新编辑，新 seq 继续待推，旧响应只能记录冲突，不能覆盖新编辑。

另一选择是 response 附 serverSeq 后定点查询 winner，但需要额外 API/请求；直接携 payload 更小。新客户端遇到旧服务端没有 reason 的 rejected 时，至少保留未解决快照和提示，不可猜它一定是 conflict。

## 当前媒体写入的正确性与剩余边界

已确认的新实现：

- `@versions` 含旧 ref 白名单外字符，避免此前 `.versions` 与合法 legacy 文件冲突。
- 新文件使用随机 storageKey、`wx`、0600、flush；DB 事务失败清新文件，不覆盖旧版本。
- PUT `BEGIN IMMEDIATE` 内重新查账号、tombstone、配额，防多进程同时使用相同剩余容量，以及删除账号后迟到上传复活。
- legacy payload 无 storageKey 时仍从 `media/<user>/<ref>` 读取。
- account/delete 的递归目录删除包含 `@versions`；但当前仍为 best-effort，失败后只写日志，没有持久重试。

剩余风险：

- 写完新文件、提交 DB 前进程被 kill：新版本成为孤儿；提交 DB 后、旧文件 unlink 前被 kill：旧版本成为孤儿。正常 catch 不能覆盖 SIGKILL/掉电。
- unlink 权限/磁盘错误后遗留版本不计入 storage quota，但持续占实际磁盘。
- GET 当前把所有 readFileSync 错误归为 404。EACCES、EIO 应返回可重试服务错误；ENOENT 可能是另一进程替换指针后的窗口，应重查行。
- 在隔离测试中注入“GET 已读旧 pointer，另一 writer 创建新版本、换 DB pointer 并删旧文件”交错后，第一次 GET=404，紧接下一次 GET=200。该测试是受控多进程交错模拟；单个 Node 进程中此同步读代码本身没有 await，不会被另一 JS 请求抢占。
- POST /push 的账号存在检查仍在事务之前；若未来使用多进程，账号删除可能发生在检查与写入之间。建议同 PUT 统一为 immediate 事务内检查，避免已删用户的孤儿 sync_rows。不要靠清理工具弥补写路径不变量。

GET 最小修法：先读 live row，读取其文件；仅 ENOENT 时重查该 owner/ref。如果已 tombstone/账号消失则返回 404/401；如果 storageKey/seq 变化，按新行重试一次或有限两次；指针没变才报告真正缺文件。响应 MIME 必须来自最终成功读取的那一行。对其他 I/O 错误返回 503/500，可供客户端重试。

## @versions 孤儿清理工具设计

建议接口：`media-maintenance plan --db <path> --media-root <path> --out <manifest>` 与 `media-maintenance apply --plan <manifest>`。默认只生成计划，apply 必须显式。普通应用启动不扫描整个媒体目录；作为独立运维命令，先本地隔离验证。本轮不运行生产 apply。

安全不变量：

1. live user 的 legacy 文件绝不由“版本垃圾清理”删除。只枚举每个账号目录下精确的 `@versions` 一级 UUID 普通文件；不匹配名称、子目录、符号链接、异常 payload 一律报告并保留。
2. 账号 ID、ref、storageKey 使用与运行时一致的校验，不相信 manifest 中的任意绝对路径。删除目标由可信 media-root + 经校验 ID/key 重新计算；lstat/realpath 防目录符号链接跳出根目录。
3. DB 中任意 live media row 仍引用的 `(userId,storageKey)` 必须保护，不能仅看正在扫描的单条 ref。即使它异常地被多个 ref 引用，也不能删除。
4. plan 只是候选，不是删除授权的事实快照。apply 时 `BEGIN IMMEDIATE`，重新查询 live references、账号存在性和候选文件 inode/dev/size/mtime；引用新增、文件被替换、schema/JSON 解析异常则跳过。上传也在同一 SQLite 写锁下创建文件，因此不删除尚未提交的正在上传版本。
5. 使用两阶段“首次确认无引用时间”而不只看文件 mtime。一个很老的版本也可能刚刚被替换；仅 mtime>24h 无法体现刚退役。manifest 记录 firstSeenUnreferencedAt，apply 默认要求观察宽限期（例如 24h）；宽限参数用于测试应显式传入，生产不能默认 0。若要自动周期化，可把候选状态持久化到独立维护表，但不是本轮最小方案所必需。
6. 每批有限文件并持有 immediate 锁，锁内复查后 unlink。已打开 FD 的读可完成；DB pointer→open 的交错由前述 GET 重试兜底。不要声称仅依靠 WAL read transaction 可以阻止另一个 writer 删除文件。
7. 每次执行输出机器可读 manifest：已删除/仍被引用/文件变更/过新/异常/权限失败及字节数。不要输出媒体内容、token 或密码。失败保留待处理记录；重跑幂等。

删除账号后的残留：

- 分为独立 cleanup 分支，不能混在 live user 的版本清理规则内。数据库查不到 user 且账号删除事务已提交，重新加 immediate 锁确认后，才允许清理其残留账号目录（包括 legacy 文件）。只处理经校验的账号目录，不递归任意未知顶层名称。
- 若出现“user 不存在但仍有 live sync_rows”，先报告一致性异常，默认不自动删记录；先修写路径或在明确的修复模式中处理。不能把这类行当作仍有效的用户媒体导出，避免恢复已删除的数据。
- 账号目录在 scan/apply 之间变化、含 symlink、文件过新或权限异常：跳过并记录。目录清理失败必须能在下次 manifest 重试，不应只 console.error 后永久遗忘。
- 用户正常删除后的 HTTP API 已不可访问残留，但磁盘仍需按上述机制清除；不要把“API 404”当作物理清理完成。

清理验收矩阵：

| 场景 | 预期 |
|---|---|
| 老的无引用 @versions UUID | 过宽限期才删除 |
| 当前行引用的版本，包括多个ref共享 | 永远保留 |
| legacy 音频、图片、名为 .versions 的旧文件 | live user 下保持字节不变 |
| 新上传持有 immediate 锁、文件已写未提交 | cleanup等待/跳过，提交后看到引用 |
| plan之后文件被另一个inode替换 | 跳过 |
| parent/@versions/候选为symlink | 跳过并报警，不触碰目标 |
| 恶意manifest '../' / 绝对路径 | 拒绝计划 |
| SIGKILL前后遗留版本 | 后续plan可发现且不伤当前文件 |
| 已删除账号残留 | 复查账号不存在后清理，失败可重试 |
| DB/payload读取失败 | 保留文件并报告，不能扩大删除集合 |

## 旧二进制回滚导出工具设计

当前版本上传后的 canonical `media/<user>/<ref>` 并不存在；真实本地测试已确认旧代码读该路径将失败，而新 GET 正常。所以“替换 dist 回旧版”不是可用回滚方案。

建议接口：`media-maintenance export-legacy --db <path> --media-root <path> --output <new-empty-dir> --quiesced`。产物为独立的 `data/aiji.db`、`media/<user>/<ref>`、manifest 和验证报告。工具不修改原 DB、不删除原 @versions、不覆盖源目录。

流程：

1. 先停止所有服务写入和媒体清理，保持整个导出期间 quiesced；这是未来运维动作，本轮不能擅自执行。仅 SQLite backup 的一致快照不足以保证对应版本文件不会被后台 writer 删除。不要允许新旧二进制同时写同一个媒体目录。
2. 检查 DB 必须已存在，以 readonly 模式打开，不调用会自动建库的 getDb。使用 SQLite backup API 生成目标快照，不能直接复制运行中的 db 文件而漏掉 WAL。
3. 在新 staging 目录创建输出，文件权限收紧。遍历快照中真实存在账号的 live media 行：storageKey合法则从 @versions/key 读取，否则从 legacy ref 读取。任一缺文件、非法路径、symlink、异常 owner、重复输出路径、大小不一致均使导出失败，保留源数据不动。
4. 将每一份文件复制为 output/media/user/ref，并计算 SHA-256 与源校验；不得靠 hard link，因为回滚后旧服务器原地覆盖 canonical 文件可能改坏原版本快照。输出文件独立、独占创建，完成后 flush；最后发布 manifest/完成标记。
5. 仅修改“导出副本”里的媒体 payload：删除 storageKey 字段，保留 ref、mime、size 及兼容字段。保留原 seq、updated_at、tombstone、sqlite_sequence，不生成逻辑新变更，避免回滚时重复同步/游标错位。tombstone 不导出文件，已删除账号不恢复。
6. 在隔离目录用上一版 canonical-only 读取逻辑验证所有媒体的 MIME/长度/hash，确认每个 GET 和 /status 的逻辑用量一致、pull 顺序与 cursor 未改变。随后在同一导出副本用新版 reader 验证 legacy fallback 可再升级。
7. 完整验证成功才把 staging 原子发布为最终导出目录。manifest 写明 source cutover time、schema/工具版本、行数、逻辑字节、hash。失败不生成“ready”标记，不可用于启动旧服务。
8. 实际回滚需要另行授权：先保留原新格式 DB+media 快照，再把完整导出目录作为旧二进制的数据目录启动，做只读健康检查。源新格式备份在恢复验收前不得删除。

回滚限制必须明确：

- 导出是某一 cutover 时刻的快照。导出后若继续接受写入，再恢复该快照会丢失这段新增数据；因此停写要覆盖导出到切换全过程。
- 不能只复制 canonical 文件却保留 storageKey 后让新旧服务混跑；新版会继续读取旧 version pointer，产生双份内容分叉。
- 不能只回滚 dist，不转换媒体布局。
- 本设计只证明媒体布局兼容；若本轮还有其他数据库/鉴权/配额结构变化，需用确切旧版本二进制做一次本地整体恢复验证。不能把媒体 hash 验证称为整库回滚已通过。

## 当前证据

隔离快照：`/tmp/aiji-sync-review4.FMtPyw`。

- 前端：`src/app/__tests__/syncEngine.test.ts`，`review4 confirmed`，4 tests passed：上传阻塞、下载饥饿、invalid ack、LWW cursor 不收敛。
- 后端：`server/src/routes/sync.test.ts`，`review4`前三项，3 tests passed：真实 Hono/SQLite LWW cursor、invalid wire shape、旧 canonical 文件不存在。
- 后端：同文件 `review4 read`，1 test passed：注入另一 writer 在 pointer/read 之间替换，GET假404后下一次200。属于受控并发交错，不是线上多实例实测。

命令（在各自隔离包目录）：

```sh
/Users/dcq/.nvm/versions/node/v24.18.0/bin/node node_modules/vitest/vitest.mjs run src/app/__tests__/syncEngine.test.ts -t 'review4 confirmed'
/Users/dcq/.nvm/versions/node/v24.18.0/bin/node node_modules/vitest/vitest.mjs run src/routes/sync.test.ts -t 'review4'
```

本文件的 GC、export-legacy、协议调整均为审查方案，尚未写入生产代码，不能标记为已完成实现或线上验证。
