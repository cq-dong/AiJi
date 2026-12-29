import { Hono } from 'hono'
import { setTimeout as delay } from 'node:timers/promises'
import type { AppEnv } from '../lib/http.js'
import { env } from '../env.js'
import { reserveQuota } from '../lib/quota.js'
import { errorJson } from '../lib/http.js'
import { isChatMessages, normalizedMessages } from '../lib/chatInput.js'
import { requestLifetime, readJsonInput } from '../lib/requestLifetime.js'
import { passthroughSse } from '../lib/upstreamStream.js'

const llm = new Hono<AppEnv>()

// POST /api/llm/chat — 代理 DeepSeek，注入 key，扣 quota。
// body: {messages: ChatMessage[], opts?: {kind?: 'llm'|'agg'}, stream?: boolean, compactStream?: boolean, thinking?: boolean}
// kind='agg' 时双扣 llm+agg 各 1；否则只扣 llm 1。
// stream:true 默认原样透传 SSE。仅 compactStream:true 时下行只保留正文、结束原因和 [DONE]。
// thinking:true（默认 false）→ 不带 thinking:{type:'disabled'}，用上游默认推理行为（答案轮思考模型）。
llm.post('/chat', async (c) => {
  const userId = c.get('userId') as string
  // The former media limit is shared across all image blocks. Preserve the
  // original 1 MiB limit on all non-media bytes, including mixed requests.
  const input = await readJsonInput(c.req.raw, 20 * 1024 * 1024)
  if (!input.ok) return errorJson(c, input.status, input.code, input.message)
  const body = input.value as {
    messages?: unknown
    opts?: { kind?: string }
    stream?: boolean
    compactStream?: boolean
    thinking?: boolean
  } | null
  if (!isChatMessages(body?.messages, true)) {
    return errorJson(c, 400, 'AUTH_400', 'messages 格式无效')
  }

  const { messages, imageBytes } = normalizedMessages(body.messages)
  if (input.byteLength - imageBytes > 1024 * 1024) {
    return errorJson(c, 413, 'REQUEST_TOO_LARGE', '请求内容过大，请减少文本或图片')
  }
  const kind = body?.opts?.kind === 'agg' ? 'agg' : 'llm'
  const reservation = reserveQuota(userId, kind === 'agg' ? { llm: 1, agg: 1 } : { llm: 1 })
  if (!reservation) return errorJson(c, 429, 'AUTH_429', kind === 'agg' ? '今日 LLM 或聚合额度已用完' : '今日 LLM 额度已用完')

  const wantStream = body.stream === true
  const wantThinking = body.thinking === true
  const lifetime = requestLifetime(c.req.raw.signal, wantStream ? 300_000 : 90_000)
  let streaming = false
  try {
    lifetime.signal.throwIfAborted()
    const send = () => fetch(`${env.deepseekBase}/chat/completions`, {
      method: 'POST',
      signal: lifetime.signal,
      headers: {
        Authorization: `Bearer ${env.deepseekKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: env.deepseekModel,
        messages,
        // thinking 默认 disabled 跳推理模式（历史行为，与前端 openAiCompatLlm 一致）；
        // 客户端显式 thinking:true（流式答案轮）时不带此字段，用上游默认推理行为。
        ...(wantThinking ? {} : { thinking: { type: 'disabled' } }),
        stream: wantStream,
      }),
    })
    let upstream = await send()
    // Retry only an explicit, transient rejection before any successful headers.
    // Both attempts share the deadline and the original quota reservation.
    if ([500, 502, 503, 504].includes(upstream.status) && !upstream.headers.has('retry-after')) {
      await upstream.body?.cancel().catch(() => {})
      await delay(350, undefined, { signal: lifetime.signal })
      lifetime.signal.throwIfAborted()
      upstream = await send()
    }
    lifetime.signal.throwIfAborted()
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {})
      // 回滚 quota
      reservation.refund()
      // 不透传上游错误体（防泄露 key 上下文）
      return errorJson(c, 502, 'AUTH_502', 'LLM 上游服务异常')
    }
    if (wantStream) {
      if (!upstream.body) {
        reservation.refund()
        return errorJson(c, 502, 'AUTH_502', 'LLM 返回格式异常')
      }
      // 成功响应头到达即计费，中途断流不重试、不退费。
      // X-Accel-Buffering: no 关 nginx 代理缓冲（不改 nginx 配置）。
      streaming = true
      return c.body(passthroughSse(upstream.body, lifetime, body.compactStream === true), 200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'X-Accel-Buffering': 'no',
      })
    }
    const data = await upstream.json() as { choices?: { message?: { content?: string } }[] }
    lifetime.signal.throwIfAborted()
    const reply = data?.choices?.[0]?.message?.content
    if (typeof reply !== 'string') {
      reservation.refund()
      return errorJson(c, 502, 'AUTH_502', 'LLM 返回格式异常')
    }
    return c.json({ reply })
  } catch {
    reservation.refund()
    if (c.req.raw.signal.aborted) return errorJson(c, 499, 'LLM_CANCELLED', '请求已取消')
    if (lifetime.signal.reason?.name === 'TimeoutError') return errorJson(c, 504, 'LLM_TIMEOUT', 'LLM 请求超时')
    return errorJson(c, 502, 'AUTH_502', 'LLM 上游网络异常')
  } finally {
    if (!streaming) lifetime.dispose()
  }
})

export default llm
