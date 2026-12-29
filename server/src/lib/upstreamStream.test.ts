import { expect, it, vi } from 'vitest'
import { requestLifetime } from './requestLifetime.js'
import { passthroughSse } from './upstreamStream.js'

const encode = (text: string) => new TextEncoder().encode(text)
const partial = 'data: {"choices":[{"delta":{"content":"半句"}}]}\n\n'

function compact(source: ReadableStream<Uint8Array>) {
  return passthroughSse(source, requestLifetime(new AbortController().signal, 1000), true)
}

it('handles byte-split UTF-8, CRLF, multiline data and an explicit trailing DONE', async () => {
  const bytes = encode(': ping\r\n\r\ndata: {"choices":[]}\r\n\r\n' +
    'event: message\r\ndata:{"choices":\r\ndata: [{"delta":{"content":" 中😀","reasoning_content":"私密"},"finish_reason":"length"}]}\r\n\r\n' +
    'data: [DONE] ')
  const stream = compact(new ReadableStream({
    start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close() },
  }))
  expect(await new Response(stream).text()).toBe(
    'data: {"choices":[{"delta":{"content":" 中😀"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n')
})

it.each([
  '', 'data: [DON', 'data: {"choices":', 'data: {"error":{"message":"private"}}\n\ndata: [DONE]\n\n',
  'event: error\ndata: private\n\ndata: [DONE]\n\n',
])('keeps partial content without exposing errors or fabricating completion (%s)', async tail => {
  const stream = compact(new Response(partial + tail).body!)
  expect(await new Response(stream).text()).toBe(partial)
})

it('stops reading at DONE even if the provider stays open', async () => {
  const cancel = vi.fn()
  const stream = compact(new ReadableStream({
    start(c) { c.enqueue(encode('data: [DONE]\n\n' + partial)) }, cancel,
  }))
  expect(await new Response(stream).text()).toBe('data: [DONE]\n\n')
  expect(cancel).toHaveBeenCalledOnce()
})

it('delivers content before EOF and propagates client abort during a pending read', async () => {
  const parent = new AbortController()
  const cancel = vi.fn()
  const source = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(encode('data: {"choices":[{"delta":{"reasoning_content":"hidden"}}]}\n\n'))
      c.enqueue(encode(partial))
    },
    cancel,
  })
  const reader = passthroughSse(source, requestLifetime(parent.signal, 1000), true).getReader()
  expect((await reader.read()).value).toEqual(encode(partial))
  const pending = reader.read()
  parent.abort()
  await expect(pending).rejects.toBe(parent.signal.reason)
  expect(cancel).toHaveBeenCalledWith(parent.signal.reason)
  expect(source.locked).toBe(false)
})

it.each([false, true])('releases resources even if upstream cancel stalls (compact=%s)', async compactStream => {
  vi.useFakeTimers()
  try {
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const source = new ReadableStream<Uint8Array>({ cancel })
    const parent = new AbortController()
    const remove = vi.spyOn(parent.signal, 'removeEventListener')
    const output = passthroughSse(source, requestLifetime(parent.signal, 1000), compactStream)
    await output.cancel('stop')
    expect(cancel).toHaveBeenCalledWith('stop')
    expect(remove).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    expect(source.locked).toBe(false)
  } finally { vi.useRealTimers() }
})
