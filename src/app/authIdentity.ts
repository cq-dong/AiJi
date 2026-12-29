import type { Account, AuthSession } from '@/domain/account'

/** Account and credentials are committed in one localStorage operation. */
export const IDENTITY_KEY = 'aiji:identity:v1'
const PROFILE_PREFIX = 'aiji:identity-profile:'
interface Identity {
  version: 1
  id: string
  account: Account | null
  session: AuthSession | null
  rotation?: number
}
export interface IdentitySnapshot extends Identity { durable: boolean }
let memory: IdentitySnapshot | undefined
let lastRaw: string | null | undefined
let volatileSession = false
type IdentityListener = (snapshot: IdentitySnapshot, previous: IdentitySnapshot | undefined, source: 'local' | 'external') => void
const listeners = new Set<IdentityListener>()

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function isAuthSession(value: unknown): value is AuthSession {
  return record(value) && typeof value.jwt === 'string' && !!value.jwt
    && typeof value.refreshToken === 'string' && !!value.refreshToken
    && typeof value.expiresAt === 'string' && Number.isFinite(Date.parse(value.expiresAt))
}
export function isAccount(value: unknown): value is Account {
  return record(value) && typeof value.id === 'string' && !!value.id
    && (value.type === 'network' || value.type === 'guest')
    && typeof value.nickname === 'string' && typeof value.createdAt === 'string'
    && ['guest', 'free', 'paid'].includes(String(value.plan))
}

