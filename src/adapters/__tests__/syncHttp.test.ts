// mock global fetch + localSession + di.auth.refresh：验证 401→refresh→重试一次；403→StorageFullError；
// refresh 失败→SessionExpiredError；无 session→SessionExpiredError。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localSession } from '@/app/session'

const refreshMock = vi.fn()
vi.mock('@/app/di', () => ({ di: { auth: { refresh: (...a: unknown[]) => refreshMock(...a) } } }))

import { pullChanges, uploadMedia, getSyncStatus, pushChanges, downloadMedia } from '@/adapters/syncHttp'
import { NotNetworkError, SessionExpiredError, StorageFullError } from '@/ports'

describe('syncHttp', () => {
  beforeEach(() => {
    refreshMock.mockReset()
    localStorage.clear()
    localSession.set({ jwt: 'jwt1', refreshToken: 'rt', expiresAt: '2099-01-01' })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('401 triggers single refresh retry then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('x', { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ changes: [], cursor: 5, hasMore: false }), { status: 200 }),
      )
    vi.stubGlobal('fetch', fetchMock)
    refreshMock.mockResolvedValue({ jwt: 'jwt2', refreshToken: 'rt2', expiresAt: '2099-01-01' })
    const r = await pullChanges(0)
    expect(r.cursor).toBe(5)
    expect(refreshMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(new Headers((fetchMock.mock.calls[1][1] as RequestInit).headers).get('Authorization')).toBe('Bearer jwt2')
  })

  it('second 401 after refresh throws SessionExpiredError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('x', { status: 401 })),
    )
    refreshMock.mockResolvedValue({ jwt: 'jwt2', refreshToken: 'rt2', expiresAt: '2099-01-01' })
    await expect(pullChanges(0)).rejects.toBeInstanceOf(SessionExpiredError)
    expect(refreshMock).toHaveBeenCalledTimes(1)
  })

  it('only clears the current session on a confirmed refresh 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x', { status: 401 })))
    refreshMock.mockRejectedValue(new SessionExpiredError())
    await expect(getSyncStatus()).rejects.toBeInstanceOf(SessionExpiredError)
    expect(localSession.get()).toBeNull()
  })

  it('keeps the session after a transient refresh failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x', { status: 401 })))
    refreshMock.mockRejectedValue(new NotNetworkError('offline'))
    await expect(getSyncStatus()).rejects.toBeInstanceOf(NotNetworkError)
    expect(localSession.get()?.jwt).toBe('jwt1')
  })

  it.each(['resolve', 'reject'])('ignores a stale refresh that will %s after login', async (outcome) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('x', { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    let finish!: () => void
    refreshMock.mockImplementation(() => new Promise((resolve, reject) => {
      finish = () => outcome === 'resolve'
        ? resolve({ jwt: 'old-renewed', refreshToken: 'old-renewed-token', expiresAt: '2099-01-01' })
        : reject(new SessionExpiredError())
    }))
    const request = getSyncStatus()
    const settled = expect(request).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(refreshMock).toHaveBeenCalled())
    localSession.set({ jwt: 'new-user', refreshToken: 'new-user-token', expiresAt: '2099-01-01' })
    finish()
    await settled
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(localSession.get()?.jwt).toBe('new-user')
  })

  it('no session throws SessionExpiredError', async () => {
    localSession.clear()
    vi.stubGlobal('fetch', vi.fn())
    await expect(getSyncStatus()).rejects.toBeInstanceOf(SessionExpiredError)
    expect(refreshMock).not.toHaveBeenCalled()
  })

  it('upload 403 → StorageFullError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 403 })))
    await expect(uploadMedia('r1', new Blob(['x']))).rejects.toBeInstanceOf(StorageFullError)
  })

  it('upload success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, size: 1 }), { status: 200 })),
    )
    await expect(uploadMedia('r1', new Blob(['x']))).resolves.toBeUndefined()
  })

  it('returns null for permanently missing media', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 404 })))
    await expect(downloadMedia('missing')).resolves.toBeNull()
  })

  it('pushChanges sends JSON body and parses response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ applied: 2, rejected: [] }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = await pushChanges([{ kind: 'entry', id: 'e1', updatedAt: '2026-08-08T00:00:00.000Z' }])
    expect(r.applied).toBe(2)
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(init.body as string).changes).toHaveLength(1)
  })

  it('non-ok response throws with server message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: '单批最多 200 条' }), { status: 400 })),
    )
    await expect(pushChanges([])).rejects.toThrow('单批最多 200 条')
  })
})
