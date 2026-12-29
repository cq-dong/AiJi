import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localSession } from '@/app/session'
import { setCurrentOwner } from '@/app/currentOwner'
import { NotNetworkError, SessionExpiredError } from '@/ports'
import { requestWithSession } from '../sessionRequest'
import type { AuthSession } from '@/domain/account'

const session = (token: string): AuthSession => ({ jwt: token, refreshToken: token, expiresAt: '2099-01-01' })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
beforeEach(() => {
  localStorage.clear()
  setCurrentOwner('local')
  localSession.set(session('a'))
})

describe('authenticated operation identity', () => {
  it.each([200, 401])('rejects stale %s responses before replay or consumption', async (status) => {
    const response = deferred<Response>()
    const request = vi.fn(() => response.promise)
    const refresh = vi.fn()
    const work = requestWithSession({ request, refresh }).catch((error: unknown) => error)
    localSession.set(session('b'))
    response.resolve(new Response('old content', { status }))
    expect(await work).toMatchObject({ name: 'AbortError' })
    expect(refresh).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledOnce()
    expect(localSession.get()?.jwt).toBe('b')
  })

  it.each(['resolve', 'reject'])('ignores a stale refresh %s after same-account login', async (outcome) => {
    const rotated = deferred<AuthSession>()
    const refresh = vi.fn(() => rotated.promise)
    const request = vi.fn(async () => new Response('', { status: 401 }))
    const work = requestWithSession({ request, refresh }).catch((error: unknown) => error)
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    localSession.set(session('new-login'))
    if (outcome === 'resolve') rotated.resolve(session('old-rotation'))
    else rotated.reject(new SessionExpiredError())
    expect(await work).toMatchObject({ name: 'AbortError' })
    expect(localSession.get()?.jwt).toBe('new-login')
    expect(request).toHaveBeenCalledOnce()
  })

  it('shares one refresh across concurrent services without cancelling sibling requests', async () => {
    const rotated = deferred<AuthSession>()
    const refresh = vi.fn(() => rotated.promise)
    const requests = Array.from({ length: 4 }, () => vi.fn(async (jwt: string) =>
      new Response('', { status: jwt === 'a' ? 401 : 200 })))
    const work = Promise.all(requests.map((request) => requestWithSession({ request, refresh })))
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    rotated.resolve(session('a-rotated'))
    expect((await work).every((response) => response.ok)).toBe(true)
    expect(refresh).toHaveBeenCalledWith('a')
    expect(refresh).toHaveBeenCalledOnce()
    for (const request of requests) {
      expect(request).toHaveBeenCalledTimes(2)
      expect(request).toHaveBeenLastCalledWith('a-rotated')
    }
  })

  it('saves a successful rotation even if its waiting request is cancelled', async () => {
    const rotated = deferred<AuthSession>()
    const refresh = vi.fn(() => rotated.promise)
    const request = vi.fn(async () => new Response('', { status: 401 }))
    const controller = new AbortController()
    const work = requestWithSession({ request, refresh, signal: controller.signal }).catch((error: unknown) => error)
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    controller.abort()
    rotated.resolve(session('rotated'))
    expect(await work).toMatchObject({ name: 'AbortError' })
    expect(localSession.get()?.jwt).toBe('rotated')
    expect(request).toHaveBeenCalledOnce()
  })

  it('keeps credentials after a transient refresh failure', async () => {
    await expect(requestWithSession({
      request: async () => new Response('', { status: 401 }),
      refresh: async () => { throw new NotNetworkError('offline') },
    })).rejects.toBeInstanceOf(NotNetworkError)
    expect(localSession.get()?.jwt).toBe('a')
  })

  it('does not refresh a business authorization rejection', async () => {
    const refresh = vi.fn()
    const result = await requestWithSession({
      request: async () => new Response('wrong password', { status: 401 }),
      refresh, isTokenExpired: () => false,
    })
    expect(result.status).toBe(401)
    expect(refresh).not.toHaveBeenCalled()
    expect(localSession.get()?.jwt).toBe('a')
  })
})
