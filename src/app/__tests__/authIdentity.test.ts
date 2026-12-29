import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account, AuthSession } from '@/domain/account'

const account = (id: string): Account => ({ id, type: 'network', nickname: id, plan: 'free', createdAt: '2026-01-01' })
const session = (id: string, token = id): AuthSession => ({
  jwt: `header.${btoa(JSON.stringify({ sub: id }))}.signature`,
  refreshToken: token, expiresAt: '2099-01-01',
})
let identity: typeof import('../authIdentity')
beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  identity = await import('../authIdentity')
})
afterEach(() => vi.restoreAllMocks())

describe('atomic identity persistence', () => {
  it('keeps the complete old account/session pair if saving a new login fails', () => {
    const first = identity.commitLogin(account('a'), session('a'))
    const raw = localStorage.getItem(identity.IDENTITY_KEY)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    expect(() => identity.commitLogin(account('b'), session('b'))).toThrow('AUTH_STORAGE')
    expect(identity.getIdentity()).toEqual(first)
    expect(localStorage.getItem(identity.IDENTITY_KEY)).toBe(raw)
  })

  it('keeps the rotated token in memory even if every persistence operation fails', () => {
    const first = identity.commitLogin(account('a'), session('a'))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied') })
    const next = session('a', 'rotated')
    identity.rotateSession(first.id, 'a', next)
    expect(identity.getIdentity()).toMatchObject({ id: first.id, durable: false, session: next })
    expect(JSON.parse(localStorage.getItem(identity.IDENTITY_KEY)!).session.refreshToken).toBe('a')
    expect(identity.getIdentity().session?.refreshToken).toBe('rotated')
    identity.clearIdentity()
    expect(identity.getIdentity().session).toBeNull()
  })

  it('distinguishes same-account login from normal token rotation', () => {
    const first = identity.commitLogin(account('a'), session('a'))
    identity.rotateSession(first.id, 'a', session('a', 'rotated'))
    expect(identity.getIdentity().id).toBe(first.id)
    const relogin = identity.commitLogin(account('a'), session('a', 'new-family'))
    expect(relogin.id).not.toBe(first.id)
    expect(() => identity.rotateSession(first.id, 'rotated', session('a', 'late'))).toThrow('Session changed')
    expect(identity.getIdentity().session?.refreshToken).toBe('new-family')
  })

  it('does not let a duplicate older refresh overwrite a newer rotation', () => {
    const first = identity.commitLogin(account('a'), session('a'))
    identity.rotateSession(first.id, 'a', session('a', 'r2'))
    identity.rotateSession(first.id, 'r2', session('a', 'r3'))
    expect(identity.rotateSession(first.id, 'a', session('a', 'r2')).refreshToken).toBe('r3')
  })

  it('migrates matching legacy credentials atomically and removes obsolete keys', () => {
    localStorage.setItem('aiji:account', JSON.stringify(account('a')))
    localStorage.setItem('aiji:auth', JSON.stringify(session('a')))
    expect(identity.getIdentity()).toMatchObject({ account: account('a'), session: session('a'), durable: true })
    expect(localStorage.getItem('aiji:auth')).toBeNull()
    expect(JSON.parse(localStorage.getItem(identity.IDENTITY_KEY)!).account.id).toBe('a')
  })

  it('keeps the offline account but refuses legacy credentials belonging to another user', () => {
    localStorage.setItem('aiji:account', JSON.stringify(account('b')))
    localStorage.setItem('aiji:auth', JSON.stringify(session('a')))
    expect(identity.getIdentity()).toMatchObject({ account: account('b'), session: null })
    expect(() => identity.commitLogin(account('b'), session('a'))).toThrow('AUTH_RESPONSE')
  })

  it('never resurrects old credentials when an authoritative envelope is corrupt', () => {
    localStorage.setItem('aiji:account', JSON.stringify(account('a')))
    localStorage.setItem('aiji:auth', JSON.stringify(session('a')))
    localStorage.setItem(identity.IDENTITY_KEY, '{broken')
    expect(identity.getIdentity()).toMatchObject({ account: null, session: null })
  })

  it('clears credentials when switching to a guest identity', () => {
    identity.commitLogin(account('a'), session('a'))
    identity.setIdentityAccount({ ...account('guest'), type: 'guest', plan: 'guest' })
    expect(identity.getIdentity().session).toBeNull()
  })

  it('does not write credentials when a profile is changed', () => {
    identity.commitLogin(account('a'), session('a', 'r1'))
    const before = localStorage.getItem(identity.IDENTITY_KEY)
    identity.setIdentityAccount({ ...account('a'), nickname: 'updated' })
    expect(identity.getIdentity().account?.nickname).toBe('updated')
    expect(localStorage.getItem(identity.IDENTITY_KEY)).toBe(before)
  })

  it('keeps durable login credentials when only profile persistence fails', () => {
    identity.commitLogin(account('a'), session('a'))
    const before = localStorage.getItem(identity.IDENTITY_KEY)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    identity.setIdentityAccount({ ...account('a'), nickname: 'updated' })
    expect(identity.getIdentity().account?.nickname).toBe('updated')
    expect(localStorage.getItem(identity.IDENTITY_KEY)).toBe(before)
  })

  it('does not lose an unpersisted rotation to a queued older storage event', () => {
    const first = identity.commitLogin(account('a'), session('a', 'r1'))
    const old = localStorage.getItem(identity.IDENTITY_KEY)
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    identity.rotateSession(first.id, 'r1', session('a', 'r2'))
    write.mockRestore()
    window.dispatchEvent(new StorageEvent('storage', { key: identity.IDENTITY_KEY, oldValue: null, newValue: old, storageArea: localStorage }))
    expect(identity.getIdentity().session?.refreshToken).toBe('r2')
    expect(identity.getIdentity().durable).toBe(false)
  })

  it('accepts a different durable login while a refresh token is volatile', () => {
    const first = identity.commitLogin(account('a'), session('a', 'r1'))
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    identity.rotateSession(first.id, 'r1', session('a', 'r2'))
    write.mockRestore()
    const raw = JSON.stringify({ version: 1, id: 'other-tab-b', account: account('b'), session: session('b') })
    localStorage.setItem(identity.IDENTITY_KEY, raw)
    window.dispatchEvent(new StorageEvent('storage', { key: identity.IDENTITY_KEY, newValue: raw, storageArea: localStorage }))
    expect(identity.getIdentity()).toMatchObject({ account: account('b'), session: session('b'), durable: true })
  })
})
