import { describe, it, expect, beforeEach, vi } from 'vitest'
import { localSession } from '@/app/session'
import { SessionExpiredError } from '@/ports'

const { refreshFn } = vi.hoisted(() => ({
  refreshFn: vi.fn(async () => ({ jwt: 'newjwt', refreshToken: 'r2', expiresAt: '2099' })),
}))

vi.mock('@/adapters/httpAuth', () => ({ httpAuth: { refresh: refreshFn } }))

import { httpPlan } from '@/adapters/httpPlan'

const paidAccount = {
  id: 'u1', type: 'network' as const, nickname: 'n', email: 'a@b.com',
  plan: 'paid' as const, createdAt: '2026-11-01T00:00:00.000Z',
  paidPlanId: 'monthly' as const, paidExpiresAt: '2026-12-01T00:00:00.000Z',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  localStorage.clear()
  refreshFn.mockReset()
  refreshFn.mockResolvedValue({ jwt: 'newjwt', refreshToken: 'r2', expiresAt: '2099' })
})

describe('httpPlan.redeem', () => {
  it('JWT 过期 401 → refresh → 用新 JWT 重试成功（兑换码核心回归）', async () => {
    localSession.set({ jwt: 'expiredjwt', refreshToken: 'r', expiresAt: '2026-11-01T00:00:00.000Z' })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ error: 'AUTH_401', message: '登录已过期' }, 401))
      .mockResolvedValueOnce(json({ account: paidAccount }))
    globalThis.fetch = fetchMock as never

    const r = await httpPlan.redeem('AIJI-AAAA-BBBB-CCCC')

    expect(r.account.plan).toBe('paid')
    expect(refreshFn).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryInit = fetchMock.mock.calls[1][1] as RequestInit
    expect(new Headers(retryInit.headers).get('Authorization')).toBe('Bearer newjwt')
    expect(retryInit).toMatchObject({ method: 'POST', body: JSON.stringify({ code: 'AIJI-AAAA-BBBB-CCCC' }) })
  })

  it('refresh 也失效 → 抛 SessionExpiredError（不再显示后端原文后静默）', async () => {
    localSession.set({ jwt: 'expiredjwt', refreshToken: 'r', expiresAt: '2026-11-01T00:00:00.000Z' })
    refreshFn.mockRejectedValueOnce(new SessionExpiredError('AUTH_401:登录已过期'))
    globalThis.fetch = vi.fn(async () => json({ error: 'AUTH_401', message: '登录已过期' }, 401)) as never

    await expect(httpPlan.redeem('AIJI-AAAA-BBBB-CCCC')).rejects.toBeInstanceOf(SessionExpiredError)
    expect(localSession.get()).toBeNull()
  })

  it('业务错误（码无效）直透后端中文 message', async () => {
    localSession.set({ jwt: 'jwt', refreshToken: 'r', expiresAt: '2099' })
    globalThis.fetch = vi.fn(async () => json({ error: 'AUTH_404', message: '兑换码无效或已过期' }, 404)) as never

    await expect(httpPlan.redeem('AIJI-BAD')).rejects.toThrow('兑换码无效或已过期')
    expect(refreshFn).not.toHaveBeenCalled()
  })
})
