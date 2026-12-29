# 会话隔离统一方案（接口设计，尚未实施）

基于当前 AuthSession、accountStore、6 套 refresh/retry 副本设计。目标是请求发出、刷新、响应副作用、持久化都绑定同一身份。不能只把各处加一行 ownerRevision guard：同账号重新登录、session 存储失败、跨 tab 仍会漏。

## 一、把“账号身份代次”和“普通 token 轮换”分开

建议零业务依赖模块 `src/app/authIdentity.ts`（只依赖 domain 类型和最小错误类型），所有 account/session 原子快照由此持有。

```ts
interface AuthIdentitySnapshot {
  identityId: string // 登录/切游客/退出时新 UUID；持久化，可跨 tab 识别同一登录家族
  generation: number // 当前 realm 的单调序号；身份转换或过期时递增
  account: Account | null
  session: AuthSession | null
  persistence: 'durable' | 'volatile'
}
interface AuthScope {
  identityId: string
  generation: number
  accountId: string
}
interface SessionAttempt extends AuthScope {
  jwt: string
  refreshToken: string
}
interface PersistedIdentity {
  version: 1
  identityId: string
  account: Account | null
  session: AuthSession | null
}
```

| 操作 | generation / identityId | token 变化 | 对旧操作 |
| --- | --- | --- | --- |
| 登录/注册/绑定成功（即使仍是同 account.id） | 新代次、新 identityId | 新家族 | 全部旧操作取消 |
| logout/registerGuest | 新代次、新 identityId | session=null | 全部旧操作取消 |
| 当前 session 确定过期/改密码成功 | 新代次、新 identityId；account 保留以显示本地离线记录 | session=null | 全部依赖认证的旧操作取消 |
| 正常 refresh | **不改变代次/identityId** | 更新 jwt/refreshToken | 同身份请求可继续/用新 token 重试 |
| nickname/avatar/plan 更新 | 不改代次 | 不变 | 仅接受同 scope 的响应 |
| 外部 tab 写入另一 identityId | 当前 realm generation++ | 跟随新快照 | 清旧 UI/同步/后台任务 |
| 外部 tab 同 identityId 正常轮换 | 不改身份代次 | 跟随新 token | 同身份请求继续 |

`currentOwner` 仍表示本地数据归属：network id、guest/local='local'。它不能代替 auth generation，过期可保留 owner=A 读本地数据但认证权限已失效。多次 setCurrentOwner(A) 不递增是合理的，但 auth generation 此时仍应区分重新登录。

## 二、建议接口和提交语义

```ts
getIdentity(): Readonly<AuthIdentitySnapshot>
captureAuthScope(): AuthScope // session/account 缺失或身份不一致则 SessionExpiredError
isAuthScopeCurrent(scope: AuthScope): boolean
assertAuthScope(scope: AuthScope): void // 失效抛 DOMException(..., 'AbortError')，不标记新账号过期
readAttempt(scope: AuthScope): SessionAttempt // 返回同身份当下最新 token，可应对其他请求刚刷新
commitLogin(account: Account, session: AuthSession): void // persist-first；失败抛本地持久化错误
replaceAccount(scope: AuthScope, account: Account): void // 校验 account.id，与 session 一起原子更新
commitRefresh(attempt: SessionAttempt, next: AuthSession): RefreshResult
expireScope(scope: AuthScope): void // 只清当前匹配 scope，迟到错误无效
clearIdentity(): void // 先阻止旧工作继续，再清持久化；不允许失败后重新使用旧 session
subscribeIdentity(listener): () => void
```

### commitRefresh 的 CAS

1. assert identity/generation/accountId 仍匹配。
2. 验证 next 的 subject 与 scope.accountId 一致。
3. 若当前 refreshToken 等于 attempt.refreshToken，提交 next。
4. 若当前 token 已更新，且同身份刷新单飞返回同一个 next，直接返回当前最新 session（幂等接受）；不要把“别人已经完成同一次 refresh”当账号切换。
5. 若 token 已更新但 next 不属于当前轮，丢弃旧结果，使用当前 session；不能覆盖更新 token。
6. 调用方被 AbortController 取消但身份仍匹配时：服务端若已经旋转成功，**仍需保存 next**，避免把唯一可用 token 丢掉；只取消该调用后续 retry。若账号代次已变，则绝不提交。

