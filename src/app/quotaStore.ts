import { create } from 'zustand'
import type { Quota } from '@/domain/quota'
import { di } from './di'
import { localSession } from './session'
import { captureIdentityScope, isIdentityCurrent } from '@/adapters/sessionRequest'
import { markSessionExpired, registerQuotaReset } from './accountStore'

type ConsumeType = 'llm' | 'stt' | 'agg'

interface QuotaState {
  quota: Quota | null
  hydrated: boolean
  exhausted: boolean
  hydrate: () => Promise<void>
  refresh: () => Promise<void>
  consume: (type: ConsumeType, amount: number) => void
  // 账号切换（login/register/bindNetwork/logout）时由 accountStore 触发：清旧账号内存态
  // 配额快照，避免新账号看到旧账号「今日 LLM 4 次」。reset 只清内存态，refresh 随后拉新账号
  // 配额；logout 时无 session → refresh 静默失败 → quota 保持 null → UI 显 skeleton（正确）。
  reset: () => void
}

function isExhausted(q: Quota): boolean {
  return (
    (q.llmLimit >= 0 && q.llmUsed >= q.llmLimit) ||
    (q.sttLimitSec >= 0 && q.sttUsedSec >= q.sttLimitSec)
  )
}

export const useQuotaStore = create<QuotaState>((set, get) => ({
  quota: null,
  hydrated: false,
  exhausted: false,
  hydrate: async () => {
    if (get().hydrated) return
    const scope = captureIdentityScope()
    await get().refresh()
    if (isIdentityCurrent(scope)) set({ hydrated: true })
  },
  refresh: async () => {
    // 请求发起时是否存在会话：无 session 的 getQuota 必然抛 SessionExpiredError，但那是
    // logout 后的预期静默失败（quota 保持 null → skeleton），不能反手把 sessionExpired 置 true
    // ——否则登出后切游客会误弹「登录已过期」。真实过期时请求前本地有 session，仍会同步失效态。
    const scope = captureIdentityScope()
    const hadSession = localSession.get() !== null
    try {
      const q = await di.quota.getQuota()
      if (!isIdentityCurrent(scope)) return
      const resetPassed = new Date(q.resetAt).getTime() < Date.now()
      const fixed: Quota = resetPassed
        ? { ...q, llmUsed: 0, sttUsedSec: 0, aggUsed: 0 }
        : q
      set({ quota: fixed, exhausted: isExhausted(fixed) })
    } catch (e) {
      // 会话确定性失效要同步 accountStore，否则 UI 无限「加载中」且无重登 CTA。
      // 其余错误（网络抖动等）保持静默：UI 显 skeleton（quota=null）。
      if (hadSession) markSessionExpired(e, scope)
    }
  },
  consume: (type, amount) => {
    const cur = get().quota
    if (!cur) return
    const next: Quota =
      type === 'llm'
        ? { ...cur, llmUsed: cur.llmUsed + amount }
        : type === 'stt'
          ? { ...cur, sttUsedSec: cur.sttUsedSec + amount }
          : { ...cur, aggUsed: cur.aggUsed + amount }
    set({ quota: next, exhausted: isExhausted(next) })
  },
  reset: () => {
    // 清内存态配额快照 + hydrated 守卫，使 refresh 必走网络拉新账号配额（不再被守卫跳过）。
    set({ quota: null, hydrated: false, exhausted: false })
  },
}))

// 账号切换时 accountStore 调本回调：reset 内存态 → refresh 拉新账号配额。
// 与 store.ts 模块尾 registerStoreRehydrate 同槽模式（accountStore 持可变槽，避免反向 import 成环）。
// logout 场景 refresh 会因无 session 静默失败（catch 内不 set）→ quota 保持 null → UI skeleton。
registerQuotaReset(async () => {
  useQuotaStore.getState().reset()
  await useQuotaStore.getState().refresh()
})
