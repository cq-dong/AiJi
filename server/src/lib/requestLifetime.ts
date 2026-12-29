/** A deadline stays alive until the response body has finished, not just headers. */
export function requestLifetime(parent: AbortSignal, timeoutMs: number) {
  const controller = new AbortController()
  const abort = () => controller.abort(parent.reason)
  const timer = setTimeout(() => controller.abort(new DOMException('Upstream deadline exceeded', 'TimeoutError')), timeoutMs)
  if (parent.aborted) abort()
  else parent.addEventListener('abort', abort, { once: true })
  return {
    signal: controller.signal,
    abort: (reason?: unknown) => controller.abort(reason),
    dispose() { clearTimeout(timer); parent.removeEventListener('abort', abort) },
  }
}

export class BodyTooLargeError extends Error {
  constructor() { super('BODY_TOO_LARGE') }
}

/** Enforce the actual byte count, including requests with no/trustless length header. */
export async function readLimitedBody(request: Request, limit: number, signal = request.signal): Promise<Uint8Array> {
  signal.throwIfAborted()
  if (!request.body) return new Uint8Array()
  const reader = request.body.getReader()
  const abort = () => { void reader.cancel(signal.reason).catch(() => {}) }
  signal.addEventListener('abort', abort, { once: true })
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        void reader.cancel().catch(() => {})
        throw new BodyTooLargeError()
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return bytes
  } finally {
    signal.removeEventListener('abort', abort)
    reader.releaseLock()
  }
}

export async function readJsonInput(request: Request, limit: number): Promise<
  { ok: true; byteLength: number; value: unknown } | { ok: false; status: number; code: string; message: string }
> {
  const lifetime = requestLifetime(request.signal, 30_000)
  try {
    const bytes = await readLimitedBody(request, limit, lifetime.signal)
    return { ok: true, byteLength: bytes.byteLength, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  } catch (error) {
    if (request.signal.aborted) return { ok: false, status: 499, code: 'REQUEST_CANCELLED', message: '请求已取消' }
    if (error instanceof BodyTooLargeError) return { ok: false, status: 413, code: 'REQUEST_TOO_LARGE', message: '请求内容过大，请减少文本或图片' }
    if (lifetime.signal.reason?.name === 'TimeoutError') return { ok: false, status: 408, code: 'REQUEST_TIMEOUT', message: '上传超时，请检查网络后重试' }
    return { ok: false, status: 400, code: 'REQUEST_INVALID', message: '请求格式无效' }
  } finally { lifetime.dispose() }
}
