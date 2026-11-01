import { describe, it, expect, beforeEach, vi } from 'vitest'
import { SessionExpiredError, NotNetworkError } from '@/ports'
import { localSession } from '@/app/session'

const { refreshFn } = vi.hoisted(() => ({
  refreshFn: vi.fn(async () => ({ jwt: 'newjwt', refreshToken: 'r2', expiresAt: '2099' })),
}))

vi.mock('@/adapters/httpAuth', () => ({ httpAuth: { refresh: refreshFn } }))

import { authedFetch } from '@/adapters/authedHttp'

function setSession(jwt = 'oldjwt') {
  localSession.set({ jwt, refreshToken: 'r', expiresAt: '2099' })
}

function authHeader(init: RequestInit | undefined): string | null {
  return new Headers(init?.headers).get('Authorization')
}

beforeEach(() => {
  localStorage.clear()
  refreshFn.mockReset()
  refreshFn.mockResolvedValue({ jwt: 'newjwt', refreshToken: 'r2', expiresAt: '2099' })
})

describe('authedFetch', () => {
  it('401 → refresh → 用新 JWT 重试一次', async () => {
    setSession('oldjwt')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }))
    globalThis.fetch = fetchMock as never

    const body = JSON.stringify({ code: 'AIJI-AAAA-BBBB-CCCC' })
    const res = await authedFetch('/api/plan/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })

    expect(res.status).toBe(200)
    expect(refreshFn).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(authHeader(fetchMock.mock.calls[0][1])).toBe('Bearer oldjwt')
    expect(authHeader(fetchMock.mock.calls[1][1])).toBe('Bearer newjwt')
    // 重试必须完整复用 method/body/Content-Type（丢 body 会变成 400「请输入兑换码」）。
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'POST', body })
    expect(new Headers(fetchMock.mock.calls[1][1].headers).get('Content-Type')).toBe('application/json')
    expect(localSession.get()?.jwt).toBe('newjwt')
  })

  it('refresh 确定性失效（401）→ 清 session + SessionExpiredError，且不重试', async () => {
    setSession()
    refreshFn.mockRejectedValueOnce(new SessionExpiredError('AUTH_401:登录已过期'))
    globalThis.fetch = vi.fn(async () => new Response('', { status: 401 })) as never

    const err = await authedFetch('/api/plan/redeem').catch((e) => e)
    expect(err).toBeInstanceOf(SessionExpiredError)
    // 不能把 'AUTH_401:...' 前缀漏给 localizeError（会被映射成「邮箱或密码错误」）。
    expect(err.message).toBe('登录已过期，请重新登录')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(localSession.get()).toBeNull()
  })

  it('refresh 网络失败 → 保留 session，原样抛 NotNetworkError', async () => {
    setSession()
    refreshFn.mockRejectedValueOnce(new NotNetworkError('网络不可用'))
    globalThis.fetch = vi.fn(async () => new Response('', { status: 401 })) as never

    await expect(authedFetch('/api/plan/redeem')).rejects.toBeInstanceOf(NotNetworkError)
    expect(localSession.get()?.jwt).toBe('oldjwt')
  })

  it('refresh 后仍 401 → 清 session + SessionExpiredError（不再循环 refresh）', async () => {
    setSession()
    globalThis.fetch = vi.fn(async () => new Response('', { status: 401 })) as never

    await expect(authedFetch('/api/plan/redeem')).rejects.toBeInstanceOf(SessionExpiredError)
    expect(refreshFn).toHaveBeenCalledTimes(1)
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    expect(localSession.get()).toBeNull()
  })

  it('无 session → SessionExpiredError，不发请求', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock as never

    await expect(authedFetch('/api/plan/redeem')).rejects.toBeInstanceOf(SessionExpiredError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('网络失败 → NotNetworkError', async () => {
    setSession()
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') }) as never

    await expect(authedFetch('/api/plan/redeem')).rejects.toBeInstanceOf(NotNetworkError)
  })

  it('AbortError 原样透传（不伪装成网络错误）', async () => {
    setSession()
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
    globalThis.fetch = vi.fn(async () => { throw abort }) as never

    await expect(authedFetch('/api/plan/redeem')).rejects.toBe(abort)
  })
})
