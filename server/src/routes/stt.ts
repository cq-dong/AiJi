import { Hono, type Context } from 'hono'
import type { AppEnv } from '../lib/http.js'
import { env } from '../env.js'
import { getQuotaForUser, reserveQuota, type QuotaReservation } from '../lib/quota.js'
import { errorJson } from '../lib/http.js'
import { meetingConfigured, transcribeMeeting } from '../lib/meeting.js'
import { streamAsr, transcodeMeetingToMp3, transcodeToPcm } from '../lib/speech.js'
import { BodyTooLargeError, readLimitedBody, requestLifetime } from '../lib/requestLifetime.js'

const stt = new Hono<AppEnv>()
const MAX_FILE_BYTES = 25 * 1024 * 1024
// Include upload and decoding in all limits: four jobs, one per account, one meeting per process.
const activeUsers = new Set<string>()
let meetingActive = false

stt.get('/meeting', (c) => c.json({ enabled: meetingConfigured() }))
stt.post('/meeting', (c) => transcribe(c, 'meeting'))
stt.post('/transcribe', (c) => transcribe(c, 'ordinary'))

async function readUpload(c: Context<AppEnv>, signal: AbortSignal, meeting: boolean) {
  const upload = requestLifetime(signal, 60_000)
  let bytes: Uint8Array
  try { bytes = await readLimitedBody(c.req.raw, MAX_FILE_BYTES + 64 * 1024, upload.signal) }
  finally { upload.dispose() }
  const form = await new Request(c.req.url, {
    method: 'POST', headers: c.req.raw.headers, body: bytes,
  }).formData().catch(() => null)
  signal.throwIfAborted()
  const file = form?.get('file')
  if (!(file instanceof Blob) || file.size === 0) return errorJson(c, 400, 'AUTH_400', '需要非空音频文件')
  if (file.size > MAX_FILE_BYTES) return errorJson(c, 413, 'STT_TOO_LARGE', '音频文件不能超过 25 MB')
  let speakerCount: number | undefined
  if (meeting && form?.has('speakerCount')) {
    const counts = form.getAll('speakerCount')
    const count = counts[0]
    if (counts.length !== 1 || typeof count !== 'string' || !/^(?:[2-9]|[1-9]\d|100)$/.test(count)) {
      return errorJson(c, 400, 'AUTH_400', '说话人数应为 2 到 100 之间的整数')
    }
    speakerCount = Number(count)
  }
  const input = Buffer.from(await file.arrayBuffer())
  return { input, speakerCount }
}

async function transcribe(c: Context<AppEnv>, mode: 'ordinary' | 'meeting') {
  const meeting = mode === 'meeting'
  if (meeting && !meetingConfigured()) return meetingUnavailable(c)
  const userId = c.get('userId')
  if (activeUsers.has(userId) || activeUsers.size >= 4 || (meeting && meetingActive)) {
    c.header('Retry-After', '3')
    return errorJson(c, 429, 'STT_BUSY', '语音服务繁忙，请稍后重试')
  }
  activeUsers.add(userId)
  if (meeting) meetingActive = true
  const lifetime = requestLifetime(c.req.raw.signal, 12 * 60_000)
  const { signal } = lifetime
  let reservation: QuotaReservation | null = null
  let stage: 'input' | 'convert' | 'provider' = 'input'
  try {
    signal.throwIfAborted()
    const quota = getQuotaForUser(userId)
    if (quota.sttLimitSec >= 0 && quota.sttUsedSec >= quota.sttLimitSec) {
      return errorJson(c, 429, 'AUTH_429', '今日 STT 额度已用完')
    }
    const upload = await readUpload(c, signal, meeting)
    if (upload instanceof Response) return upload
    const { input, speakerCount } = upload
    signal.throwIfAborted()
    stage = 'convert'
    const audio = meeting ? await transcodeMeetingToMp3(input, { signal }) : await transcodeToPcm(input, { signal })
    signal.throwIfAborted()
    const { durationSec } = audio
    reservation = reserveQuota(userId, { stt: durationSec })
    if (!reservation) return errorJson(c, 429, 'AUTH_429', '今日 STT 剩余额度不足')
    stage = 'provider'
    if ('mp3' in audio) {
      const turns = await transcribeMeeting(audio.mp3, { signal, speakerCount })
      signal.throwIfAborted()
      const maxEndMs = (durationSec + 2) * 1000
      // The provider normalizes speakers and turns. Only the decoder knows the actual clip length.
      if (!Array.isArray(turns) || !turns.length || !turns.every(turn =>
        Number.isSafeInteger(turn?.endMs) && turn.endMs > turn.startMs && turn.endMs <= maxEndMs
      )) throw new Error('MEETING_INVALID_RESULT')
      return c.json({ turns, durationSec })
    }
    const text = await transcribeOrdinary(audio.pcm, signal)
    signal.throwIfAborted()
    return c.json({ text, durationSec })
  } catch (error) {
    reservation?.refund()
    if (c.req.raw.signal.aborted) return errorJson(c, 499, 'STT_CANCELLED', '转写已取消')
    const message = error instanceof Error ? error.message : ''
    if (error instanceof BodyTooLargeError) return errorJson(c, 413, 'STT_TOO_LARGE', '音频文件不能超过 25 MB')
    if (meeting && message === 'MEETING_NOT_CONFIGURED') return meetingUnavailable(c)
    if (meeting && (message === 'STT_TOO_LONG' || message === 'MEETING_TOO_LONG')) {
      return errorJson(c, 413, 'MEETING_TOO_LONG', '单次会议识别不能超过 60 分钟')
    }
    if (meeting && (message === 'MEETING_INVALID_RESULT' || message === 'MEETING_NO_SPEAKERS')) {
      return errorJson(c, 502, 'MEETING_INVALID', '未取得有效的说话人分段')
    }
    if (message === 'STT_TOO_LONG') return errorJson(c, 413, 'STT_TOO_LONG', '单次转写不能超过 30 分钟')
    if (signal.reason?.name === 'TimeoutError' || (error instanceof Error && error.name === 'TimeoutError') || message.includes('TIMEOUT')) {
      return errorJson(c, 504, 'STT_TIMEOUT', '语音服务超时，请稍后重试')
    }
    if (stage === 'input') return errorJson(c, 400, 'AUTH_400', '音频请求格式无效')
    if (stage === 'convert') return errorJson(c, 422, 'STT_INVALID_AUDIO', '无法解码该音频，请检查录音文件')
    return errorJson(c, 502, 'AUTH_502', 'STT 转写失败')
  } finally {
    lifetime.dispose()
    activeUsers.delete(userId)
    if (meeting) meetingActive = false
  }
}

async function transcribeOrdinary(pcm: Buffer, signal: AbortSignal) {
  const model = env.dashscopeModel || 'paraformer-realtime-v2'
  const recognize = async () => (await streamAsr(pcm, env.dashscopeKey, model, { signal, timeoutMs: 45_000 })).trim()
  try {
    return await recognize()
  } catch (firstError) {
    const msg = firstError instanceof Error ? firstError.message : ''
    // Retry once on upstream timeout/disconnect before refunding quota.
    if (signal.aborted || (msg !== 'STT_TIMEOUT' && msg !== 'STT_CONNECTION_CLOSED' && msg !== 'STT_CONNECTION_FAILED')) throw firstError
    return recognize()
  }
}

function meetingUnavailable(c: Context<AppEnv>) {
  return errorJson(c, 503, 'MEETING_UNAVAILABLE', '会议识别服务暂未配置')
}

export default stt