/** Consistency check only. The API, not the browser, verifies JWT signatures. */
export function sessionSubject(session: AuthSession): string | undefined {
  try {
    const payload = JSON.parse(atob(session.jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as unknown
    return record(payload) && typeof payload.sub === 'string' ? payload.sub : undefined
  } catch { return undefined }
}

function matches(account: Account | null, session: AuthSession | null): boolean {
  if (!session) return true
  if (account?.type === 'guest') return false
  const subject = sessionSubject(session)
  return !subject || subject === account?.id
}
function empty(): Identity {
  return { version: 1, id: crypto.randomUUID(), account: null, session: null }
}
function parse(raw: string | null): unknown {
  try { return raw ? JSON.parse(raw) : null } catch { return null }
}
function publish(identity: Identity, durable: boolean, source: 'local' | 'external' = 'local'): IdentitySnapshot {
  const previous = memory
  memory = { ...identity, durable }
  for (const listener of listeners) {
    try { listener(memory, previous, source) } catch (error) { console.error('[identity] subscriber failed', error) }
  }
  return memory
}
function removeLegacy(): void {
  try { localStorage.removeItem('aiji:account'); localStorage.removeItem('aiji:auth') } catch { /* envelope remains authoritative */ }
}

export function getIdentity(): IdentitySnapshot {
  // A failed refresh write must never resurrect the spent disk token.
  if (memory && volatileSession) return memory
  let raw: string | null
  try { raw = localStorage.getItem(IDENTITY_KEY) } catch {
    return memory ?? publish(empty(), false)
  }
  if (memory && raw === lastRaw) return memory
  const source = memory ? 'external' : 'local'
  lastRaw = raw
  const value = parse(raw)
  if (raw !== null) {
    // Corrupt envelopes never fall back to credentials from an older login.
    if (!record(value) || value.version !== 1 || typeof value.id !== 'string') return publish(empty(), true, source)
    const account = isAccount(value.account) ? value.account : null
    let session = isAuthSession(value.session) ? value.session : null
    if (!matches(account, session)) session = null
    let profile = account
    try {
      const savedProfile = parse(localStorage.getItem(PROFILE_PREFIX + value.id))
      if (isAccount(savedProfile) && savedProfile.id === account?.id && savedProfile.type === account.type) profile = savedProfile
    } catch { /* base profile remains available */ }
    return publish({ version: 1, id: value.id, account: profile, session, rotation: typeof value.rotation === 'number' ? value.rotation : 0 }, true, source)
  }
  let account: Account | null = null
  let session: AuthSession | null = null
  try {
    const oldAccount = parse(localStorage.getItem('aiji:account'))
    const oldSession = parse(localStorage.getItem('aiji:auth'))
    account = isAccount(oldAccount) ? oldAccount : null
    session = isAuthSession(oldSession) ? oldSession : null
    if (!matches(account, session)) session = null
  } catch { /* unavailable storage has no usable legacy pair */ }
  const identity = { ...empty(), account, session }
  if (account || session) {
    try {
      lastRaw = JSON.stringify(identity)
      localStorage.setItem(IDENTITY_KEY, lastRaw)
      removeLegacy()
    } catch { return publish(identity, false, source) }
  }
  return publish(identity, true, source)
}

function commit(identity: Identity, requireDurable = false, removeStaleOnFailure = false): IdentitySnapshot {
  const raw = JSON.stringify(identity)
  try {
    localStorage.setItem(IDENTITY_KEY, raw)
    lastRaw = raw
    volatileSession = false
    removeLegacy()
    return publish(identity, true)
  } catch {
    if (requireDurable) throw new Error('AUTH_STORAGE:无法保存登录状态，请检查存储空间后重试')
    // Refresh already rotated remotely: keep next in memory, remove stale disk
    // credentials where possible. A new login may be required after a restart.
    if (removeStaleOnFailure) {
      volatileSession = true
      try { localStorage.removeItem(IDENTITY_KEY); removeLegacy(); lastRaw = null } catch { /* read/write denied */ }
    }
    return publish(identity, false)
  }
}

export function commitLogin(account: Account, session: AuthSession): IdentitySnapshot {
  if (!isAccount(account) || !isAuthSession(session) || !matches(account, session)) throw new Error('AUTH_RESPONSE:登录响应无效')
  return commit({ ...empty(), account, session }, true)
}
export function setIdentityAccount(account: Account | null): void {
  const current = getIdentity()
  const same = current.account?.id === account?.id && current.account?.type === account?.type
  if (same && account) {
    // Profile writes never carry credentials. A late nickname/plan write in
    // another tab cannot restore a spent refresh token or overwrite a login.
    let durable = current.durable
    try { localStorage.setItem(PROFILE_PREFIX + current.id, JSON.stringify(account)) } catch { durable = false }
    if (getIdentity().id === current.id) publish({ ...current, account }, durable)
    return
  }
  commit({ version: 1, id: same ? current.id : crypto.randomUUID(), account,
    session: same && matches(account, current.session) ? current.session : null }, false, !same)
}
/** Explicit replacement is a new login family, even for the same account. */
export function replaceSession(session: AuthSession | null): void {
  const current = getIdentity()
  if (session && (!isAuthSession(session) || !matches(current.account, session))) throw new Error('AUTH_RESPONSE:会话身份不一致')
  commit({ version: 1, id: crypto.randomUUID(), account: current.account, session }, false, session === null)
}
export function rotateSession(identityId: string, token: string, next: AuthSession): AuthSession {
  const current = getIdentity()
  if (current.id !== identityId || !current.session) throw new DOMException('Session changed', 'AbortError')
  if (!isAuthSession(next) || !matches(current.account, next)) throw new Error('AUTH_RESPONSE:刷新响应无效')
  if (current.session.refreshToken !== token) return current.session
  commit({ version: 1, id: current.id, account: current.account, session: next, rotation: (current.rotation ?? 0) + 1 }, false, true)
  return next
}
export function clearIdentity(): void { commit(empty(), false, true) }
export function onIdentityChange(listener: IdentityListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

if (typeof window !== 'undefined') window.addEventListener('storage', (event) => {
  if (event.key !== IDENTITY_KEY && event.key !== null && event.key !== PROFILE_PREFIX + memory?.id) return
  if (event.storageArea && event.storageArea !== localStorage) return
  if (memory && volatileSession) {
    // A queued old rotation event must not destroy the only unpersisted new
    // token. Accept a different durable login, or a strictly newer rotation.
    let latest: unknown
    try { latest = parse(localStorage.getItem(IDENTITY_KEY)) } catch { return }
    if (!record(latest) || typeof latest.id !== 'string') return
    if (latest.id === memory.id && (typeof latest.rotation !== 'number' || latest.rotation <= (memory.rotation ?? 0))) return
  }
  volatileSession = false
  lastRaw = undefined
  getIdentity()
})
