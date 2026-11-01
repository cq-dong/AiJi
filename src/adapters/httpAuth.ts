// HTTP AuthPort 适配器：对接后端 /api/auth/*。
// 单飞锁（inflightRefresh）：并发 401 共享一次 refresh，避免多请求各发一次 refresh
// 导致旧 token 被作废、下一次 401 链断（spec §4.13）。
// 错误契约：后端 body {error:'AUTH_<CODE>', message:'<中文>'} → 重组 Error('AUTH_<CODE>:<中文>')，
// 与 mockAuth 抛错格式一致，login/index.tsx startsWith('AUTH_409') 命中。
import type { AuthPort } from '@/ports'
import { SessionExpiredError, NotNetworkError } from '@/ports'
import type { Account, AuthSession } from '@/domain/account'
import { localSession } from '@/app/session'

const BASE = import.meta.env.VITE_AIJI_BACKEND_BASE ?? ''

function parseAuthError(body: unknown, status: number): Error {
  if (typeof body === 'object' && body && 'error' in body) {
    const e = body as { error?: string; message?: string }
    if (e.error && e.message) return new Error(`${e.error}:${e.message}`)
  }
  if (status === 401) return new SessionExpiredError('AUTH_401:登录已过期')
  return new Error(`AUTH_${status}:未知错误`)
}

async function parseBody(res: Response): Promise<unknown> {
  const ct = res.headers.get('content-type') ?? ''
  if (ct.includes('application/json')) return res.json().catch(() => null)
  return res.text().catch(() => '')
}

// 单飞锁：refresh 期间并发调用共享同一 promise。
let inflightRefresh: Promise<AuthSession> | null = null

// 后端有两类 401 都叫 AUTH_401，只能靠 message 区分：
//  - authMiddleware：未登录 / 登录已过期（token 失效 → 应 refresh 重试）
//  - 业务校验：旧密码错误 / 密码错误 / 账号不存在（应原样透传给用户，不能登出）
// 若见 401 就 refresh+重试，改密/注销输错密码会被误判成会话失效并清 session（回归）。
// 解析失败时按非 token 失效处理：宁可少一次刷新，也不能错误登出用户。
const TOKEN_401_MESSAGES = new Set(['未登录', '登录已过期'])

async function isTokenExpiry401(res: Response): Promise<boolean> {
  if (res.status !== 401) return false
  try {
    const body = (await res.clone().json()) as { message?: unknown } | null
    return typeof body?.message === 'string' && TOKEN_401_MESSAGES.has(body.message)
  } catch {
    return false
  }
}

// 本模块内部的鉴权 fetch（change-password / delete-account 用）：token 失效 401 → refresh
// 重试一次。不能复用 adapters/authedHttp——它反向依赖本模块的 refresh，互成环；故本地维护同型逻辑。
async function authedSelfFetch(path: string, init: RequestInit): Promise<Response> {
  const session = localSession.get()
  if (!session) throw new SessionExpiredError()
  const doFetch = async (jwt: string): Promise<Response> => {
    try {
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${jwt}`)
      return await fetch(`${BASE}${path}`, { ...init, headers })
    } catch (e) {
      if ((e as { name?: string } | null)?.name === 'AbortError') throw e
      throw new NotNetworkError('网络不可用')
    }
  }
  let res = await doFetch(session.jwt)
  if (res.status !== 401) return res
  // 业务 401（旧密码错误等）原样返回，交给调用方透传 message——绝不 refresh/清 session。
  if (!(await isTokenExpiry401(res))) return res
  let next
  try {
    next = await httpAuth.refresh()
    localSession.set(next)
  } catch (e) {
    // 确定性失效 → 清 session + 统一默认文案（'AUTH_401:' 前缀会被 localizeError
    // 映射成登录语境的「邮箱或密码错误」）；网络/服务端抖动保留会话原样抛。
    if (e instanceof SessionExpiredError) {
      localSession.clear()
      throw new SessionExpiredError()
    }
    throw e
  }
  res = await doFetch(next.jwt)
  // 重试后仍 token 失效 → 会话确实不可用；若这次是业务 401（如刷新后发现的密码错误），
  // 同样原样返回，保留会话。
  if (await isTokenExpiry401(res)) {
    localSession.clear()
    throw new SessionExpiredError()
  }
  return res
}

export const httpAuth: AuthPort = {
  async register(email, password) {
    let res: Response
    try {
      res = await fetch(`${BASE}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
    } catch {
      throw new NotNetworkError('网络不可用')
    }
    const body = await parseBody(res)
    if (!res.ok) throw parseAuthError(body, res.status)
    return body as { account: Account; session: AuthSession }
  },

  async login(email, password) {
    let res: Response
    try {
      res = await fetch(`${BASE}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
    } catch {
      throw new NotNetworkError('网络不可用')
    }
    const body = await parseBody(res)
    if (!res.ok) throw parseAuthError(body, res.status)
    return body as { account: Account; session: AuthSession }
  },

  async refresh() {
    // 单飞：并发 401 共享一次 refresh。
    if (inflightRefresh) return inflightRefresh
    inflightRefresh = (async () => {
      const cur = localSession.get()
      if (!cur?.refreshToken) throw new SessionExpiredError('AUTH_401:无 refresh token')
      let res: Response
      try {
        res = await fetch(`${BASE}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: cur.refreshToken }),
        })
      } catch {
        throw new NotNetworkError('网络不可用')
      }
      const body = await parseBody(res)
      // refresh 401 = 会话确定性失效（token 被作废/过期/重放踢出），必须抛 SessionExpiredError——
      // parseAuthError 会裹成普通 Error，hydrate 误判为网络抖动（sessionStale）导致
      // 设置页额度行无限「加载中」、无重登引导（2026-08-07 实锤：兑换后一周 token 被重放
      // 检测作废，用户只见「内置 key 加载中」+ AI 全失败）。
      if (!res.ok) {
        if (res.status === 401) throw new SessionExpiredError('AUTH_401:登录已过期')
        throw parseAuthError(body, res.status)
      }
      // 后端返 {account, session}；AuthPort.refresh 契约只返 session。
      const data = body as { account: Account; session: AuthSession }
      return data.session
    })().finally(() => {
      inflightRefresh = null
    })
    return inflightRefresh
  },

  async changePassword(oldPassword, newPassword) {
    const res = await authedSelfFetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword, newPassword }),
    })
    const body = await parseBody(res)
    if (!res.ok) {
      // 后端 message 已是面向用户的中文（'旧密码错误'/'密码错误'）；走 AUTH_ code 映射会被
      // error.AUTH_401='邮箱或密码错误' 顶包（登录语境串，与本场景不符）→ 直透 message。
      throw new Error((body as { message?: string } | null)?.message ?? `HTTP ${res.status}`)
    }
  },

  async deleteAccount(password) {
    const res = await authedSelfFetch('/api/account/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    })
    const body = await parseBody(res)
    if (!res.ok) {
      // 后端 message 已是面向用户的中文（'旧密码错误'/'密码错误'）；走 AUTH_ code 映射会被
      // error.AUTH_401='邮箱或密码错误' 顶包（登录语境串，与本场景不符）→ 直透 message。
      throw new Error((body as { message?: string } | null)?.message ?? `HTTP ${res.status}`)
    }
  },

  async logout() {
    const cur = localSession.get()
    try {
      await fetch(`${BASE}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: cur?.refreshToken ?? '' }),
      })
    } catch {
      // 静默：本地已清 session，网络失败不阻塞登出。
    }
  },
}
