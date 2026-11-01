import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { SessionExpiredError, NotNetworkError } from '@/ports'
import { localSession } from '@/app/session'
import { httpAuth } from '@/adapters/httpAuth'

// 覆盖 changePassword/deleteAccount 的 authedSelfFetch（不走 authedHttp，避免循环依赖）。
// 关键回归：后端 authMiddleware 与业务校验都用 401 AUTH_401，只有 message 不同——
// 改密/注销输错密码（'旧密码错误'/'密码错误'）不能被当作会话失效而登出。
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function authHeader(init: RequestInit | undefined): string | null {
  return new Headers(init?.headers).get('Authorization')
}

function setSession(jwt = 'oldjwt') {
  localSession.set({ jwt, refreshToken: 'r', expiresAt: '2099' })
}

let refreshSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  refreshSpy = vi.spyOn(httpAuth, 'refresh')
})

afterEach(() => {
  refreshSpy.mockRestore()
})

describe('httpAuth.authedSelfFetch（改密/注销）', () => {
  it('业务 401「旧密码错误」→ 不 refresh、不登出、原样透传 message', async () => {
    setSession('jwt-valid')
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(401, { error: 'AUTH_401', message: '旧密码错误' }),
    )
    globalThis.fetch = fetchMock as never

    await expect(httpAuth.changePassword('wrong', 'newpassword1')).rejects.toThrow('旧密码错误')

    expect(refreshSpy).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // 会话必须保留——否则 UI 误显「登录已过期，请重新登录」且用户被静默登出。
    expect(localSession.get()?.jwt).toBe('jwt-valid')
  })

  it('token 失效 401「登录已过期」→ refresh → 新 JWT 重试一次', async () => {
    setSession('jwt-old')
    refreshSpy.mockResolvedValueOnce({ jwt: 'jwt-new', refreshToken: 'r2', expiresAt: '2099' })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(401, { error: 'AUTH_401', message: '登录已过期' }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }))
    globalThis.fetch = fetchMock as never

    await httpAuth.changePassword('oldpassword1', 'newpassword1')

    expect(refreshSpy).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(authHeader(fetchMock.mock.calls[0][1])).toBe('Bearer jwt-old')
    expect(authHeader(fetchMock.mock.calls[1][1])).toBe('Bearer jwt-new')
    expect(localSession.get()?.jwt).toBe('jwt-new')
  })

  it('刷新后仍 token 失效 → 清 session + SessionExpiredError（默认文案）', async () => {
    setSession()
    refreshSpy.mockRejectedValueOnce(new SessionExpiredError('AUTH_401:登录已过期'))
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonResponse(401, { error: 'AUTH_401', message: '登录已过期' })) as never

    const err = await httpAuth.deleteAccount('pw').catch((e) => e)

    expect(err).toBeInstanceOf(SessionExpiredError)
    // 不能漏 'AUTH_401:' 前缀给 localizeError（会被映射成「邮箱或密码错误」）。
    expect(err.message).toBe('登录已过期，请重新登录')
    expect(localSession.get()).toBeNull()
  })

  it('刷新成功后重试返回业务 401 → 保留会话、透传 message（不二次登出）', async () => {
    setSession('jwt-old')
    refreshSpy.mockResolvedValueOnce({ jwt: 'jwt-new', refreshToken: 'r2', expiresAt: '2099' })
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(401, { error: 'AUTH_401', message: '登录已过期' }))
      .mockResolvedValueOnce(jsonResponse(401, { error: 'AUTH_401', message: '密码错误' }))
    globalThis.fetch = fetchMock as never

    await expect(httpAuth.deleteAccount('wrong')).rejects.toThrow('密码错误')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(localSession.get()?.jwt).toBe('jwt-new')
  })

  it('refresh 网络失败 → 保留 session，原样抛 NotNetworkError', async () => {
    setSession('jwt-valid')
    refreshSpy.mockRejectedValueOnce(new NotNetworkError('网络不可用'))
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonResponse(401, { error: 'AUTH_401', message: '登录已过期' })) as never

    await expect(httpAuth.changePassword('oldpassword1', 'newpassword1')).rejects.toBeInstanceOf(
      NotNetworkError,
    )
    expect(localSession.get()?.jwt).toBe('jwt-valid')
  })
})
