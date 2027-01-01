import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ffmpegPath = require('ffmpeg-static') as string | null
const RATE = 16000
const CHUNK_SECONDS = 120
const RETRYABLE_CHUNK_ERRORS = new Set([
  'STT_CONNECTION_FAILED',
  'STT_CONNECTION_CLOSED',
  'STT_PROVIDER_FAILED:IdleTimeout',
  'STT_PROVIDER_FAILED:NO_INPUT_AUDIO_ERROR',
])
export const MAX_AUDIO_SECONDS = 30 * 60
export const MAX_MEETING_SECONDS = 60 * 60
const PCM_BYTES_PER_SEC = RATE * 2
const MP3_OUTPUT = ['-c:a', 'libmp3lame', '-b:a', '32k', '-f', 'mp3', 'pipe:1']

type StreamAudioFormat = 'pcm' | 'mp3'
interface EncodedChunk { data: Buffer; format: StreamAudioFormat }
interface SpeechOptions {
  signal?: AbortSignal
  timeoutMs?: number
  compressChunk?: (pcm: Buffer, options: { signal?: AbortSignal; timeoutMs?: number }) => Promise<EncodedChunk>
}

type TranscodeOptions = Pick<SpeechOptions, 'signal' | 'timeoutMs'> & { maxDurationSec?: number }

interface FfmpegOptions {
  signal?: AbortSignal
  timeoutMs: number
  maxOutputBytes?: number
  // If supplied, fd 3 receives decoded PCM for counting only.
  maxPcmBytes?: number
  failureCode?: string
}