为避免旧结果凭猜测覆盖 token，刷新提交最好只在共享 refresh coordinator 中做一次，所有 waiter 收到同一个结果。外层不再各自 localSession.set。

## 三、统一请求 helper，消除 refresh 副本与 import 环

建议 `src/adapters/sessionRequest.ts`：仅依赖 authIdentity/currentOwner/ports，不 import httpAuth、di、store。transport 由调用方注入，解除 httpAuth ↔ authedHttp 循环。

```ts
interface SessionRequestOptions {
  scope?: AuthScope // 调用起点在 getMedia/buildPrompt 之前捕获；不能发请求时才捕获
  signal?: AbortSignal
  request: (jwt: string) => Promise<Response>
  refresh: (refreshToken: string) => Promise<AuthSession>
  isTokenExpired: (response: Response) => Promise<boolean>
}
requestWithSession(options: SessionRequestOptions): Promise<Response>
refreshForScope(scope, refreshTransport): Promise<AuthSession>
```

执行顺序：

- 起点捕获 scope；所有本地准备 await 后 assert scope，首次 request 读取同 scope 的最新 session。比如 builtinStt 必须先 capture → getMedia → assert → request。
- fetch resolve（包括 **200**）后 assert scope；旧身份 200 不交给 plan/quota/store。body.json()/流式 read 也会 await，因此 consumer 在 parse 后、写库前再 assert；helper 返回 Response 不意味着以后永远安全。
- 业务 401 与 token401 区分沿用 httpAuth 现约定，change-password/delete-account 错密码不能 refresh/clear。其他普通接口可按端点契约判401，后续统一服务端 error code 更好。
- token401：若同身份 session 已被别的请求刷新，先直接以最新 JWT 重试一次，避免拿 spent token 重复 refresh；否则使用以 identityId + captured refreshToken 为 key 的 single-flight。
- 刷新 transport 必须接收**明确 token 参数**，不要在异步深处重新 get 当前 token。`AuthPort.refresh(refreshToken?: string)` 可先兼容；HTTP 实现使用传入值，旧无参只为迁移桥接，最终业务调用都走 coordinator。
- 刷新成功统一 commitRefresh，重新 assert caller signal，最多重试一次。刷新网络/5xx 保留会话；只有同 scope 的 refresh401 或 token401重试失败才 expireScope。
- 旧身份/取消统一 AbortError；业务 UI 静默丢弃，不能 `markSessionExpired`，不能保存 error conversation，不能再 fallback 请求另一身份。
- headers 一律 new Headers(init.headers) 然后 set Authorization，保留三种 HeadersInit 兼容；FormData retry 每次新建或确认可重放，stream body 不默认重试。

迁移对象：authedHttp、httpAuth.authedSelfFetch、builtinLlm.chatFetch、builtinStt、geocoding、syncHttp。已有 syncHttp 的 scope/Abort 语义应被保留，特别是“caller 取消但旋转成功仍保存新 token”。

## 四、内存权威值与原子持久化失败

### 单一 envelope

用一个 `aiji:identity:v1` 键存 account+session+identityId。新代码只从内存快照读取会话，初始化/明确 storage event 时才读 localStorage；禁止每次 getSession 都重新读可过期的磁盘字段。

保留 localAccount/localSession 作为兼容 facade，但真实身份切换必须走 `commitLogin(account, session)`，不能继续“localAccount.set → localSession.set”两步。profile-only set 只更新相同 envelope；refresh-only set 由 coordinator 独占。facade 最好逐步只留 get / narrow setter，防散落模块绕过 scope。

### 按场景区分失败策略

