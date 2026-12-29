import type { AuthSession } from '@/domain/account'
import { SessionExpiredError, NotNetworkError } from '@/ports'
import { getIdentity, replaceSession, rotateSession, sessionSubject } from '@/app/authIdentity'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'

export interface IdentityScope {
  identityId: string
  owner: string
  ownerRevision: number
}
export function captureIdentityScope(): IdentityScope {
  const identity = getIdentity()
  return { identityId: identity.id, owner: getCurrentOwner(), ownerRevision: getOwnerRevision() }
}
export function isIdentityCurrent(scope: IdentityScope): boolean {
  return getIdentity().id === scope.identityId && getOwnerRevision() === scope.ownerRevision && getCurrentOwner() === scope.owner
}
export function assertIdentityCurrent(scope: IdentityScope): void {
  if (!isIdentityCurrent(scope)) throw new DOMException('Account changed', 'AbortError')
}
export function captureAuthScope(): IdentityScope {
  const scope = captureIdentityScope()
  readSession(scope)
  return scope
}
function readSession(scope: IdentityScope): AuthSession {
  assertIdentityCurrent(scope)
  const identity = getIdentity()
  if (!identity.session) throw new SessionExpiredError()
  const subject = sessionSubject(identity.session)
  if (identity.account?.type === 'guest' || (subject && (subject !== scope.owner || subject !== identity.account?.id))) throw new SessionExpiredError()
  return identity.session
}

type Refresh = (token: string) => Promise<AuthSession>
const inflight = new Map<string, Promise<AuthSession>>()

/** A completed token rotation is saved even if one waiting request was aborted. */
export async function refreshForScope(scope: IdentityScope, refresh: Refresh): Promise<AuthSession> {
  const session = readSession(scope)
  const key = scope.identityId + ':' + session.refreshToken
  const existing = inflight.get(key)
  if (existing) return existing
  const pending = (async () => {
    try {
      const next = await refresh(session.refreshToken)
      assertIdentityCurrent(scope)
      return rotateSession(scope.identityId, session.refreshToken, next)
    } catch (error) {
      assertIdentityCurrent(scope)
      if (error instanceof SessionExpiredError) {
        // Another request may already have completed a newer rotation.
        if (getIdentity().session?.refreshToken !== session.refreshToken) return readSession(scope)
        replaceSession(null)
        throw new SessionExpiredError()
      }
      throw error
    }
  })().finally(() => { inflight.delete(key) })
  inflight.set(key, pending)
  return pending
}

export async function requestWithSession(options: {
  scope?: IdentityScope
  signal?: AbortSignal | null
  request: (jwt: string) => Promise<Response>
  refresh: Refresh
  isTokenExpired?: (response: Response) => Promise<boolean> | boolean
  retry?: boolean
}): Promise<Response> {
  const scope = options.scope ?? captureAuthScope()
  const check = () => { assertIdentityCurrent(scope); options.signal?.throwIfAborted() }
  const expired = options.isTokenExpired ?? ((response: Response) => response.status === 401)
  const send = async (session: AuthSession) => {
    check()
    let response: Response
    try { response = await options.request(session.jwt) } catch (error) {
      check()
      if ((error as { name?: string } | null)?.name === 'AbortError') throw error
      throw new NotNetworkError('网络不可用')
    }
    try { check() } catch (error) {
      void response.body?.cancel().catch(() => {})
      throw error
    }
    return response
  }
  const first = readSession(scope)
  let response = await send(first)
  let needsRefresh = await expired(response)
  check()
  if (!needsRefresh) return response
  if (options.retry === false) {
    if (readSession(scope).jwt === first.jwt) replaceSession(null)
    throw new SessionExpiredError()
  }
  let latest = readSession(scope)
  if (latest.jwt === first.jwt) latest = await refreshForScope(scope, options.refresh)
  check()
  response = await send(latest)
  needsRefresh = await expired(response)
  check()
  if (needsRefresh) {
    if (readSession(scope).jwt !== latest.jwt) throw new DOMException('Session rotated during retry', 'AbortError')
    replaceSession(null)
    throw new SessionExpiredError()
  }
  return response
}