function runFfmpeg(input: Buffer, args: string[], options: FfmpegOptions): Promise<{ data: Buffer; pcmBytes: number }> {
  return new Promise((resolve, reject) => {
    const { signal, maxPcmBytes } = options
    if (signal?.aborted) return reject(signal.reason)
    if (!ffmpegPath) return reject(new Error('STT_FFMPEG_UNAVAILABLE'))
    const output: Buffer[] = []
    let size = 0
    let pcmBytes = 0
    let stderr = Buffer.alloc(0)
    let settled = false
    const process = spawn(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-threads', '1', ...args,
    ], { stdio: maxPcmBytes === undefined ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', 'pipe'] })
    const settle = (error?: unknown, failed = error !== undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (failed) {
        // SIGKILL also handles malformed input that leaves ffmpeg blocked on stdin.
        process.kill('SIGKILL')
        process.stdin.destroy()
        output.length = 0
        reject(error)
      } else if (size === 0 || (maxPcmBytes !== undefined && pcmBytes === 0)) {
        reject(new Error('STT_EMPTY'))
      } else {
        resolve({ data: Buffer.concat(output, size), pcmBytes })
      }
    }
    const abort = () => settle(signal!.reason, true)
    const timer = setTimeout(() => settle(new Error('STT_TRANSCODE_TIMEOUT')), options.timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    process.stdin.on('error', (e) => settle(e))
    process.on('error', (e) => settle(e))
    process.stdout.on('error', (e) => settle(e))
    process.stdout.on('data', (data: Buffer) => {
      if (settled) return
      size += data.length
      if (options.maxOutputBytes !== undefined && size > options.maxOutputBytes) return settle(new Error('STT_TOO_LONG'))
      output.push(data)
    })
    if (maxPcmBytes !== undefined) {
      const counter = process.stdio[3]!
      counter.on('error', (e) => settle(e))
      counter.on('data', (data: Buffer) => {
        pcmBytes += data.length
        if (pcmBytes > maxPcmBytes) settle(new Error('STT_TOO_LONG'))
      })
    }
    process.stderr.on('data', (data: Buffer) => { stderr = Buffer.concat([stderr, data]).subarray(-2048) })
    process.on('close', (code) => {
      const failure = options.failureCode ?? 'STT_TRANSCODE_FAILED'
      settle(code === 0 ? undefined : new Error(`${failure}:${code}:${stderr.toString()}`))
    })
    process.stdin.end(input)
  })
}

/** Bound CPU time and decoded memory independently of the compressed upload size. */
export async function transcodeToPcm(input: Buffer, options: TranscodeOptions = {}): Promise<{ pcm: Buffer; durationSec: number }> {
  const { data: pcm } = await runFfmpeg(input, [
    '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-ar', String(RATE), '-ac', '1', '-f', 's16le', 'pipe:1',
  ], {
    signal: options.signal, timeoutMs: options.timeoutMs ?? 60_000,
    maxOutputBytes: (options.maxDurationSec ?? MAX_AUDIO_SECONDS) * PCM_BYTES_PER_SEC,
  })
  return { pcm, durationSec: Math.ceil(pcm.length / PCM_BYTES_PER_SEC) }
}

/** Count samples before MP3 padding, without retaining up to 115 MB of decoded audio. */
export async function transcodeMeetingToMp3(input: Buffer, options: TranscodeOptions = {}): Promise<{ mp3: Buffer; durationSec: number }> {
  const limit = Math.min(options.maxDurationSec ?? MAX_MEETING_SECONDS, MAX_MEETING_SECONDS)
  const { data: mp3, pcmBytes } = await runFfmpeg(input, [
    '-i', 'pipe:0', '-filter_complex_threads', '1', '-filter_complex',
    `[0:a:0]aresample=${RATE},aformat=sample_fmts=s16:channel_layouts=mono,asplit[audio][count]`,
    '-map', '[audio]', '-map_metadata', '-1', '-flush_packets', '0', ...MP3_OUTPUT,
    '-map', '[count]', '-flush_packets', '0', '-f', 's16le', 'pipe:3',
  ], {
    signal: options.signal, timeoutMs: options.timeoutMs ?? 120_000,
    maxPcmBytes: limit * PCM_BYTES_PER_SEC,
    maxOutputBytes: (limit + 1) * 4000, // 32 kbps plus room for headers and encoder delay
  })
  return { mp3, durationSec: Math.ceil(pcmBytes / PCM_BYTES_PER_SEC) }
}

/** Compress a 16 kHz mono PCM segment to 32 kbps MP3 (~8x smaller) to prevent outbound bandwidth starvation. */
export async function encodePcmToMp3(pcm: Buffer, options: Pick<SpeechOptions, 'signal' | 'timeoutMs'> = {}): Promise<Buffer> {
  const { data } = await runFfmpeg(pcm, [
    '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0', ...MP3_OUTPUT,
  ], {
    signal: options.signal, timeoutMs: options.timeoutMs ?? 30_000, failureCode: 'STT_MP3_ENCODE_FAILED',
  })
  return data
}

async function defaultCompressChunk(pcm: Buffer, options: { signal?: AbortSignal; timeoutMs?: number }): Promise<EncodedChunk> {
  return { data: await encodePcmToMp3(pcm, options), format: 'mp3' }
}

// DashScope requires task-started before any binary audio; finish only after all
// frames have been queued. Retain the already-supported query authentication.
export function streamAsr(pcm: Buffer, apiKey: string, model: string, options: SpeechOptions = {}): Promise<string> {
  const chunkBytes = RATE * 2 * CHUNK_SECONDS
  if (pcm.length <= chunkBytes) return streamAsrChunk(pcm, apiKey, model, { ...options, format: 'pcm', durationSec: pcm.length / 2 / RATE })

  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
  const compressChunk = options.compressChunk ?? defaultCompressChunk
  const count = Math.ceil(pcm.length / chunkBytes)
  const results = new Array<string>(count)
  let next = 0
  const worker = async () => {
    while (next < count) {
      signal.throwIfAborted()
      const index = next++
      try {
        const chunk = pcm.subarray(index * chunkBytes, (index + 1) * chunkBytes)
        const durationSec = chunk.length / 2 / RATE
        let payload: EncodedChunk
        try {
          payload = await compressChunk(chunk, { signal })
        } catch {
          if (signal.aborted) throw signal.reason
          payload = { data: chunk, format: 'pcm' }
        }
        signal.throwIfAborted()
        try {
          results[index] = await streamAsrChunk(payload.data, apiKey, model, { ...options, signal, format: payload.format, durationSec })
        } catch (error) {
          signal.throwIfAborted()
          if (!(error instanceof Error) || !RETRYABLE_CHUNK_ERRORS.has(error.message)) throw error
          results[index] = await streamAsrChunk(payload.data, apiKey, model, { ...options, signal, format: payload.format, durationSec })
        }
      } catch (error) {
        controller.abort(error)
        throw error
      }
    }
  }
  return Promise.all(Array.from({ length: Math.min(3, count) }, () => worker()))
    .then(() => results.join(''))
}

function streamAsrChunk(
  audio: Buffer,
  apiKey: string,
  model: string,
  options: SpeechOptions & { format: StreamAudioFormat; durationSec: number },
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(options.signal.reason)
    let ws: WebSocket
    try { ws = new WebSocket(`wss://dashscope.aliyuncs.com/api-ws/v1/inference?api_key=${encodeURIComponent(apiKey)}`) }
    catch { return reject(new Error('STT_CONNECTION_FAILED')) }
    ws.binaryType = 'arraybuffer'
    const taskId = randomUUID()
    const finals = new Map<string, string>()
    let lastInterim = ''
    let finalCharacters = 0
    let settled = false
    let started = false
    let finishedSending = false
    let offset = 0
    let poll: ReturnType<typeof setTimeout> | undefined
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    let finishedAt = 0
    let lastTextChangeAt = 0
    const hasText = () => [...finals.values()].join('').trim().length > 0 || lastInterim.trim().length > 0
    const armGraceTimer = () => {
      clearTimeout(graceTimer)
      graceTimer = setTimeout(() => {
        if (settled || !finishedSending) return
        // Once all audio is sent, if transcripts stopped changing for >=1.8s (or it has
        // been >10s since finish-task), settle immediately with what we have instead of
        // stalling on upstream's slow/missing task-finished.
        const quietMs = Date.now() - lastTextChangeAt
        const elapsed = Date.now() - finishedAt
        if (hasText() && (quietMs >= 1800 || elapsed >= 6000)) { settle(); return }
        if (!hasText() && elapsed >= 15_000) { settle(); return }
        armGraceTimer()
      }, 900)
    }
    const settle = (error?: unknown, failed = error !== undefined) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(poll)
      clearTimeout(graceTimer)
      options.signal?.removeEventListener('abort', abort)
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      try { ws.close() } catch { /* Already closed or still connecting. */ }
      if (failed) reject(error)
      else resolve([...finals.values()].join('') || lastInterim)
    }
    const abort = () => settle(options.signal!.reason, true)
    const timer = setTimeout(() => settle(new Error('STT_TIMEOUT')), options.timeoutMs ?? Math.min(600_000, Math.max(30_000, options.durationSec * 5000)))
    options.signal?.addEventListener('abort', abort, { once: true })
    const pump = () => {
      if (settled || finishedSending) return
      try {
        while (offset < audio.length) {
          if (ws.bufferedAmount > 256 * 1024) {
            poll = setTimeout(pump, 20)
            return
          }
          const chunk = audio.subarray(offset, offset + 6400)
          ws.send(Uint8Array.from(chunk).buffer)
          offset += chunk.length
        }
        finishedSending = true
        finishedAt = Date.now()
        lastTextChangeAt = finishedAt
        ws.send(JSON.stringify({ header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {} } }))
        armGraceTimer()
      } catch (error) { settle(error) }
    }
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({
          header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
          payload: { task_group: 'audio', task: 'asr', function: 'recognition', model,
            parameters: { format: options.format, sample_rate: RATE, heartbeat: true,
                max_sentence_silence: 800,
              enable_punctuation_prediction: true, punctuation_prediction_enabled: true,
              disfluency_removal_enabled: false, language_hints: ['zh', 'en'] }, input: {} },
        }))
      } catch (error) { settle(error) }
    }
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return
      if (event.data.length > 256 * 1024) return settle(new Error('STT_RESPONSE_TOO_LARGE'))
      let msg: { header?: { event?: string; task_id?: string; error_code?: unknown }; payload?: { output?: { sentence?: {
        text?: string; sentence_end?: boolean; sentence_id?: number; begin_time?: number; end_time?: number
      } } } }
      try { msg = JSON.parse(event.data) } catch { return }
      if (!msg || typeof msg !== 'object' || (msg.header?.task_id && msg.header.task_id !== taskId)) return
      switch (msg.header?.event) {
        case 'task-started':
          if (!started) { started = true; pump() }
          break
        case 'result-generated': {
          const sentence = msg.payload?.output?.sentence
          if (!started || typeof sentence?.text !== 'string') return
          if (sentence.text !== lastInterim) {
            lastTextChangeAt = Date.now()
            if (finishedSending) armGraceTimer()
          }
          lastInterim = sentence.text
          if (sentence.sentence_end) {
            const key = sentence.sentence_id !== undefined ? String(sentence.sentence_id)
              : sentence.begin_time !== undefined ? `${sentence.begin_time}:${sentence.end_time}` : `ordinal:${finals.size}`
            finalCharacters += sentence.text.length - (finals.get(key)?.length ?? 0)
            if (finalCharacters > 1024 * 1024) return settle(new Error('STT_RESPONSE_TOO_LARGE'))
            finals.set(key, sentence.text)
            if (finals.size > 10_000) settle(new Error('STT_RESPONSE_TOO_LARGE'))
          }
          break
        }
        case 'task-failed': {
          const code = msg.header?.error_code
          const safeCode = typeof code === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(code) ? `:${code}` : ''
          settle(new Error(`STT_PROVIDER_FAILED${safeCode}`))
          break
        }
        case 'task-finished': settle(finishedSending ? undefined : new Error('STT_PROTOCOL')); break
      }
    }
    ws.onerror = () => settle(new Error('STT_CONNECTION_FAILED'))
    ws.onclose = () => settle(new Error('STT_CONNECTION_CLOSED'))
  })
}
