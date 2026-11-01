// 统一鉴权 fetch（http 模式）：自动附带 JWT；401 → refresh 单飞锁 → 重试一次；
// refresh 失败 / 重试仍 401 → 清本地 session + 抛 SessionExpiredError。
// 与 builtinLlm.chatFetch / builtinStt / syncHttp.authedFetch 同型。
//
// 为什么需要：access token 默认 15min（server/.env.example JWT_TTL_SECONDS=900），
// 而 accountStore.hydrate 只在启动时 refresh 一次。App 常驻 >15min 后再调任何
// 「只带 JWT、不带刷新重试」的端点都会直接吃 401『登录已过期』——兑换码/升级/配额
// 就属于这类端点（2026-11-01 实锤：输入兑换码显示登录已过期）。
import { NotNetworkError, SessionExpiredError } from '@/ports'
import { localSession } from '@/app/session'
import { httpAuth } from '@/adapters/httpAuth'

const BASE = import.meta.env.VITE_AIJI_BACKEND_BASE ?? ''

function withAuth(headers: HeadersInit | undefined, jwt: string): Headers {
  // 用 Headers 归一化：调用方传普通对象/Headers 实例/数组都不会丢 Content-Type。
  const h = new Headers(headers)
  h.set('Authorization', `Bearer ${jwt}`)
  return h
}

async function doFetch(path: string, init: RequestInit, jwt: string): Promise<Response> {
  try {
    return await fetch(`${BASE}${path}`, { ...init, headers: withAuth(init.headers, jwt) })
  } catch (e) {
    // 主动中止（AbortError）不应伪装成网络不可用，保持原样向上抛。
    // 按 name 判定而非 instanceof DOMException：部分环境 abort 抛普通 Error / 跨 realm。
    if ((e as { name?: string } | null)?.name === 'AbortError') throw e
    throw new NotNetworkError('网络不可用')
  }
}

export async function authedFetch(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const session = localSession.get()
  if (!session) throw new SessionExpiredError()
  const res = await doFetch(path, init, session.jwt)
  if (res.status !== 401) return res
  if (!retry) {
    localSession.clear()
    throw new SessionExpiredError()
  }
  let next
  try {
    next = await httpAuth.refresh()
    localSession.set(next)
  } catch (e) {
    // 仅确定性失效（refresh 401）才清 session；网络/服务端抖动保留本地会话，
    // 与 accountStore.hydrate 的 sessionStale（可自愈）而非 sessionExpired 分型一致。
    if (e instanceof SessionExpiredError) {
      localSession.clear()
      // 重新抛默认文案：httpAuth.refresh 抛的是 'AUTH_401:登录已过期'，带前缀会被
      // localizeError 映射成登录语境的 error.AUTH_401='邮箱或密码错误'（误导）。
      throw new SessionExpiredError()
    }
    throw e
  }
  return authedFetch(path, init, false)
}
