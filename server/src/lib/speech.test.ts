import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodePcmToMp3, streamAsr, transcodeToPcm } from './speech.js'

class Socket {
  static last: Socket
  static instances: Socket[] = []
  readyState = 1
  bufferedAmount = 0
  binaryType = ''
  sent: (string | ArrayBuffer)[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  close = vi.fn()
  constructor() { Socket.last = this; Socket.instances.push(this) }
  send(data: string | ArrayBuffer) { this.sent.push(data) }
  event(event: string, sentence?: object, taskId?: string) {
    this.onmessage?.({ data: JSON.stringify({ header: { event, ...(taskId ? { task_id: taskId } : {}) }, payload: { output: { sentence } } }) })
  }
}

afterEach(() => { Socket.instances = []; vi.unstubAllGlobals(); vi.useRealTimers() })

describe('speech lifecycle', () => {
  it('preserves a safe provider error code without exposing provider message', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model')
    Socket.last.onmessage?.({ data: JSON.stringify({ header: { event: 'task-failed', error_code: 'Throttling.RateQuota', error_message: 'private data' } }) })
    await expect(promise).rejects.toThrow('STT_PROVIDER_FAILED:Throttling.RateQuota')
  })
  it('enables DashScope heartbeat in run-task parameters', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model')
    Socket.last.onopen?.()
    const runTask = JSON.parse(Socket.last.sent[0] as string)
    expect(runTask.payload.parameters.heartbeat).toBe(true)
    Socket.last.event('task-started')
    Socket.last.event('task-finished')
    await expect(promise).resolves.toBe('')
  })
  it('splits long audio into bounded concurrent tasks and returns their text in audio order', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.alloc(32000 * 241), 'fake', 'model', { compressChunk: async (pcm) => ({ data: pcm, format: 'pcm' }) })
    await vi.waitFor(() => expect(Socket.instances).toHaveLength(3))
    for (const ws of Socket.instances) { ws.onopen?.(); ws.event('task-started') }
    for (const [i, ws] of [...Socket.instances].entries()) {
      ws.event('result-generated', { text: String(i), sentence_end: true, sentence_id: 1 })
    }
    for (const ws of [...Socket.instances].reverse()) ws.event('task-finished')
    await expect(promise).resolves.toBe('012')
  })
  it('cancels other long-audio tasks if one fails', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.alloc(32000 * 241), 'fake', 'model', { compressChunk: async (pcm) => ({ data: pcm, format: 'pcm' }) })
    await vi.waitFor(() => expect(Socket.instances).toHaveLength(3))
    const assertion = expect(promise).rejects.toThrow('STT_PROVIDER_FAILED')
    const sockets = [...Socket.instances]
    sockets[0].event('task-failed')
    await assertion
    expect(sockets.every((ws) => ws.close.mock.calls.length === 1)).toBe(true)
  })
  it('retries a transient connection failure on a long-audio segment', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.alloc(32000 * 121), 'fake', 'model', { compressChunk: async (pcm) => ({ data: pcm, format: 'pcm' }) })
    await vi.waitFor(() => expect(Socket.instances).toHaveLength(2))
    const [first, second] = Socket.instances
    first.onerror?.()
    await vi.waitFor(() => expect(Socket.instances).toHaveLength(3))
    for (const ws of [Socket.instances[2], second]) {
      ws.onopen?.(); ws.event('task-started')
      ws.event('result-generated', { text: 'ok', sentence_end: true })
      ws.event('task-finished')
    }
    await expect(promise).resolves.toBe('okok')
  })
  it('retries IdleTimeout on a long-audio segment and sends compressed mp3 payload', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const compressed = Buffer.from([0xff, 0xfb, 0x90, 0x00])
    const compressChunk = vi.fn(async () => ({ data: compressed, format: 'mp3' as const }))
    const promise = streamAsr(Buffer.alloc(32000 * 121), 'fake', 'model', { compressChunk })
    await vi.waitFor(() => expect(Socket.instances).toHaveLength(2))
    const [first, second] = Socket.instances
    first.onopen?.()
    expect(JSON.parse(first.sent[0] as string).payload.parameters.format).toBe('mp3')
    first.onmessage?.({ data: JSON.stringify({ header: { event: 'task-failed', error_code: 'IdleTimeout', error_message: 'Idle timeout!' } }) })
    await vi.waitFor(() => expect(Socket.instances).toHaveLength(3))
    for (const ws of [Socket.instances[2], second]) {
      ws.onopen?.(); ws.event('task-started')
      ws.event('result-generated', { text: 'seg', sentence_end: true })
      ws.event('task-finished')
    }
    await expect(promise).resolves.toBe('segseg')
    expect(compressChunk).toHaveBeenCalledTimes(2)
  })
  it('falls back to raw pcm if chunk compression fails', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.alloc(32000 * 121), 'fake', 'model', {
      compressChunk: async () => { throw new Error('encoder missing') },
    })
    await vi.waitFor(() => expect(Socket.instances).toHaveLength(2))
    for (const ws of Socket.instances) {
      ws.onopen?.()
      expect(JSON.parse(ws.sent[0] as string).payload.parameters.format).toBe('pcm')
      ws.event('task-started')
      ws.event('result-generated', { text: 'raw', sentence_end: true })
      ws.event('task-finished')
    }
    await expect(promise).resolves.toBe('rawraw')
  })
  it.each([null, 0, ''])('rejects falsy cancellation reason %j instead of reporting success', async (reason) => {
    vi.stubGlobal('WebSocket', Socket)
    const controller = new AbortController()
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model', { signal: controller.signal })
    controller.abort(reason)
    await expect(promise).rejects.toBe(reason)
    expect(Socket.last.close).toHaveBeenCalledOnce()
  })
  it('bounds cumulative final transcript size', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model')
    Socket.last.onopen?.(); Socket.last.event('task-started')
    for (let i = 0; i < 20; i++) Socket.last.event('result-generated', { sentence_id: i, sentence_end: true, text: 'x'.repeat(200_000) })
    await expect(promise).rejects.toThrow('STT_RESPONSE_TOO_LARGE')
  })
  it('waits for task-started, sends exact buffer slice and finishes once', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.from([9, 1, 2, 3, 4, 9]).subarray(1, 5), 'fake', 'model')
    const ws = Socket.last
    ws.onopen?.()
    expect(ws.sent).toHaveLength(1)
    ws.event('task-started')
    ws.event('task-started')
    await Promise.resolve()
    expect(ws.sent).toHaveLength(3)
    expect([...new Uint8Array(ws.sent[1] as ArrayBuffer)]).toEqual([1, 2, 3, 4])
    ws.event('result-generated', { text: '你好', sentence_end: true, sentence_id: 1 })
    ws.event('result-generated', { text: '你好', sentence_end: true, sentence_id: 1 })
    ws.event('task-finished')
    await expect(promise).resolves.toBe('你好')
    expect(ws.close).toHaveBeenCalledTimes(1)
  })

  it('aborts a waiting socket and removes every handler', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const controller = new AbortController()
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model', { signal: controller.signal })
    const assertion = expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await assertion
    expect(Socket.last.close).toHaveBeenCalledOnce()
    expect(Socket.last.onmessage).toBeNull()
    expect(Socket.last.onopen).toBeNull()
  })

  it('rejects a pre-aborted request without opening a socket', async () => {
    const socket = vi.fn()
    vi.stubGlobal('WebSocket', socket)
    await expect(streamAsr(Buffer.from([0, 0]), 'fake', 'model', { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
    expect(socket).not.toHaveBeenCalled()
  })

  it('times out while waiting for task-started', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model', { timeoutMs: 100 })
    const assertion = expect(promise).rejects.toThrow('STT_TIMEOUT')
    Socket.last.onopen?.()
    await vi.advanceTimersByTimeAsync(100)
    await assertion
    expect(Socket.last.close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds the outbound queue and cancels a backpressure wait', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    const controller = new AbortController()
    const promise = streamAsr(Buffer.alloc(6400), 'fake', 'model', { signal: controller.signal })
    const assertion = expect(promise).rejects.toMatchObject({ name: 'AbortError' })
    const ws = Socket.last
    ws.onopen?.()
    ws.bufferedAmount = 1024 * 1024
    ws.event('task-started')
    expect(ws.sent).toHaveLength(1)
    controller.abort()
    await assertion
    await vi.advanceTimersByTimeAsync(100)
    expect(ws.sent).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('handles send errors without leaving an open socket', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model')
    Socket.last.send = () => { throw new Error('send failed') }
    Socket.last.onopen?.()
    await expect(promise).rejects.toThrow('send failed')
    expect(Socket.last.close).toHaveBeenCalledOnce()
  })

  it('ignores events from a different task and rejects premature completion', async () => {
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model')
    const ws = Socket.last
    ws.onopen?.()
    ws.event('task-finished', undefined, 'other-task')
    expect(ws.close).not.toHaveBeenCalled()
    ws.event('task-finished')
    await expect(promise).rejects.toThrow('STT_PROTOCOL')
  })

  it('settles with received transcript if task-finished is delayed after finish-task', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Socket)
    const promise = streamAsr(Buffer.from([0, 0]), 'fake', 'model')
    const ws = Socket.last
    ws.onopen?.()
    ws.event('task-started')
    ws.event('result-generated', { text: '完整识别文本', sentence_end: true, sentence_id: 1 })
    expect(ws.sent.at(-1)).toContain('finish-task')
    await vi.advanceTimersByTimeAsync(3100)
    await expect(promise).resolves.toBe('完整识别文本')
  })
})

