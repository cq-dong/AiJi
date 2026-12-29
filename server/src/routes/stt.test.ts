import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AppEnv } from '../lib/http.js'

const mocks = vi.hoisted(() => ({ convert: vi.fn(), recognize: vi.fn(), reserve: vi.fn(), quota: vi.fn(), refund: vi.fn() }))
vi.mock('../env.js', () => ({ env: { dashscopeKey: 'fake-key', dashscopeModel: 'fake-model' } }))
vi.mock('../lib/quota.js', () => ({ reserveQuota: mocks.reserve, getQuotaForUser: mocks.quota }))
vi.mock('../lib/speech.js', () => ({ transcodeToPcm: mocks.convert, streamAsr: mocks.recognize }))
import stt from './stt.js'

const app = new Hono<AppEnv>()
app.use('*', async (c, next) => { c.set('userId', 'u1'); await next() })
app.route('/api/stt', stt)

function send(bytes = 'audio', signal?: AbortSignal) {
  const form = new FormData()
  form.set('file', new Blob([bytes]), 'test.webm')
  return app.request('/api/stt/transcribe', { method: 'POST', body: form, signal })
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
  expect((await app.request('/api/stt/transcribe', { method: 'POST', body: 'bad' })).status).toBe(400)
  mocks.convert.mockRejectedValueOnce(new Error('STT_TRANSCODE_FAILED'))
  expect((await send()).status).toBe(422)
  expect(mocks.reserve).not.toHaveBeenCalled()
})
