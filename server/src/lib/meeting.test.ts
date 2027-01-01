import type { Agent } from 'node:https'
import OSS from 'ali-oss'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '../env.js'
import { meetingConfigured, transcribeMeeting } from './meeting.js'
import { checkMeetingAudio } from './meetingAudio.js'
import { encodePcmToMp3 } from './speech.js'

interface OssRequest {
  method: string
  content?: Buffer
  headers: Record<string, string>
  timeout: number
  httpsAgent: Agent
}

const { transport } = vi.hoisted(() => ({
  transport: vi.fn<(_url: string, request: OssRequest) => Promise<unknown>>(),
}))
vi.mock('../env.js', () => ({ env: {} }))
// Exercise the installed SDK's actual V4 signer, bucket XML parser, PUT and DELETE.
// Replace only its HTTP transport, before any operation can open a socket.
vi.mock('ali-oss', async importOriginal => {
  const { default: Client } = await importOriginal<{ default: typeof OSS }>()
  return { default: class OfflineClient extends Client {
    constructor(options: OSS.Options) {
      super(options)
      Object.assign(this, { urllib: { request: transport } })
    }
  } }
})

const config = {
  dashscopeKey: 'fixture-dashscope',
  meetingWorkspaceEndpoint: 'https://ws-test.cn-beijing.maas.aliyuncs.com/',
  meetingOssRegion: 'oss-cn-beijing',
  meetingOssBucket: 'offline-test',
  meetingOssAccessKeyId: 'fixture-id',
  meetingOssAccessKeySecret: 'fixture-secret',
}
const resultHost = 'dashscope-result-bj.oss-cn-beijing.aliyuncs.com'
const resultUrl = `https://${resultHost}/result.json?Signature=fixture`
const result = { subtask_status: 'SUCCEEDED', transcription_url: resultUrl }
const sentence = { speaker_id: 0, text: '第一句', begin_time: 0, end_time: 121_000 }
const transcript = { properties: { channels: [0] }, transcripts: [{ channel_id: 0, sentences: [sentence] }] }
const turn = { speaker: 1, text: '第一句', startMs: 0, endMs: 121_000 }
const audio = Buffer.alloc(144)
audio.writeUInt32BE(0xfff348c4) // MPEG-2 Layer III, 16 kHz, 32 kbps, mono
const http = vi.fn<typeof fetch>()
let controller: AbortController
const run = (speakerCount?: number, mp3 = audio) => transcribeMeeting(mp3, { signal: controller.signal, speakerCount })
const acl = (value: string) => ({
  status: 200, data: `<AccessControlPolicy><Owner><ID>test</ID></Owner><AccessControlList><Grant>${value}</Grant></AccessControlList></AccessControlPolicy>`,
})
const accepted = () => Response.json({ output: { task_id: 'job-1', task_status: 'PENDING' } })
const completed = (entry = result) => Response.json({ output: { task_status: 'SUCCEEDED', results: [entry] } })
const deletes = () => transport.mock.calls.filter(([, request]) => request.method === 'DELETE')
const offlineTransport = async (_url: string, request: OssRequest) => {
  if (request.method === 'GET') return acl('private')
  return { status: request.method === 'DELETE' ? 204 : 200 }
}

