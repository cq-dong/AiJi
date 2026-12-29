import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Hono } from 'hono'
import type { AppEnv } from '../lib/http.js'

// /api/llm/chat 流式透传（2026-09-28 问 AI 流式输出）：
// - 缺省（无 stream 字段）行为逐字节不变（回归）；
// - stream:true → 上游 body stream:true + SSE 原样透传 + X-Accel-Buffering:no；
// - thinking:true → 上游 body 不带 thinking:{type:'disabled'}；
// - quota 语义：响应头到达即计费，中途断流不回滚；上游非 OK 仍回滚。
// env/quota 走 mock（不碰真实密钥/DB）；上游 DeepSeek 用全局 fetch mock。

const { reserveQuotaFn, refundFn } = vi.hoisted(() => ({ reserveQuotaFn: vi.fn(), refundFn: vi.fn() }))

vi.mock('../env.js', () => ({
  env: {
    deepseekBase: 'https://ds.example/v1',
    deepseekKey: 'sk-test',
    deepseekModel: 'test-model',
  },
}))
vi.mock('../lib/quota.js', () => ({ reserveQuota: reserveQuotaFn }))

import llm from './llm.js'
import vlm from './vlm.js'

function makeApp() {
  const app = new Hono<AppEnv>()
  // 模拟 authMiddleware：注入 userId
  app.use('*', async (c, next) => {
    c.set('userId', 'u1')
    await next()
  })
  app.route('/api/llm', llm)
  app.route('/api/vlm', vlm)
  return app
}

function post(body: unknown) {
  return makeApp().request('/api/llm/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const chatBody = { messages: [{ role: 'user', content: 'hi' }] }

function mockUpstream(res: Response) {
  globalThis.fetch = vi.fn(async () => res) as never
}

function upstreamBody(): Record<string, unknown> {
  const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
  return JSON.parse(String(calls[calls.length - 1][1]?.body)) as Record<string, unknown>
}

function jsonUpstream(reply: string, status = 200) {
  return new Response(
    JSON.stringify({ choices: [{ message: { content: reply } }] }),
    { status, headers: { 'Content-Type': 'application/json' } },
  )
}

function sseUpstream(text: string, status = 200) {
  const bytes = new TextEncoder().encode(text)
  return new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(bytes)
        c.close()
      },
    }),
    { status },
  )
}

const SSE_TEXT =
  'data: {"choices":[{"delta":{"content":"{\\"answer\\": \\"你"}}]}\n\n' +
  'data: {"choices":[{"delta":{"content":"好\\", \\"citedEntryIds\\": []}"}}]}\n\n' +
  'data: [DONE]\n\n'

beforeEach(() => {
  vi.clearAllMocks()
  reserveQuotaFn.mockReturnValue({ date: '2026-11-14', refund: refundFn })
})

it('VLM propagates client cancellation and refunds its reservation', async () => {
  const controller = new AbortController()
  globalThis.fetch = vi.fn(async (_url, init) => {
    const signal = init?.signal
    expect(signal).toBeInstanceOf(AbortSignal)
    controller.abort()
    signal?.throwIfAborted()
    return jsonUpstream('unexpected')
  }) as never
  const response = await makeApp().request('/api/vlm/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(chatBody), signal: controller.signal,
  })
  expect(response.status).toBe(499)
  expect(refundFn).toHaveBeenCalledOnce()
})

it.each([
  { stream: false }, { stream: true }, { stream: true, compactStream: true },
])('transient upstream failure retries once on the same reservation %j', async (options) => {
  const { stream } = options
  const cancel = vi.fn()
  const call = vi.fn()
    .mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 500 }))
    .mockResolvedValueOnce(stream ? new Response(SSE_TEXT) : jsonUpstream('ok'))
  globalThis.fetch = call
  const res = await post({ ...chatBody, ...options })
  expect(res.status).toBe(200)
  expect(await res.text()).toBe(stream ? SSE_TEXT : JSON.stringify({ reply: 'ok' }))
  expect(call).toHaveBeenCalledTimes(2)
  expect(call.mock.calls[1][1].body).toBe(call.mock.calls[0][1].body)
  expect(cancel).toHaveBeenCalledOnce()
  expect(reserveQuotaFn).toHaveBeenCalledOnce()
  expect(refundFn).not.toHaveBeenCalled()
})

