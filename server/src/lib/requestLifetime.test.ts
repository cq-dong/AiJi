import { afterEach, expect, it, vi } from 'vitest'
import { BodyTooLargeError, readLimitedBody, requestLifetime } from './requestLifetime.js'

afterEach(() => vi.useRealTimers())

function streamed(chunks: Uint8Array[], cancel = vi.fn()) {
  return new Request('http://local.test', { method: 'POST', body: new ReadableStream({
    pull(controller) { const chunk = chunks.shift(); if (chunk) controller.enqueue(chunk); else controller.close() }, cancel,
  }), duplex: 'half', headers: { 'content-length': '1' } } as RequestInit)
}

it('limits actual body bytes even with a forged small Content-Length', async () => {
  const cancel = vi.fn()
  await expect(readLimitedBody(streamed([new Uint8Array(4), new Uint8Array(4)], cancel), 7)).rejects.toBeInstanceOf(BodyTooLargeError)
  expect(cancel).toHaveBeenCalledOnce()
})

it('accepts the exact limit and preserves chunk boundaries as bytes', async () => {
  expect(await readLimitedBody(streamed([Uint8Array.of(1, 2), Uint8Array.of(3, 4)]), 4)).toEqual(Uint8Array.of(1, 2, 3, 4))
})

it('cancels a body whose next chunk never arrives', async () => {
  const cancel = vi.fn()
  const controller = new AbortController()
  const req = new Request('http://local.test', { method: 'POST', body: new ReadableStream({ cancel }), duplex: 'half' } as RequestInit)
  const promise = readLimitedBody(req, 10, controller.signal)
  controller.abort()
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancel).toHaveBeenCalledOnce()
  expect(req.body?.locked).toBe(false)
})

it('cleans parent listeners and the deadline after completion', () => {
  vi.useFakeTimers()
  const parent = new AbortController()
  const remove = vi.spyOn(parent.signal, 'removeEventListener')
  const lifetime = requestLifetime(parent.signal, 100)
  lifetime.dispose()
  parent.abort()
  expect(lifetime.signal.aborted).toBe(false)
  expect(remove).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds the lifetime and preserves an explicit timeout reason', async () => {
  vi.useFakeTimers()
  const lifetime = requestLifetime(new AbortController().signal, 100)
  await vi.advanceTimersByTimeAsync(100)
  expect(lifetime.signal.reason.name).toBe('TimeoutError')
  lifetime.dispose()
})