beforeEach(() => {
  vi.useFakeTimers()
  controller = new AbortController()
  Object.assign(env, config)
  transport.mockReset().mockImplementation(offlineTransport)
  http.mockReset().mockImplementation(async (url, init) => {
    if (init?.method === 'POST') return accepted()
    if (String(url).includes('/tasks/')) return completed()
    return Response.json(transcript)
  })
  vi.stubGlobal('fetch', http)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('meeting configuration and audio', () => {
  it('disables missing settings, including legacy environments with no dashscopeKey', async () => {
    expect(meetingConfigured()).toBe(true)
    for (const field of Object.keys(config)) {
      Object.assign(env, config, { [field]: undefined })
      expect(meetingConfigured()).toBe(false)
      await expect(run()).rejects.toThrow('MEETING_NOT_CONFIGURED')
    }
    for (const endpoint of [
      '', 'https://dashscope.aliyuncs.com.example.org', 'http://ws-test.cn-beijing.maas.aliyuncs.com',
      'https://ws.cn-beijing.maas.aliyuncs.com.bad.test', 'https://ws.cn-beijing.maas.aliyuncs.com/api/v1',
      'https://evil@ws.cn-beijing.maas.aliyuncs.com',
    ]) {
      Object.assign(env, config, { meetingWorkspaceEndpoint: endpoint })
      expect(meetingConfigured()).toBe(false)
    }
    expect(transport).not.toHaveBeenCalled()
    expect(http).not.toHaveBeenCalled()
  })

  it('accepts the explicit Beijing DashScope endpoint with private OSS only', async () => {
    env.meetingWorkspaceEndpoint = 'https://dashscope.aliyuncs.com'
    const job = run(2)
    await vi.advanceTimersByTimeAsync(2200)
    await expect(job).resolves.toEqual([turn])
    expect(http.mock.calls[0][0]).toBe('https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription')
    expect(http.mock.calls[1][0]).toBe('https://dashscope.aliyuncs.com/api/v1/tasks/job-1')
    expect(deletes()).toHaveLength(1)
    env.meetingOssAccessKeyId = ''
    expect(meetingConfigured()).toBe(false)
  })

  it('rejects invalid speaker hints, pre-cancellation, stereo and damaged audio before OSS', async () => {
    for (const hint of [1, 101, 2.1, NaN]) await expect(run(hint)).rejects.toThrow('MEETING_INVALID_SPEAKER_COUNT')
    const stereo = Buffer.from(audio)
    stereo[3] = 0
    for (const mp3 of [Buffer.alloc(0), stereo, audio.subarray(1), audio.subarray(0, 143)]) {
      await expect(run(undefined, mp3)).rejects.toThrow('MEETING_INVALID_AUDIO')
    }
    controller.abort()
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('accepts local ffmpeg output and a padded hour, rejects another frame before upload', async () => {
    vi.useRealTimers()
    checkMeetingAudio(await encodePcmToMp3(Buffer.alloc(32_000)), controller.signal)
    const hour = Buffer.alloc(100_002 * audio.length, audio)
    checkMeetingAudio(hour, controller.signal)
    await expect(run(undefined, Buffer.concat([hour, audio]))).rejects.toThrow('MEETING_TOO_LONG')
    expect(transport).not.toHaveBeenCalled()
  })
})

describe('whole-file Fun-ASR and private OSS', () => {
  it('uses the real SDK V4 GET signature, submits once, polls and deletes the same random object', async () => {
    const signer = vi.spyOn(OSS.prototype, 'signatureUrlV4')
    http.mockResolvedValueOnce(accepted())
      .mockResolvedValueOnce(Response.json({ output: { task_status: 'PENDING' } }))
      .mockResolvedValueOnce(Response.json({ output: { task_status: 'RUNNING' } }))
    const long = Buffer.alloc(4000 * audio.length, audio)
    const job = run(2, long)
    await vi.advanceTimersByTimeAsync(6000)
    await expect(job).resolves.toEqual([turn])
    expect(transport.mock.calls.map(([, p]) => p.method)).toEqual(['GET', 'PUT', 'DELETE'])
    const [putUrl, put] = transport.mock.calls[1]
    expect(putUrl).toMatch(/^https:\/\/offline-test\.oss-cn-beijing\.aliyuncs\.com\/meeting\/[a-f0-9-]{36}\.mp3$/)
    expect(put.content).toBe(long)
    expect(put.headers['x-oss-object-acl']).toBe('private')
    expect(put.headers['Content-Type']).toBe('audio/mpeg')
    expect(put.headers.authorization).toMatch(/^OSS4-HMAC-SHA256 /)
    expect(put.timeout).toBe(90_000)
    expect(deletes()[0][0]).toBe(putUrl)
    expect(signer).toHaveBeenCalledWith('GET', 900, {}, new URL(putUrl).pathname.slice(1))

    const [submit, init] = http.mock.calls[0]
    expect(submit).toBe(config.meetingWorkspaceEndpoint + 'api/v1/services/audio/asr/transcription')
    expect(init?.headers).toEqual({
      Authorization: 'Bearer fixture-dashscope', 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable',
    })
    const body = JSON.parse(String(init?.body))
    expect(body.model).toBe('fun-asr')
    expect(body.parameters).toEqual({ channel_id: [0], diarization_enabled: true, speaker_count: 2 })
    expect(body.input.file_urls).toHaveLength(1)
    const url = new URL(body.input.file_urls[0])
    expect(url.origin + url.pathname).toBe(putUrl)
    expect(url.searchParams.get('x-oss-expires')).toBe('900')
    expect(url.searchParams.get('x-oss-signature')).toMatch(/^[a-f0-9]{64}$/)
    expect(url.href).not.toContain(config.meetingOssAccessKeySecret)
    expect(http).toHaveBeenCalledTimes(5)
    for (const [address, poll] of http.mock.calls.slice(1, 4)) {
      expect(address).toBe(config.meetingWorkspaceEndpoint + 'api/v1/tasks/job-1')
      expect(poll?.headers).toEqual({ Authorization: 'Bearer fixture-dashscope' })
    }
    expect(http.mock.calls[4][0]).toBe(resultUrl)
    expect(http.mock.calls[4][1]?.headers).toBeUndefined()
    expect(http.mock.calls.every(([, request]) => request?.redirect === 'error' && request.credentials === 'omit')).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('omits an unspecified count, supports Singapore and never reuses an object key', async () => {
    env.meetingWorkspaceEndpoint = 'https://ws-test.ap-southeast-1.maas.aliyuncs.com'
    const singapore = resultUrl.replace(resultHost, 'dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com')
    for (const count of [undefined, 100]) {
      http.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(completed({ ...result, transcription_url: singapore }))
      const job = run(count)
      await vi.advanceTimersByTimeAsync(2000)
      await expect(job).resolves.toEqual([turn])
    }
    expect(JSON.parse(String(http.mock.calls[0][1]?.body)).parameters).not.toHaveProperty('speaker_count')
    expect(JSON.parse(String(http.mock.calls[3][1]?.body)).parameters.speaker_count).toBe(100)
    expect(deletes()[0][0]).not.toBe(deletes()[1][0])
  })

  it('refuses a public bucket before any write', async () => {
    transport.mockResolvedValueOnce(acl('public-read'))
    await expect(run()).rejects.toThrow('MEETING_BUCKET_NOT_PRIVATE')
    expect(transport).toHaveBeenCalledOnce()
    expect(http).not.toHaveBeenCalled()
  })

  it('cleans up on ambiguous PUT failure and suppresses raw SDK errors', async () => {
    transport.mockResolvedValueOnce(acl('private')).mockRejectedValueOnce(new Error('sensitive PUT data'))
    await expect(run()).rejects.toThrow(/^MEETING_OSS_FAILED$/)
    expect(deletes()).toHaveLength(1)
    expect(http).not.toHaveBeenCalled()
  })

  it('rejects a bad signature URL, retries failed deletion and logs only a constant', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(OSS.prototype, 'signatureUrlV4').mockResolvedValueOnce('http://example.test/?Signature=sensitive')
    vi.spyOn(OSS.prototype, 'delete').mockRejectedValue(new Error('sensitive DELETE data'))
    await expect(run()).rejects.toThrow('MEETING_OSS_FAILED')
    expect(OSS.prototype.delete).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls).toEqual([['[meeting] temporary object cleanup failed']])
    expect(http).not.toHaveBeenCalled()
  })
})

describe('meeting failure and cancellation', () => {
  async function fails(code: string, ms = 2000) {
    const failure = expect(run()).rejects.toThrow(code)
    await vi.advanceTimersByTimeAsync(ms)
    await failure
    expect(deletes()).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  }

  it('does not replay a failed submission or propagate the provider response', async () => {
    http.mockResolvedValueOnce(new Response('signed URL and credentials', { status: 503 }))
    await fails('MEETING_PROVIDER_FAILED')
    expect(http).toHaveBeenCalledOnce()
  })

  it('never interprets a provider task ID as a URL path', async () => {
    http.mockResolvedValueOnce(Response.json({ output: { task_id: '../escape', task_status: 'PENDING' } }))
    await fails('MEETING_SUBMIT_FAILED')
    expect(http).toHaveBeenCalledOnce()
  })

  it.each([
    { task_status: 'FAILED' }, { task_status: 'CANCELED' }, { task_status: 'UNKNOWN' },
    { task_status: 'SUCCEEDED', results: [] },
    { task_status: 'SUCCEEDED', results: [{ ...result, subtask_status: 'FAILED' }, result] },
    { task_status: 'SUCCEEDED', results: [{ transcription_url: resultUrl }] },
    { task_id: 'unexpected', task_status: 'SUCCEEDED', results: [result] },
  ])('checks the task and the first file before downloading %j', async output => {
    http.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(Response.json({ output }))
    await fails('MEETING_TASK_FAILED')
    expect(http).toHaveBeenCalledTimes(2)
  })

  it.each([
    'http://' + resultHost + '/data', 'https://127.0.0.1/data', 'https://example.oss-cn-beijing.aliyuncs.com/data',
    `https://${resultHost}.evil.test/data`, `https://${resultHost}@evil.test/data`,
    `https://user@${resultHost}/data`, `https://${resultHost}:444/data`,
    'https://dashscope-result-sg.oss-ap-southeast-1.aliyuncs.com/data',
  ])('blocks untrusted result origin %s', async transcription_url => {
    http.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(completed({ ...result, transcription_url }))
    await fails('MEETING_UNTRUSTED_RESULT_URL')
    expect(http).toHaveBeenCalledTimes(2)
  })

  it('rejects a redirect response without following it', async () => {
    http.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(completed())
      .mockResolvedValueOnce(Response.redirect('https://example.test/other', 302))
    await fails('MEETING_PROVIDER_FAILED')
    expect(http).toHaveBeenCalledTimes(3)
  })

  it('rejects a declared oversize body and malformed JSON without returning data', async () => {
    for (const response of [
      new Response('{}', { headers: { 'Content-Length': '99999999' } }),
      new Response('{"secret":"unfinished'),
    ]) {
      transport.mockClear()
      http.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(completed()).mockResolvedValueOnce(response)
      await fails('MEETING_PROVIDER_FAILED')
    }
  })

  it('cancels a stream that exceeds the limit even with a false Content-Length', async () => {
    const cancel = vi.fn()
    const chunk = new Uint8Array(1024 * 1024)
    const body = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(chunk) }, cancel })
    http.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(completed())
      .mockResolvedValueOnce(new Response(body, { headers: { 'Content-Length': '10' } }))
    await fails('MEETING_PROVIDER_FAILED')
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('rejects partially labeled output and cleans up instead of returning a partial transcript', async () => {
    const missing = { begin_time: 121_000, end_time: 121_200, text: '这句话也必须保留' }
    http.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(completed())
      .mockResolvedValueOnce(Response.json({ transcripts: [{ sentences: [sentence, missing] }] }))
    await fails('MEETING_INVALID_RESULT')
  })

  it('aborts the dedicated socket and cleans up even if a PUT resolves after cancellation', async () => {
    let finish!: () => void
    transport.mockResolvedValueOnce(acl('private')).mockImplementationOnce(() =>
      new Promise(resolve => { finish = () => resolve({ status: 200 }) }))
    const failure = expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(0)
    const agent = transport.mock.calls[1][1].httpsAgent
    const destroy = vi.spyOn(agent, 'destroy')
    controller.abort()
    await failure
    expect(destroy).toHaveBeenCalled()
    expect(deletes()).toHaveLength(1)
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(deletes()).toHaveLength(2)
    expect(http).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds a hung upload and still deletes the object', async () => {
    transport.mockResolvedValueOnce(acl('private')).mockImplementationOnce(() => new Promise(() => {}))
    const failure = expect(run()).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(90_000)
    await failure
    expect(deletes()).toHaveLength(1)
    expect(http).not.toHaveBeenCalled()
  })

  it('aborts a pending poll delay immediately', async () => {
    const failure = expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(1)
    controller.abort()
    await failure
    expect(http).toHaveBeenCalledOnce()
    expect(deletes()).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('propagates cancellation during a poll request', async () => {
    http.mockResolvedValueOnce(accepted()).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('private request metadata')))
    }))
    const failure = expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(2000)
    controller.abort()
    await failure
    expect(http.mock.calls[1][1]?.signal?.aborted).toBe(true)
    expect(deletes()).toHaveLength(1)
  })

  it('keeps the request deadline alive through a stalled result download', async () => {
    const cancel = vi.fn()
    http.mockResolvedValueOnce(accepted()).mockResolvedValueOnce(completed())
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
    const failure = expect(run()).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(32_000)
    await failure
    expect(cancel).toHaveBeenCalledOnce()
    expect(deletes()).toHaveLength(1)
  })

  it('bounds overall polling and does not resubmit', async () => {
    http.mockImplementation(async () => accepted())
    const failure = expect(run()).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(12 * 60_000)
    await failure
    expect(http.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(deletes()).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds cleanup separately and observes cancellation while deleting', async () => {
    vi.spyOn(OSS.prototype, 'delete').mockImplementationOnce(() => new Promise(() => {}))
    const failure = expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(2000)
    controller.abort()
    await vi.advanceTimersByTimeAsync(5000)
    await failure
    expect(OSS.prototype.delete).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})