function wav(seconds: number): Buffer {
  const bytes = Math.round(seconds * 16000) * 2
  const b = Buffer.alloc(44 + bytes)
  b.write('RIFF', 0); b.writeUInt32LE(36 + bytes, 4); b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22)
  b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28)
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(bytes, 40)
  return b
}

describe('real ffmpeg (local fixtures, no provider)', () => {
  it('counts partial seconds upward using actual decoded samples', async () => {
    const result = await transcodeToPcm(wav(1.1))
    expect(result.durationSec).toBe(2)
    expect(result.pcm.length).toBe(35200)
  })
  it('rejects invalid/empty audio', async () => {
    await expect(transcodeToPcm(Buffer.from('not audio'))).rejects.toThrow()
    await expect(transcodeToPcm(wav(0))).rejects.toThrow('STT_EMPTY')
  })
  it('kills conversion exceeding the decoded duration cap', async () => {
    await expect(transcodeToPcm(wav(2), { maxDurationSec: 1 })).rejects.toThrow('STT_TOO_LONG')
  })
  it('stops immediately when already cancelled', async () => {
    await expect(transcodeToPcm(wav(1), { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('encodes 16kHz mono PCM to significantly smaller MP3 audio', async () => {
    const pcm = Buffer.alloc(16000 * 2 * 10)
    const mp3 = await encodePcmToMp3(pcm)
    expect(mp3.length).toBeGreaterThan(1000)
    expect(mp3.length).toBeLessThan(pcm.length / 4)
  })
})