it('cancelling during the retry delay prevents replay and refunds once', async () => {
  const controller = new AbortController()
  const call = vi.fn(async () => new Response(new ReadableStream({
    cancel() { controller.abort() },
  }), { status: 503 }))
  globalThis.fetch = call
  const res = await makeApp().request('/api/llm/chat', {
    method: 'POST', body: JSON.stringify(chatBody), signal: controller.signal,
  })
  expect(res.status).toBe(499)
  expect(call).toHaveBeenCalledOnce()
  expect(refundFn).toHaveBeenCalledOnce()
})

it.each([400, 401, 429, 503])('does not retry a client rejection or Retry-After (%i)', async status => {
  mockUpstream(new Response(null, { status, headers: status === 503 ? { 'Retry-After': '30' } : {} }))
  expect((await post(chatBody)).status).toBe(502)
  expect(fetch).toHaveBeenCalledOnce()
  expect(refundFn).toHaveBeenCalledOnce()
})

it('rejects oversized input before reserving quota or contacting the provider', async () => {
  const call = vi.fn()
  globalThis.fetch = call as never
  expect((await post({ messages: [{ role: 'user', content: 'x'.repeat(1024 * 1024) }] })).status).toBe(413)
  expect(reserveQuotaFn).not.toHaveBeenCalled()
  expect(call).not.toHaveBeenCalled()
})

it('rejects invalid JSON without a quota charge', async () => {
  expect((await makeApp().request('/api/llm/chat', { method: 'POST', body: '{bad' })).status).toBe(400)
  expect(reserveQuotaFn).not.toHaveBeenCalled()
})

it('cancels rejected upstream bodies before refunding', async () => {
  const cancel = vi.fn()
  mockUpstream(new Response(new ReadableStream({ cancel }), { status: 503 }))
  expect((await post(chatBody)).status).toBe(502)
  expect(cancel).toHaveBeenCalledOnce()
  expect(refundFn).toHaveBeenCalledOnce()
})

