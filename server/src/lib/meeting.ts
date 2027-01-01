import { env } from '../env.js'
import { checkMeetingAudio } from './meetingAudio.js'
import { withMeetingAudio } from './meetingOss.js'
import { normalizeMeeting, record, type MeetingTurn } from './meetingResult.js'
import { requestLifetime } from './requestLifetime.js'

export type { MeetingTurn } from './meetingResult.js'

const WORKSPACE = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com\/?$/
const CONTROL_BYTES = 64 * 1024
const RESULT_BYTES = 16 * 1024 * 1024

function configuration() {
  const endpoint = env.meetingWorkspaceEndpoint
  // Support existing Beijing keys only when the operator explicitly selects
  // the official regional endpoint. Never fall back or replay a failed task.
  const serviceRegion = endpoint === 'https://dashscope.aliyuncs.com'
    ? 'cn-beijing' : WORKSPACE.exec(endpoint)?.[1]
  const bucket = env.meetingOssBucket
  const region = env.meetingOssRegion
  const accessKeyId = env.meetingOssAccessKeyId
  const accessKeySecret = env.meetingOssAccessKeySecret
  const key = env.dashscopeKey?.trim()
  if (!serviceRegion || !key || !bucket || !region || !accessKeyId || !accessKeySecret
    || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
    || !/^oss-[a-z]{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(region) || region.endsWith('-internal')) return null
  return {
    api: endpoint.replace(/\/$/, '') + '/api/v1',
    authorization: 'Bearer ' + key,
    resultHost: serviceRegion === 'cn-beijing'
      ? 'dashscope-result-bj.oss-cn-beijing.aliyuncs.com'
      : 'dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com',
    oss: { region, bucket, accessKeyId, accessKeySecret },
  }
}

export function meetingConfigured(): boolean {
  return configuration() !== null
}

// Limit the decoded stream as well as Content-Length, including chunked and compressed responses.
async function boundedJson(response: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  if (!response.ok || response.redirected || !response.body || Number(response.headers.get('content-length')) > limit) {
    void response.body?.cancel().catch(() => {})
    throw new Error('MEETING_PROVIDER_FAILED')
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new Error('MEETING_RESULT_TOO_LARGE')
      chunks.push(value)
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)))
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

async function fetchJson(url: string, init: RequestInit, parent: AbortSignal, limit: number): Promise<unknown> {
  parent.throwIfAborted()
  const lifetime = requestLifetime(parent, 30_000)
  try {
    const response = await fetch(url, { ...init, redirect: 'error', credentials: 'omit', signal: lifetime.signal })
    return await boundedJson(response, limit, lifetime.signal)
  } catch {
    lifetime.signal.throwIfAborted()
    // No upstream bodies, nested causes or signed URLs may reach callers/logs.
    throw new Error('MEETING_PROVIDER_FAILED')
  } finally {
    lifetime.dispose()
  }
}

function waitForPoll(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 2000)
    signal.addEventListener('abort', abort, { once: true })
  })
}

function resultUrl(value: unknown, host: string): string {
  if (typeof value === 'string' && value.startsWith(`https://${host}/`) && URL.canParse(value)) {
    const url = new URL(value)
    if (url.hostname === host && !url.port && !url.username && !url.password && !url.hash) return url.href
  }
  throw new Error('MEETING_UNTRUSTED_RESULT_URL')
}

async function recognize(
  config: NonNullable<ReturnType<typeof configuration>>, audioUrl: string, signal: AbortSignal, speakerCount?: number,
): Promise<MeetingTurn[]> {
  const { api, authorization, resultHost } = config
  const submission = await fetchJson(api + '/services/audio/asr/transcription', {
    method: 'POST',
    headers: { Authorization: authorization, 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable' },
    body: JSON.stringify({
      model: 'fun-asr',
      input: { file_urls: [audioUrl] },
      parameters: { channel_id: [0], diarization_enabled: true, speaker_count: speakerCount },
    }),
  }, signal, CONTROL_BYTES)
  const { task_id: id, task_status: status } = record(record(submission).output)
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)
    || (status !== 'PENDING' && status !== 'RUNNING')) throw new Error('MEETING_SUBMIT_FAILED')

  for (;;) {
    await waitForPoll(signal)
    const poll = await fetchJson(`${api}/tasks/${id}`, {
      method: 'GET', headers: { Authorization: authorization },
    }, signal, CONTROL_BYTES)
    const output = record(record(poll).output)
    if (output.task_id !== undefined && output.task_id !== id) throw new Error('MEETING_TASK_FAILED')
    if (output.task_status === 'PENDING' || output.task_status === 'RUNNING') continue
    if (output.task_status !== 'SUCCEEDED' || !Array.isArray(output.results) || !output.results.length) {
      throw new Error('MEETING_TASK_FAILED')
    }
    const first = record(output.results[0])
    if (first.subtask_status !== 'SUCCEEDED') throw new Error('MEETING_TASK_FAILED')
    const url = resultUrl(first.transcription_url, resultHost)
    // The only credential for this request is the provider's own signed URL.
    const result = await fetchJson(url, { method: 'GET' }, signal, RESULT_BYTES)
    return normalizeMeeting(result, signal)
  }
}

export async function transcribeMeeting(
  monoMp3: Buffer, options: { signal: AbortSignal; speakerCount?: number },
): Promise<MeetingTurn[]> {
  const { signal, speakerCount } = options
  signal.throwIfAborted()
  const config = configuration()
  if (!config) throw new Error('MEETING_NOT_CONFIGURED')
  if (speakerCount !== undefined && (!Number.isInteger(speakerCount) || speakerCount < 2 || speakerCount > 100)) {
    throw new Error('MEETING_INVALID_SPEAKER_COUNT')
  }
  checkMeetingAudio(monoMp3, signal)
  const lifetime = requestLifetime(signal, 12 * 60_000)
  try {
    const turns = await withMeetingAudio(config.oss, monoMp3, lifetime.signal, url =>
      recognize(config, url, lifetime.signal, speakerCount))
    lifetime.signal.throwIfAborted()
    return turns
  } finally {
    lifetime.dispose()
  }
}
