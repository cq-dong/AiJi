import type { requestLifetime } from './requestLifetime.js'

/** Only the first choice is consumed. Never fall back to forwarding an unparsed frame. */
async function* compactSse(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const encoder = new TextEncoder()
  let pending = ''
  for (;;) {
    const { value, done } = await reader.read()
    const frames = (pending + decoder.decode(value, { stream: !done })).split(/\r?\n\r?\n/)
    // A clean EOF may terminate a final payload, but never implies [DONE].
    pending = done ? '' : frames.pop()!
    for (const frame of frames) {
      const lines = frame.split(/\r?\n/)
      if (lines.some(line => /^event:\s*error\s*$/.test(line))) return
      const data = lines.filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, '')).join('\n').trim()
      if (!data) continue
      if (data === '[DONE]') {
        yield encoder.encode('data: [DONE]\n\n')
        return
      }
      const packet = JSON.parse(data)
      if (packet?.error) return
      const choice = packet?.choices?.[0]
      const content = choice?.delta?.content
      const reason = choice?.finish_reason
      const delta = typeof content === 'string' && content ? { content } : undefined
      const finish_reason = typeof reason === 'string' && reason.trim() ? reason : undefined
      if (!delta && !finish_reason) continue
      const json = JSON.stringify({ choices: [{ delta, finish_reason }] })
      yield encoder.encode('data: ' + json + '\n\n')
    }
    if (done) return
  }
}

/** Own the deadline and reader until EOF, downstream cancel, or upstream failure. */
export function passthroughSse(
  body: ReadableStream<Uint8Array>,
  lifetime: ReturnType<typeof requestLifetime>,
  compactStream = false,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  const compact = compactStream ? compactSse(reader) : undefined
  let done = false
  let output: ReadableStreamDefaultController<Uint8Array>
  const cleanup = () => {
    lifetime.signal.removeEventListener('abort', onAbort)
    lifetime.dispose()
    try { reader.releaseLock() } catch { /* A cancelled read is still settling. */ }
  }
  const stop = (reason?: unknown) => {
    if (done) return
    done = true
    lifetime.signal.removeEventListener('abort', onAbort)
    lifetime.abort(reason)
    // A broken provider's cancel promise must not own our timer or parent listener.
    void reader.cancel(reason).catch(() => {}).finally(() => {
      try { reader.releaseLock() } catch { /* Already released. */ }
    })
    cleanup()
  }
  const onAbort = () => {
    if (done) return
    output.error(lifetime.signal.reason)
    void stop(lifetime.signal.reason)
  }
  return new ReadableStream<Uint8Array>({
    start(controller) {
      output = controller
      lifetime.signal.addEventListener('abort', onAbort, { once: true })
      if (lifetime.signal.aborted) onAbort()
    },
    async pull(controller) {
      try {
        const result = await (compact ? compact.next() : reader.read())
        if (done) return
        if (!result.done) {
          controller.enqueue(result.value)
          return
        }
      } catch {
        if (done) return
        // Preserve the existing partial-answer contract for provider disconnects.
        console.warn('[llm/chat] upstream stream interrupted')
      }
      done = true
      // A terminal frame or parse error can precede transport EOF.
      if (compact) void reader.cancel().catch(() => {})
      cleanup()
      controller.close()
    },
    cancel: stop,
  })
}
