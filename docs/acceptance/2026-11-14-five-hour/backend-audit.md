# AiJi 本地可靠性审查

北京时间：2026-11-14 10:37–10:51。本目录为后端/前端隔离快照，未拷贝 .env。没有修改共享项目代码、访问生产服务或运行真实上游付费请求。

## 已复现

1. 媒体覆盖失败丢旧数据（P1）
   - `audit.ts` 实际 Hono+SQLite+文件；初传ORIGINAL后为INSERT安装失败trigger，再传REPLACEMENT。
   - 实际：PUT500，canonical file已改为REPLACEMENT，旧media元数据被DELETE，GET404。
   - 建议不可变版本文件、事务切换payload指针、提交失败清新版本，事务成功后清旧版本；兼容旧ref路径。
2. tombstone媒体被迟到PUT复活（P1）
   - 同脚本：删除后GET404；晚到PUT200；再GET200。
   - 建议提交时查含deleted_at记录，拒绝重用已删ref。
3. 配额跨北京时间午夜退款错误（P2）
   - 同脚本：11/14 23:59:59扣1、11/15 00:00:01退1，得到前日1、次日-1。
   - 建议消费回执携日期，幂等退款并floor0；所有LLM/VLM/STT扣费调用统一。
4. 媒体空间不足后无自动补传（P1，主代理处理中）
   - 前端隔离 `syncEngine.test.ts` 的 audit new scenarios。
   - StorageFullError后metadata成功、outbox被清；下一轮flush不upload，总次数仍1，syncMedia无记录。
   - 建议持久owner/ref媒体任务，失败不挡正文，刷新/重启/腾空间后可补传。
5. validation reject被误当LWW conflict清dirty marker（P1/P2）
   - 前端同测试：HTTP200 rejected非法entry title:null后outbox=0，local entry仍在但云端没有。
   - 建议服务端显式rejection reason，前端保留可修复失败态；防单个坏项阻塞整个队列。
6. 新媒体任务队列饥饿（P2，主代理已收到）
   - 隔离最新 `syncMediaUploads.ts` 加 audit current upload queue。
   - 21项前20本地缺失、21正常，连续两轮只读前20（40次），21从未上传。
   - 原因固定queuedAt排序slice20；建议lastAttemptAt或nextAttemptAt轮转。download retry同类固定key/limit20问题。
7. STT取消/超时/资源释放（P1/P2）
   - `audit-tests/stt-audit.test.ts` 5 passed，真实Hono/multipart，受控ffmpeg/WS双替身。
   - 请求abort后ffmpeg不kill，之后仍扣费、发WS、响应200。
   - 转码121秒仍pending无timeout。
   - stdin error返回502但不kill子进程。
   - 21MiB上传完整进入stdin无413。
   - quota已用完仍先转码再429。
   - 建议signal链路、输入/PCM输出限制、转码deadline、统一settle/cleanup。
8. VLM无取消、LLM无应用deadline（P2）
   - `audit-tests/proxy-audit.test.ts` 2 passed。
   - VLM abort后上游fetch signal undefined，仍返回200。
   - LLM mockprovider挂起5分钟，route仍pending且signal不aborted。
   - 建议统一取消/超时工具，SSE保留既定已响应计费语义。

## 代码证据，转交前端账号代理

builtinStt await getMedia后取当前session、builtinLlm.chatFetch、authedHttp.authedFetch、httpAuth.authedSelfFetch均缺ownerRevision/token快照验证。旧A的401可能刷新B并重放请求，尤其改密/注销属于危险的跨账号副作用。syncHttp已有相关防护但其并发同token刷新响应仍需独立验证。

## 已证伪风险

`account-media-race.ts`：慢body上传期间真实本地account/delete成功，再到达body。当前sync PUT在读取body后查账号，实际delete200、latePUT401、孤儿行0、孤儿文件false。媒体重构保留此校验。

## 命令

后端 Node24：`/Users/dcq/.nvm/versions/node/v24.18.0/bin/node node_modules/vitest/vitest.mjs run audit-tests/`
前端在 frontend 子目录同命令运行 `src/app/__tests__/syncEngine.test.ts -t 'audit'`。
`audit.ts` 已落本地数据，多次重跑应新建临时库或改userId（禁止复制生产数据库）。

所有mock为故障注入而非线上或真机验收。