it('bounds a non-streaming upstream that never responds', async () => {
  vi.useFakeTimers()
  try {
    globalThis.fetch = vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })) as never
    const response = post(chatBody)
    await vi.advanceTimersByTimeAsync(90_001)
    expect((await response).status).toBe(504)
    expect(refundFn).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it.each([false, true])('retains the deadline and cleans a stalled stream (compact=%s)', async (compactStream) => {
  vi.useFakeTimers()
  try {
    const cancel = vi.fn()
    mockUpstream(new Response(new ReadableStream({ cancel }), { status: 200 }))
    const response = await post({ ...chatBody, stream: true, compactStream })
    const reader = response.body!.getReader()
    const read = reader.read()
    const assertion = expect(read).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(300_001)
    await assertion
    expect(cancel).toHaveBeenCalledOnce()
    expect(refundFn).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

describe('POST /api/llm/chat 非流式（回归：缺省行为不变）', () => {
  it('缺省 body → 上游 stream:false + thinking disabled；响应 {reply}；quota 扣 1 不回滚', async () => {
    mockUpstream(jsonUpstream('你好'))
    const res = await post(chatBody)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ reply: '你好' })
    const up = upstreamBody()
    expect(up.stream).toBe(false)
    expect(up.thinking).toEqual({ type: 'disabled' })
    expect(reserveQuotaFn).toHaveBeenCalledWith('u1', { llm: 1 })
    expect(refundFn).not.toHaveBeenCalled()
  })

  it('显式 stream:false → 仍走非流式 JSON 路径', async () => {
    mockUpstream(jsonUpstream('旧路径'))
    const res = await post({ ...chatBody, stream: false, thinking: true, compactStream: true })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ reply: '旧路径' })
    const up = upstreamBody()
    expect(up.stream).toBe(false)
    expect(up).not.toHaveProperty('compactStream')
    // thinking:true 生效与 stream 无关：不带 disabled
    expect('thinking' in up).toBe(false)
  })

  it('quota 耗尽 → 429（不调上游）', async () => {
    reserveQuotaFn.mockReturnValue(null)
    mockUpstream(jsonUpstream('x'))
    const res = await post(chatBody)
    expect(res.status).toBe(429)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('上游非 OK → 502 + quota 回滚', async () => {
    mockUpstream(new Response('boom', { status: 500 }))
    const res = await post(chatBody)
    expect(res.status).toBe(502)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(reserveQuotaFn).toHaveBeenCalledOnce()
    expect(refundFn).toHaveBeenCalledOnce()
  })
})

describe('POST /api/llm/chat 紧凑 SSE', () => {
  const upstream =
    'data: {"id":"req","choices":[{"delta":{"reasoning_content":"推理过程"}}]}\r\n\r\n' +
    'data: {"model":"ds","choices":[{"index":0,"delta":{"role":"assistant","content":"答"},"finish_reason":null}]}\r\n\r\n' +
    'data: {"usage":{"total_tokens":32},"choices":[{"delta":{},"finish_reason":"stop"}]}\r\n\r\n' +
    'data: [DONE]\r\n\r\n'

  it.each([undefined, false, 'true', 1])('compactStream=%s 仍逐字节透传推理', async compactStream => {
    mockUpstream(sseUpstream(upstream))
    const res = await post({ ...chatBody, stream: true, thinking: true, compactStream })
    expect(await res.text()).toBe(upstream)
  })

  it('仅过滤下行帧，保留上游推理和单次计费', async () => {
    mockUpstream(sseUpstream(upstream))
    const res = await post({ ...chatBody, stream: true, thinking: true, compactStream: true })
    expect(upstreamBody()).toEqual({ model: 'test-model', messages: chatBody.messages, stream: true })
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    const text = await res.text()
    expect(text).toBe('data: {"choices":[{"delta":{"content":"答"}}]}\n\n' +
      'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
    expect(Buffer.byteLength(text)).toBeLessThan(Buffer.byteLength(upstream) / 2)
    expect(reserveQuotaFn).toHaveBeenCalledOnce()
    expect(refundFn).not.toHaveBeenCalled()
  })
})

describe('POST /api/llm/chat 流式透传（stream:true）', () => {
  it('上游收到 stream:true；响应头 SSE + X-Accel-Buffering:no；字节原样透传', async () => {
    mockUpstream(sseUpstream(SSE_TEXT))
    const res = await post({ ...chatBody, stream: true })
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    expect(res.headers.get('Cache-Control')).toBe('no-cache')
    expect(res.headers.get('X-Accel-Buffering')).toBe('no')
    expect(upstreamBody().stream).toBe(true)
    // 原样透传：响应体与上游 SSE 字节逐字节一致
    expect(await res.text()).toBe(SSE_TEXT)
  })

  it('stream:true 缺省 thinking → 上游仍带 thinking disabled（默认禁推理）', async () => {
    mockUpstream(sseUpstream(SSE_TEXT))
    await post({ ...chatBody, stream: true })
    expect(upstreamBody().thinking).toEqual({ type: 'disabled' })
  })

  it('stream:true + thinking:true → 上游 body 不带 thinking 字段（用上游默认推理）', async () => {
    mockUpstream(sseUpstream(SSE_TEXT))
    await post({ ...chatBody, stream: true, thinking: true })
    const up = upstreamBody()
    expect('thinking' in up).toBe(false)
    expect(up.stream).toBe(true)
  })

  it('上游非 OK → 502 + quota 回滚（流式分支同非流式）', async () => {
    mockUpstream(new Response('upstream boom', { status: 502 }))
    const res = await post({ ...chatBody, stream: true })
    expect(res.status).toBe(502)
    expect(refundFn).toHaveBeenCalledOnce()
  })

  it.each([false, true])('中途断流保留已有帧，不重试或退款 (compact=%s)', async compactStream => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const partial = 'data: {"choices":[{"delta":{"content":"{\\"answer\\": \\"部分"}}]}\n\n'
    const stream = new ReadableStream({
      // 异步间隙模拟真实断流：已到达 chunk 先交付，再抛网络错误
      async start(c) {
        c.enqueue(new TextEncoder().encode(partial))
        await new Promise((r) => setTimeout(r, 10))
        c.error(new Error('network down'))
      },
    })
    mockUpstream(new Response(stream, { status: 200 }))
    const res = await post({ ...chatBody, stream: true, compactStream })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(partial)
    expect(fetch).toHaveBeenCalledOnce()
    expect(refundFn).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})

describe('model request boundaries', () => {
  it.each(['llm', 'vlm'])('rejects invalid %s messages before charging or fetching', async (route) => {
    mockUpstream(jsonUpstream('should not be reached'))
    for (const messages of [[null], [{ role: 1, content: 'x' }], [{ role: 'user', content: [{}] }]]) {
      const res = await makeApp().request('/api/' + route + '/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages }),
      })
      expect(res.status).toBe(400)
    }
    expect(reserveQuotaFn).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('cancels the upstream reader when the client stops reading the response', async () => {
    const cancel = vi.fn()
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('data: test\n\n')) },
      cancel,
    })
    mockUpstream(new Response(upstream))
    const res = await post({ ...chatBody, stream: true })
    const reader = res.body!.getReader()
    expect((await reader.read()).done).toBe(false)
    await reader.cancel('stop')
    expect(cancel).toHaveBeenCalledWith('stop')
    expect(upstream.locked).toBe(false)
  })
})

