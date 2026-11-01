import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Quota } from '@/domain/quota'

// Mock di.quota.getQuota — 默认返回正常配额（未耗尽、resetAt 未来）。
const mocks = vi.hoisted(() => ({
  getQuota: vi.fn<() => Promise<Quota>>(),
}))

vi.mock('@/app/di', () => ({
  di: {
    quota: {
      getQuota: () => mocks.getQuota(),
    },
  },
}))

import { useQuotaStore } from '@/app/quotaStore'
import { useAccountStore } from '@/app/accountStore'
import { localSession } from '@/app/session'
import { SessionExpiredError } from '@/ports'

const futureIso = new Date(Date.now() + 86_400_000).toISOString()

const normalQuota: Quota = {
  llmUsed: 5,
  llmLimit: 20,
  sttUsedSec: 30,
  sttLimitSec: 120,
  aggUsed: 2,
  aggLimit: 5,
  resetAt: futureIso,
}

beforeEach(() => {
  localStorage.clear()
  mocks.getQuota.mockReset()
  // 重置 store 状态（zustand 没有 reset API，直接 set 初始值）
  useQuotaStore.setState({ quota: null, hydrated: false, exhausted: false })
  useAccountStore.setState({ session: null, sessionStale: false, sessionExpired: false })
})

describe('quotaStore', () => {
  it('hydrate() 后 quota 非 null 且 hydrated=true', async () => {
    mocks.getQuota.mockResolvedValue(normalQuota)
    await useQuotaStore.getState().hydrate()
    const s = useQuotaStore.getState()
    expect(s.quota).not.toBeNull()
    expect(s.hydrated).toBe(true)
  })

  it("consume('llm', 1) 乐观地 llmUsed +1", async () => {
    mocks.getQuota.mockResolvedValue(normalQuota)
    await useQuotaStore.getState().hydrate()
    expect(useQuotaStore.getState().quota!.llmUsed).toBe(5)
    useQuotaStore.getState().consume('llm', 1)
    expect(useQuotaStore.getState().quota!.llmUsed).toBe(6)
  })

  it('refresh() 当 resetAt 已过去时 used 全部归 0', async () => {
    const pastQuota: Quota = {
      llmUsed: 8,
      llmLimit: 20,
      sttUsedSec: 60,
      sttLimitSec: 120,
      aggUsed: 3,
      aggLimit: 5,
      resetAt: new Date(Date.now() - 86_400_000).toISOString(), // 过去
    }
    mocks.getQuota.mockResolvedValue(pastQuota)
    await useQuotaStore.getState().refresh()
    const q = useQuotaStore.getState().quota!
    expect(q.llmUsed).toBe(0)
    expect(q.sttUsedSec).toBe(0)
    expect(q.aggUsed).toBe(0)
  })

  it('used>=limit 时 exhausted=true', async () => {
    const exhaustedQuota: Quota = {
      llmUsed: 20,
      llmLimit: 20,
      sttUsedSec: 30,
      sttLimitSec: 120,
      aggUsed: 2,
      aggLimit: 5,
      resetAt: futureIso,
    }
    mocks.getQuota.mockResolvedValue(exhaustedQuota)
    await useQuotaStore.getState().refresh()
    expect(useQuotaStore.getState().exhausted).toBe(true)
  })

  it('limit=-1 (unlimited) 永不 exhausted', async () => {
    const unlimitedQuota: Quota = {
      llmUsed: 9999,
      llmLimit: -1,
      sttUsedSec: 9999,
      sttLimitSec: -1,
      aggUsed: 2,
      aggLimit: 5,
      resetAt: futureIso,
    }
    mocks.getQuota.mockResolvedValue(unlimitedQuota)
    await useQuotaStore.getState().refresh()
    expect(useQuotaStore.getState().exhausted).toBe(false)
  })

  it('hydrate() 幂等：第二次调用不再请求', async () => {
    mocks.getQuota.mockResolvedValue(normalQuota)
    await useQuotaStore.getState().hydrate()
    await useQuotaStore.getState().hydrate()
    expect(mocks.getQuota).toHaveBeenCalledTimes(1)
  })

  it('refresh() 会话确定性失效 → 同步 accountStore.sessionExpired（不再无限加载中）', async () => {
    const sess = { jwt: 'j', refreshToken: 'r', expiresAt: '2099' }
    localSession.set(sess)
    useAccountStore.setState({ session: sess, sessionExpired: false })
    mocks.getQuota.mockRejectedValueOnce(new SessionExpiredError())

    await useQuotaStore.getState().refresh()

    expect(useAccountStore.getState().session).toBeNull()
    expect(useAccountStore.getState().sessionExpired).toBe(true)
  })

  it('refresh() 无 session（logout 后的预期失败）→ 不把 sessionExpired 置 true', async () => {
    // logout 会先清 localSession 再触发 quota refresh；此时 SessionExpiredError 是预期静默失败，
    // 若误标 sessionExpired=true，登出后切游客会弹假的「登录已过期」。
    useAccountStore.setState({ session: null, sessionExpired: false })
    mocks.getQuota.mockRejectedValueOnce(new SessionExpiredError())

    await useQuotaStore.getState().refresh()

    const s = useAccountStore.getState()
    expect(s.session).toBeNull()
    expect(s.sessionExpired).toBe(false)
  })
})
