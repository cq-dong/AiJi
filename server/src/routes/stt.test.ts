import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AppEnv } from '../lib/http.js'

const mocks = vi.hoisted(() => ({
  convert: vi.fn(), recognize: vi.fn(), reserve: vi.fn(), quota: vi.fn(), refund: vi.fn(),
  configured: vi.fn(), toMp3: vi.fn(), meeting: vi.fn(),
}))
vi.mock('../env.js', () => ({ env: { dashscopeKey: 'fake-key', dashscopeModel: 'fake-model' } }))
vi.mock('../lib/quota.js', () => ({ reserveQuota: mocks.reserve, getQuotaForUser: mocks.quota }))
vi.mock('../lib/speech.js', () => ({
  transcodeToPcm: mocks.convert, streamAsr: mocks.recognize, transcodeMeetingToMp3: mocks.toMp3,
}))
vi.mock('../lib/meeting.js', () => ({ meetingConfigured: mocks.configured, transcribeMeeting: mocks.meeting }))
vi.mock('../lib/jwt.js', () => ({ verifyAccessToken: async (id: string) => id }))
import { authMiddleware } from '../middleware/auth.js'
import stt from './stt.js'

const app = new Hono<AppEnv>()
app.use('/api/stt/*', authMiddleware)
app.route('/api/stt', stt)

const headers = (user = 'u1') => ({ Authorization: `Bearer ${user}` })
function send(bytes = 'audio', signal?: AbortSignal, user = 'u1') {
  const form = new FormData()
  form.set('file', new Blob([bytes]), 'test.webm')
  return app.request('/api/stt/transcribe', { method: 'POST', body: form, signal, headers: headers(user) })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.convert.mockResolvedValue({ pcm: Buffer.from([0, 0]), durationSec: 2 })
  mocks.recognize.mockResolvedValue(' hello ')
  mocks.reserve.mockReturnValue({ refund: mocks.refund })
  mocks.quota.mockReturnValue({ sttUsedSec: 0, sttLimitSec: 100 })
})
afterEach(() => vi.useRealTimers())

it('rejects empty files without converting or charging', async () => {
  expect((await send('')).status).toBe(400)
  expect(mocks.convert).not.toHaveBeenCalled()
  expect(mocks.reserve).not.toHaveBeenCalled()
})

it('short circuits exhausted quota before CPU conversion', async () => {
  mocks.quota.mockReturnValue({ sttUsedSec: 100, sttLimitSec: 100 })
  expect((await send()).status).toBe(429)
  expect(mocks.convert).not.toHaveBeenCalled()
})