- **登录/注册/绑定**：persist-first 原子写 envelope；失败不改 memory/currentOwner，不 adoptLocal，不启动 sync，不报登录完成。抛可本地化的“无法保存登录状态，请检查存储空间后重试”；保留原账号和表单，允许普通重试。不能 A 磁盘 + B owner 半成功。
- **refresh 成功但写盘失败**：服务端已作废旧 refreshToken，不能丢 next。同身份 scope 校验后将 next 保为内存权威值、persistence=volatile，再尝试写“account 有、session=null”的小 envelope 或删除旧 session envelope，防刷新后重启回读 spent token。失败反馈与 sessionExpired 分开；当前请求可用内存 next 完成，重启需重登。不要反复读磁盘旧值，不能伪装刷新成功且保证重启免登录。
- **logout/expire**：立即递增代次、内存 session=null、取消旧任务；持久化失败不得恢复旧 session。清除失败必须可观察，并可重试。若底层所有写/删除都失败，无法保证重启后的持久登出，应记录实测限制；不要通过破坏其他账户数据规避。
- **服务器已确认 plan/redeem 更改**：同 scope 下更新内存账户，持久化失败标 volatile，而非退回旧计划；下次 auth refresh/server profile 可恢复。新账号 scope 则完全丢弃旧响应。

### legacy key 迁移

- envelope key 不存在时读取 aiji:account 与 aiji:auth，严格校验结构/subject后组合；写 envelope 成功后才删除旧两键（保留短期只读备份也可，绝不继续读）。
- envelope key 存在但坏 JSON 时不得自动 fallback 到旧 keys，否则已注销/已切换状态可能复活；保留原 raw 作恢复资料，进入未认证态。
- 旧账号和旧 session mismatch：保留 account 离线身份和其 owner 数据，session=null，引导重登。不能采用 token 的 sub 擅自切 owner，也不能 adoptLocal 到不确定身份。
- 若持久化迁移失败但 legacy pair 明确匹配，可 memory 使用原身份并标 volatile；不要写出两个新旧不同身份。

## 五、subject match 的正确边界

后端 `server/src/lib/jwt.ts` 当前明确 `sub=userId`。HTTP login/register/refresh 返回 `{account, session}`，因此可同时检查 response account.id、JWT payload sub、当前 scope accountId。浏览器仅解码 JWT payload做一致性检查，**不是验证签名**；认证仍由后端完成。

建议 HTTP adapter 将已核对的 accountId 带入规范化 AuthSession（可新增 ownerId/subject 字段），避免请求 helper 处处解析。legacy 不带该字段时仅在 hydrate migration 解码一次；malformed/无 sub/不匹配 → session 不可用。mockAuth 的 token 当前不是标准 JWT，mock adapter 应明确提供可信测试 subject，而不是让生产 validator 对任意无法解析 token 放行。测试里的 'jwt-A' 字符串夹具需换带 sub 的测试 JWT（不需要有效签名，因为网络已 mock）。

协议返回 session 为未知值时必须先验证 strings、expiresAt、account.id；`as { account, session }` 不足以保证不会把 undefined 写进身份状态。

## 六、跨 tab 和持久化同步

当前 currentOwner 是单 realm，localStorage 跨 tab；仅内存 scope 会让另一 tab 切账号后仍驻留旧 UI。authIdentity 监听 `storage` 的 envelope key，原子处理全 pair；不同 identityId 触发 owner transition 清 UI/停 sync/取消模型与提醒，重新加载。相同 identityId 的 token 轮换只更新 session，不重置 UI。

同 refreshToken 跨 tab 两次刷新会触发服务端 token reuse；优先用 `navigator.locks.request('aiji-auth-refresh',...)`，拿锁后重新检查 durable envelope，同身份已旋转直接使用新 token，否则刷新。无 Web Locks 平台仍保留 realm 单飞，并如实列能力限制；不要仓促写不原子的 localStorage 自旋锁。BroadcastChannel 可作 token更新即时通知，但不能代替互斥锁。

## 七、请求之外的 owner scope

