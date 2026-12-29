# 新身份实现独立审查（只读，2026-11-14 11:12 北京时间）

范围：新增 authIdentity.ts、sessionRequest.ts、accountStore.ts 已改部分；不重复尚未迁移 builtin adapters、deleteAccount 全库清理和已说明的 opaque mockjwt 兼容。测试均在 /private/tmp/aiji-account-audit，父代理实时实施修复，因此这里分“已修验证”和“尚需确认”，不要把旧漏洞断言测试失败误认为代码回归。

## 已发现并由父代理当场修复的边界

1. **跨 tab 新身份不能使旧 login 请求失效**。listener 现已有 source='external' 时 accountOperation++；临时测试已改为旧 login Promise 抛 AbortError、C 保持登录，11:11 通过。
2. **跨 tab 登录停止同步后未恢复**。listener 现为外部 network 身份调用 postNetworkLogin；临时期望 startSync 被调用，11:11 通过。
3. **signed orphan session + account=null 仍允许 owner=local 发鉴权请求**。不同于 opaque mockjwt 兼容；readSession/matches 现检查 subject 与 owner/account，11:11 拒绝该请求测试通过。
4. **本 tab commitLogin listener 提前触发 hydrate，早于 adoptLocal**。临时 callback 模拟真实 hydrated 守卫：pre-adopt 空快照挂起，post-adopt reload 被跳过，最终空列表。11:09 旧行为复现；父代理已将自动 rehydrate 限 source external，11:11 实际结果已包含 adopted entry（原漏洞断言失败，修复成立）。
5. **profile 写盘失败删除全部有效凭据**。原 setIdentityAccount 与 refresh 共用 spent-token fallback；头像过大使整个 envelope 被删。父代理现以 removeStaleOnFailure 区分，11:11 磁盘原登录 envelope 保留（原漏洞断言失败）。
6. **订阅者 throw 被 commit 捕捉为 AUTH_STORAGE**。原 publish 在 try 内且 listener 异常透出，login 报失败但 B 已写盘、内存 B；父代理现逐 listener 隔离异常，11:11 commitLogin 正常返回、错误记录日志（原漏洞断言失败）。

## 11:11 仍复现的两项

### P1/P2：完整 envelope 的跨 tab 修改存在读-改-写竞争

`setIdentityAccount` 先 getIdentity 取 r1，然后 commit 完整 account+session 包。另一 tab 在两步之间完成 refresh r2，此 profile 写会把 r1 覆盖回去；也可能以旧 family 的 profile 写覆盖另一 tab 的新登录 family。

实验：`new-identity-review.test.ts` 最后一条，在 profile Storage.setItem 入口注入另一 realm 写入同 family r2（模拟跨 process 可以交错的 native getItem→setItem 区间），最终持久化仍是 r1。此测试是确定性交错模拟，不是两台真实浏览器的竞态验收。

修法：不能仅锁 refresh HTTP；所有同 envelope 写入应使用同 Web Lock，在锁内重新读取最新持久 identity，验证 expected family 后合并目标字段。profile 不持有并写回旧 session。logout/新登录需要明确 supersede 语义；旧 scope profile 必须拒绝，不可“最后写入者赢”。若保留同步 public setter，则仅靠普通 getItem→setItem 无跨 tab CAS，需调整接口或使用 IndexedDB 的事务保存权威身份。

### P2：迟到 storage event 覆盖唯一有效的 volatile token

步骤：memory/disk 都是 A r1；refresh 到 r2，setItem 因 quota 失败，模块删旧 envelope、保留 memory r2 durable=false；此时迟到的同 family 旧 storage event 到达（例如另 tab 之前写 r1 的事件晚送）。handler 无条件把 memory.durable 改 true、lastRaw 清空，从当前已被本 tab 删除的磁盘读 null，最终 memory session=null，r2 丢失。

实验：`new-identity-review.test.ts` 第4条，11:11 仍通过漏洞断言。

修法：读取 event.newValue 的 family/version 与内存比较，只允许确实更新身份/显式 logout 取代 volatile session；同 family 陈旧事件不能强制从磁盘恢复已消费 token/空值。可以保留更新序号或明确 persistence-failure marker，配合全部写入共用锁。不能一概忽略 external 事件，否则另一 tab 的真正 logout/新账号也失效。

## 其他审查提示（尚未单独复现）

- 外部 identity listener 仍直接 triggerStoreRehydrate/triggerQuotaReset，再 postNetworkLogin 再做一遍，会重复拉 quota。若外部登录发布发生在另一 tab adoptLocal 前，观察 tab 可先读空；考虑 adopt 完成后的跨 tab data-changed 通知或 store rehydrate dirty/coalescing，保证晚到数据库变更可见。
- requestWithSession 检查到旧身份 200 会 cancel body，是正确方向；它返回 Response 后业务 json()/stream await 的 scope 检查仍需要各 consumer，HTTP helper 无法自动保护调用方所有后续写库。
- 未迁移旧 localSession.set 的 adapters 会把普通 refresh 当新family；已按父代理说明不重复报告，迁完后应 rg 确认替换入口只剩受控 facade/测试。
- 原始401 response 在 refresh/retry前未明确 cancel；低优先资源释放可补，避免较大错误响应 body 被遗留。

## 测试位置与当前性质

- new-identity-review.test.ts：5项，含已修正预期的 orphan 验证，若干旧漏洞断言应由主代理移入正式回归并反转。
- new-account-review.test.ts：3项，前2已改为修复预期并通过；第3保留旧漏洞断言，当前预期应反转为 visible=['adopted guest entry']。

不建议直接复制整份旧漏洞断言作为最终套件。先按父代理当前实现将每项改成用户正确行为，再跑对应正式测试及真实双 tab 验收。