it('charges only measured duration and passes the client signal to every stage', async () => {
  const response = await send()
  expect(await response.json()).toEqual({ text: 'hello', durationSec: 2 })
  expect(mocks.reserve).toHaveBeenCalledWith('u1', { stt: 2 })
  expect(mocks.convert.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
  expect(mocks.recognize.mock.calls[0][3].signal).toBe(mocks.convert.mock.calls[0][1].signal)
  expect(mocks.refund).not.toHaveBeenCalled()
})

it('refunds provider failure and releases the concurrency slot for a retry', async () => {
  mocks.recognize.mockRejectedValueOnce(new Error('provider'))
  expect((await send()).status).toBe(502)
  expect(mocks.refund).toHaveBeenCalledOnce()
  expect((await send()).status).toBe(200)
})

it('rejects same-account overlapping requests instead of spawning more converters', async () => {
  let complete!: (value: { pcm: Buffer; durationSec: number }) => void
  mocks.convert.mockReturnValueOnce(new Promise((resolve) => { complete = resolve }))
  const first = send()
  await vi.waitFor(() => expect(mocks.convert).toHaveBeenCalledOnce())
  const second = await send()
  expect(second.status).toBe(429)
  expect(second.headers.get('retry-after')).toBe('3')
  complete({ pcm: Buffer.from([0, 0]), durationSec: 1 })
  expect((await first).status).toBe(200)
  expect((await send()).status).toBe(200)
})

it('does not charge a conversion completed after cancellation', async () => {
  const controller = new AbortController()
  mocks.convert.mockImplementationOnce(async () => {
    controller.abort()
    return { pcm: Buffer.from([0, 0]), durationSec: 1 }
  })
  expect((await send('audio', controller.signal)).status).toBe(499)
  expect(mocks.reserve).not.toHaveBeenCalled()
  expect(mocks.recognize).not.toHaveBeenCalled()
})

it('refunds cancellation even if a provider incorrectly returns late success', async () => {
  const controller = new AbortController()
  mocks.recognize.mockImplementationOnce(async () => { controller.abort(); return 'too late' })
  expect((await send('audio', controller.signal)).status).toBe(499)
  expect(mocks.refund).toHaveBeenCalledOnce()
})

it('rejects malformed multipart and returns a user-input error for undecodable audio', async () => {
  expect((await app.request('/api/stt/transcribe', { method: 'POST', body: 'bad', headers: headers() })).status).toBe(400)
  mocks.convert.mockRejectedValueOnce(new Error('STT_TRANSCODE_FAILED'))
  expect((await send()).status).toBe(422)
  expect(mocks.reserve).not.toHaveBeenCalled()
})

it('keeps the ordinary 30 minute error and retry policy', async () => {
  mocks.convert.mockRejectedValueOnce(new Error('STT_TOO_LONG'))
  const long = await send()
  expect(long.status).toBe(413)
  expect(await long.json()).toMatchObject({ error: 'STT_TOO_LONG', message: expect.stringContaining('30') })
  expect(mocks.reserve).not.toHaveBeenCalled()
  mocks.recognize.mockRejectedValueOnce(new Error('STT_CONNECTION_CLOSED'))
  expect(await (await send()).json()).toEqual({ text: 'hello', durationSec: 2 })
  expect(mocks.recognize).toHaveBeenCalledTimes(2)
  expect(mocks.configured).not.toHaveBeenCalled()
  expect(mocks.toMp3).not.toHaveBeenCalled()
})

describe('meeting recognition', () => {
  const path = '/api/stt/meeting'
  const mp3 = Buffer.from('whole compressed audio')
  const turn = { speaker: 1, startMs: 0, endMs: 1200, text: '你好' }
  function meeting(options: { count?: string; user?: string; signal?: AbortSignal; file?: Blob } = {}) {
    const form = new FormData()
    form.set('file', options.file ?? new Blob(['audio']), 'test.webm')
    if (options.count !== undefined) form.set('speakerCount', options.count)
    return app.request(path, { method: 'POST', headers: headers(options.user), body: form, signal: options.signal })
  }

  beforeEach(() => {
    mocks.configured.mockReturnValue(true)
    mocks.toMp3.mockResolvedValue({ mp3, durationSec: 2 })
    mocks.meeting.mockResolvedValue([turn])
  })

  it('protects discovery and upload and checks availability before reading or charging', async () => {
    for (const method of ['GET', 'POST']) expect((await app.request(path, { method })).status).toBe(401)
    expect(mocks.configured).not.toHaveBeenCalled()
    expect(await (await app.request(path, { headers: headers() })).json()).toEqual({ enabled: true })
    mocks.configured.mockReturnValue(false)
    expect(await (await app.request(path, { headers: headers() })).json()).toEqual({ enabled: false })
    const result = await meeting()
    expect(result.status).toBe(503)
    expect(await result.json()).toMatchObject({ error: 'MEETING_UNAVAILABLE' })
    expect(mocks.quota).not.toHaveBeenCalled()
    expect(mocks.toMp3).not.toHaveBeenCalled()
    expect(mocks.meeting).not.toHaveBeenCalled()
  })

  it.each([undefined, '2', '100'])('sends one complete MP3 with count %s and bills measured seconds', async (count) => {
    mocks.quota.mockReturnValue({ sttUsedSec: 0, sttLimitSec: 3600 })
    mocks.toMp3.mockResolvedValueOnce({ mp3, durationSec: 3600 })
    const turns = [turn, { speaker: 2, startMs: 3599000, endMs: 3602000, text: '再见' }]
    mocks.meeting.mockResolvedValueOnce(turns)
    const response = await meeting({ count })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ turns, durationSec: 3600 })
    expect(mocks.toMp3).toHaveBeenCalledWith(Buffer.from('audio'), expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(mocks.meeting).toHaveBeenCalledOnce()
    expect(mocks.meeting).toHaveBeenCalledWith(mp3, {
      signal: mocks.toMp3.mock.calls[0][1].signal, speakerCount: count === undefined ? undefined : Number(count),
    })
    expect(mocks.reserve).toHaveBeenCalledWith('u1', { stt: 3600 })
    expect(mocks.refund).not.toHaveBeenCalled()
    expect(mocks.recognize).not.toHaveBeenCalled()
    expect(mocks.convert).not.toHaveBeenCalled()
  })

  it.each(['1', '101', '2.5', '2e1', '3people', ''])('rejects speakerCount %j before conversion', async (count) => {
    expect((await meeting({ count })).status).toBe(400)
    expect(mocks.toMp3).not.toHaveBeenCalled()
    expect(mocks.reserve).not.toHaveBeenCalled()
  })

  it('applies file and duration limits before charging', async () => {
    expect((await meeting({ file: new Blob([]) })).status).toBe(400)
    const file = new Blob([new Uint8Array(25 * 1024 * 1024 + 1)])
    const oversized = await meeting({ file })
    expect(oversized.status).toBe(413)
    expect(await oversized.json()).toMatchObject({ error: 'STT_TOO_LARGE' })
    expect(mocks.toMp3).not.toHaveBeenCalled()
    mocks.toMp3.mockRejectedValueOnce(new Error('STT_TOO_LONG'))
    const long = await meeting()
    expect(long.status).toBe(413)
    expect(await long.json()).toMatchObject({ error: 'MEETING_TOO_LONG', message: expect.stringContaining('60') })
    expect(mocks.reserve).not.toHaveBeenCalled()
    expect(mocks.meeting).not.toHaveBeenCalled()
  })

  it('checks available quota before decoding and reserves before contacting the provider', async () => {
    mocks.quota.mockReturnValueOnce({ sttUsedSec: 100, sttLimitSec: 100 })
    expect((await meeting()).status).toBe(429)
    expect(mocks.toMp3).not.toHaveBeenCalled()
    mocks.reserve.mockReturnValueOnce(null)
    expect((await meeting()).status).toBe(429)
    expect(mocks.reserve).toHaveBeenCalledWith('u1', { stt: 2 })
    expect(mocks.meeting).not.toHaveBeenCalled()
    expect(mocks.refund).not.toHaveBeenCalled()
  })

  it.each([
    { turns: [] }, { turns: [turn, { ...turn, endMs: 4001 }] }, { turns: [{ ...turn, endMs: NaN }] },
  ])('refunds invalid provider turns $turns', async ({ turns }) => {
    mocks.meeting.mockResolvedValueOnce(turns)
    const response = await meeting()
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ error: 'MEETING_INVALID' })
    expect(mocks.refund).toHaveBeenCalledOnce()
  })

  it('refunds a failed job once without replaying it and frees the meeting slot', async () => {
    mocks.meeting.mockRejectedValueOnce(new Error('STT_CONNECTION_CLOSED'))
    expect((await meeting()).status).toBe(502)
    expect(mocks.meeting).toHaveBeenCalledOnce()
    expect(mocks.refund).toHaveBeenCalledOnce()
    expect((await meeting()).status).toBe(200)
  })

  it.each([
    ['MEETING_TOO_LONG', 413, 'MEETING_TOO_LONG'],
    ['MEETING_NOT_CONFIGURED', 503, 'MEETING_UNAVAILABLE'],
    ['MEETING_NO_SPEAKERS', 502, 'MEETING_INVALID'],
  ] as const)('refunds and maps a provider-side %s', async (reason, status, error) => {
    mocks.meeting.mockRejectedValueOnce(new Error(reason))
    const response = await meeting()
    expect(response.status).toBe(status)
    expect(await response.json()).toMatchObject({ error })
    expect(mocks.refund).toHaveBeenCalledOnce()
  })

  it('shares per-user slots in both directions and admits only one meeting per process', async () => {
    let finish!: () => void
    mocks.toMp3.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ mp3, durationSec: 2 }) }))
    const first = meeting()
    await vi.waitFor(() => expect(mocks.toMp3).toHaveBeenCalledOnce())
    expect((await send()).status).toBe(429)
    const busy = await meeting({ user: 'u2' })
    expect(busy.status).toBe(429)
    expect(busy.headers.get('retry-after')).toBe('3')
    expect((await send('audio', undefined, 'u2')).status).toBe(200)
    expect(mocks.toMp3).toHaveBeenCalledOnce()
    finish()
    expect((await first).status).toBe(200)
    mocks.recognize.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve('ok') }))
    const ordinary = send()
    await vi.waitFor(() => expect(mocks.recognize).toHaveBeenCalledTimes(2))
    expect((await meeting()).status).toBe(429)
    expect((await meeting({ user: 'u2' })).status).toBe(200)
    finish()
    expect((await ordinary).status).toBe(200)
  })

  it('does not charge cancelled conversions and refunds a late provider success', async () => {
    const first = new AbortController()
    mocks.toMp3.mockImplementationOnce(async () => { first.abort(); return { mp3, durationSec: 2 } })
    expect((await meeting({ signal: first.signal })).status).toBe(499)
    expect(mocks.reserve).not.toHaveBeenCalled()
    const second = new AbortController()
    mocks.meeting.mockImplementationOnce(async () => { second.abort(); return [turn] })
    expect((await meeting({ signal: second.signal })).status).toBe(499)
    expect(mocks.meeting.mock.calls[0][1].signal.aborted).toBe(true)
    expect(mocks.refund).toHaveBeenCalledOnce()
  })

  it('aborts at the shared 12-minute deadline and refunds the original reservation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let started!: (signal: AbortSignal) => void
    const ready = new Promise<AbortSignal>(resolve => { started = resolve })
    mocks.meeting.mockImplementationOnce((_mp3, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      started(signal)
    }))
    const response = meeting()
    const signal = await ready
    await vi.advanceTimersByTimeAsync(12 * 60_000 - 1)
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect((await response).status).toBe(504)
    expect(mocks.refund).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