AuthScope 仅覆盖登录服务。BYOK/local 也会在账号切换后产生异步写入，因此另保留零 I/O DataScope `{owner, revision}`。store/adapter 在操作入口捕获，长异步写之前校验。推荐 data scope API 明确 `storage.forScope(scope)` 或 save* 参数 expectedScope；不要把源对象 A.ownerId 简单改成 B。若源对象已有非当前 owner，写入应拒绝而不是 stamp 覆盖。新对象没有 owner 时才允许使用已捕获 scope 写。

账号 transition 同步清 entries/ai/categories/tags/aggregates/reminders/drafts/trashed/memories/conversation/chatList/chatLoading/recalculating/配额，递增 hydrate/load/chat/memory pipeline 代次；未保存 capture 按原 owner 暂存已有机制保留。然后异步 hydrate；任何旧 hydrate 不能重新填数据。取消该 owner 系统提醒预约、旧模型流与同步，不删除其持久化数据。

## 八、共享文件分批实现清单

1. 身份核心：新增 authIdentity.ts / sessionRequest.ts；session.ts、localAccount.ts、domain/account.ts、ports/index.ts、httpAuth.ts、mockAuth.ts、accountStore.ts、currentOwner.ts。先满足 storage-failure/atomic tests。
2. HTTP 统一：authedHttp.ts、builtinLlm.ts、builtinStt.ts、geocoding.ts、syncHttp.ts、quotaStore.ts、markSessionExpired callers。迁移一批适配器就跑对应测试，全部替换后搜索 localSession.set/clear 检查仅核心提交点剩余。
3. 数据操作隔离：store.ts、chatHelpers.ts、data/embeddings.ts、openAiCompatLlm.ts、zipImport.ts、summaryCache.ts、proactive.ts、weeklyReview.ts、home/summary consumers、reminderScheduler.ts/reminderFire.ts。
4. DB 分区与删除：db.ts、dexieStorage.ts、syncEngine.ts、syncMediaUploads.ts、domain/types.ts、ports/index.ts；具体 schema 升级见 report.md。
5. 文案/文档：i18n zh/en error/account 共用条目、CLAUDE、AGENTS、验收报告。AuthAccount 注释目前仍称“单一本地池，非分区键”已过时，顺手纠正。

## 九、验收矩阵（应测试预期修复，不保留漏洞断言）

- A 慢401 → B登录 / 退出 / 切游客：零 A-body/B-token 重放；B session不变。
- A refresh 成功/401/网络失败晚到 B：零覆盖/清除；普通网络失败保留 A 会话。
- 同 account.id 重新登录：旧 generation 作废；正常 token rotation 不误作切账号。
- 同身份并行 LLM/STT/quota/sync 四请求401：只有一笔 refresh；每个待请求最多重试一次；全部使用同一新 token，不互相清 session。
- 请求已取消但 refresh 已成功：保存新 token，不重试取消请求；切账号则不保存旧 token。
- A fetch200 后切B、再 body.json resolve：不写 B quota/plan/category/memory/conversation。
- 旧密码业务401：不刷新，不登出；token401重试仍过期只使匹配身份过期。
- A getMedia挂起→切B→resolve：STT不发首次请求；A buildPrompt/图片压缩挂起同理。
- aiji:identity 写入QuotaExceeded：登录拒绝且 owner/account/session 三者仍A；没有 adopt、sync、成功反馈。
- refresh成功写盘失败：内存仍持新 token，后续请求不读 spent token；reload需要登录/恢复明确，不能冒充耐久成功。
- session/account两旧键subject不匹配、损坏JSON、缺字段、网络401：无串账号，数据保留。
- logout持久化失败：内存立即失效，不发送新请求；不清其他 owner 数据。
- storage event切身份：旧UI立即清；同身份refresh event不清UI。
- 双tab（支持WebLocks）并行401：服务端refresh一次；另一tab使用新envelope。
- 每个数据后台链（hydrate、classify内写标签、aggregate、sendMessage/stream catch、memory queue、embedding/GC、zip import）各用一个deferred点切owner验证无新owner写入。
- 缓存：A/B同日期/level/条目数量/更新时间/问题仍隔离；legacy无owner cache不回退。
- DB迁移/草稿恢复/同slug/注销精准删除，见 report.md 矩阵和现有临时实验。