describe('统一文本和图片模型', () => {
  const picture = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }
  const content = [{ type: 'text', text: '图中有什么？' }, picture]
  it.each(['llm', 'vlm'])('%s 同一模型收到原始图文块，按次计费', async route => {
    mockUpstream(jsonUpstream('图文回答'))
    const res = await makeApp().request('/api/' + route + '/chat', {
      method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content }] }),
    })
    expect(res.status).toBe(200)
    expect(fetch).toHaveBeenCalledWith('https://ds.example/v1/chat/completions', expect.anything())
    expect(upstreamBody()).toMatchObject({ model: 'test-model', messages: [{ role: 'user', content }] })
    expect(reserveQuotaFn).toHaveBeenCalledTimes(1)
    expect(reserveQuotaFn).toHaveBeenCalledWith('u1', { llm: 1 })
  })

  it('允许大于 1 MiB 的内联图片，混合请求的文本仍限 1 MiB', async () => {
    mockUpstream(jsonUpstream('可以'))
    const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'AAAA'.repeat(270000) } }
    expect((await post({ messages: [{ role: 'user', content: [image] }] })).status).toBe(200)
    expect((await post({ messages: [{ role: 'user', content: [image, 'x'.repeat(1024 * 1024)] }] })).status).toBe(413)
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('不转发外部图片地址、空数据或非用户消息中的图片', async () => {
    mockUpstream(jsonUpstream('not reached'))
    for (const url of ['https://example.org/image', 'data:image/png;base64,']) {
      expect((await post({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url } }] }] })).status).toBe(400)
    }
    expect((await post({ messages: [{ role: 'assistant', content }] })).status).toBe(400)
    expect(reserveQuotaFn).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })
})
