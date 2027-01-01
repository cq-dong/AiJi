import { describe, it, expect, beforeEach, vi } from 'vitest'
import { builtinStt } from '@/adapters/builtinStt'
import { SessionExpiredError, NotNetworkError } from '@/ports'
import { localSession } from '@/app/session'
import { useAccountStore } from '@/app/accountStore'

const { netState, refreshFn, consumeFn } = vi.hoisted(() => ({
  netState: () => ({ account: { id: 'u1', type: 'network', nickname: 'n', plan: 'free', createdAt: '' } }),
  refreshFn: vi.fn(async () => ({ jwt: 'newjwt', refreshToken: 'r', expiresAt: '2099' })),
  consumeFn: vi.fn(),
}))

vi.mock('@/app/di', () => ({
  di: {
    storage: {
      getMedia: vi.fn(async () => new Blob(['audio'], { type: 'audio/webm' })),
    },
    auth: { refresh: refreshFn },
  },
}))
vi.mock('@/app/accountStore', () => ({
  useAccountStore: { getState: netState },
}))
vi.mock('@/app/quotaStore', () => ({
  useQuotaStore: { getState: () => ({ consume: consumeFn }) },
}))

const okText = (text: string) => (globalThis.fetch = vi.fn(async () =>
  new Response(JSON.stringify({ text }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
) as never)

beforeEach(async () => {
  localStorage.clear()
  localSession.set({ jwt: 'oldjwt', refreshToken: 'r', expiresAt: '2099' })
  vi.clearAllMocks()
  ;(useAccountStore as unknown as { getState: () => unknown }).getState = netState
  const { di } = await import('@/app/di')
  ;(di.storage.getMedia as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    async () => new Blob(['audio'], { type: 'audio/webm' }),
  )
})

describe('builtinStt', () => {
  it('server returns JSON {text} → returns extracted text（服务端契约回归）', async () => {
    // 服务端 stt.ts 契约是 c.json({text})；regression：此前按纯文本 res.text() 读，
    // 条目正文变成 '{"text":"..."}' 字面量。
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ text: '你好世界' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    ) as never
    const out = await builtinStt.transcribe('ref1')
    expect(out).toBe('你好世界')
  })
  it('200 但非 JSON/缺 text → throws 响应格式异常（防守卫被移除）', async () => {
    globalThis.fetch = vi.fn(async () => new Response('not json', { status: 200 })) as never
    await expect(builtinStt.transcribe('ref1')).rejects.toThrow('响应格式异常')
    expect(consumeFn).not.toHaveBeenCalled()
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ text: 123 }), { status: 200 })
    ) as never
    await expect(builtinStt.transcribe('ref1')).rejects.toThrow('响应格式异常')
  })
  it('transcribe succeeds → returns text', async () => {
    okText('transcribed text')
    const out = await builtinStt.transcribe('ref1')
    expect(out).toBe('transcribed text')
  })
  it('request headers contain Authorization: Bearer <jwt>', async () => {
    okText('ok')
    await builtinStt.transcribe('ref1')
    const init = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer oldjwt')
  })
  it('guest account → throws NotNetworkError', async () => {
    const m = await import('@/app/accountStore')
    ;(m.useAccountStore as unknown as { getState: () => unknown }).getState = () => ({ account: { id: 'g', type: 'guest', nickname: 'g', plan: 'guest', createdAt: '' } })
    okText('ok')
    await expect(builtinStt.transcribe('ref1')).rejects.toBeInstanceOf(NotNetworkError)
  })
  it('401 → refresh → retry succeeds (fetch called twice; jwt updated)', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      if (calls === 1) return new Response('', { status: 401 })
      return new Response(JSON.stringify({ text: 'retried text' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as never
    const out = await builtinStt.transcribe('ref1')
    expect(calls).toBe(2)
    expect(out).toBe('retried text')
    expect(localSession.get()?.jwt).toBe('newjwt')
    expect(refreshFn).toHaveBeenCalledOnce()
  })
  it('refresh fails → SessionExpiredError + session cleared', async () => {
    refreshFn.mockRejectedValueOnce(new SessionExpiredError())
    globalThis.fetch = vi.fn(async () => new Response('', { status: 401 })) as never
    await expect(builtinStt.transcribe('ref1')).rejects.toBeInstanceOf(SessionExpiredError)
    expect(localSession.get()).toBeNull()
  })
  it('success consumes stt quota', async () => {
    okText('ok')
    await builtinStt.transcribe('ref1')
    expect(consumeFn).toHaveBeenCalledWith('stt', 5)
  })
  it('uses the measured duration returned by a compatible server', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ text: 'ok', durationSec: 47 }))) as never
    await builtinStt.transcribe('ref1')
    expect(consumeFn).toHaveBeenCalledWith('stt', 47)
  })
  it('preserves structured failure codes for localized, actionable feedback', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'STT_TOO_LONG', message: '音频过长' }), { status: 413 })) as never
    await expect(builtinStt.transcribe('ref1')).rejects.toThrow('STT_TOO_LONG:音频过长')
    expect(consumeFn).not.toHaveBeenCalled()
  })
  it('blob not found → throws', async () => {
    const { di } = await import('@/app/di')
    ;(di.storage.getMedia as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => undefined)
    okText('ok')
    await expect(builtinStt.transcribe('ref1')).rejects.toThrow()
  })
})

describe('整段会议识别', () => {
  it('探测不上传，使用专用地址及实际时长，人数作为可选提示', async () => {
    const turns = [{ speaker: 1, startMs: 0, endMs: 800, text: '你好' }]
    const send = vi.fn().mockResolvedValueOnce(Response.json({ enabled: true }))
      .mockResolvedValueOnce(Response.json({ turns, durationSec: 5 }))
    globalThis.fetch = send
    expect(await builtinStt.meetingAvailable!()).toBe(true)
    expect(send.mock.calls[0][1].body).toBeUndefined()
    const result = await builtinStt.transcribeMeeting!('clip', 3, new AbortController().signal)
    expect(result).toEqual({ turns, durationSec: 5 })
    expect(send.mock.calls[1][0]).toMatch(/\/api\/stt\/meeting$/)
    expect(send.mock.calls[1][1].body.get('speakerCount')).toBe('3')
    expect(consumeFn).toHaveBeenCalledExactlyOnceWith('stt', 5)
  })

  it('旧服务、无效分段和配额不足均不得视为成功', async () => {
    const send = vi.fn().mockResolvedValueOnce(new Response('old backend', {status:404}))
      .mockResolvedValueOnce(Response.json({durationSec: 4, turns: []}))
      .mockResolvedValueOnce(Response.json({error:'AUTH_429'}, {status:429}))
    globalThis.fetch = send
    expect(await builtinStt.meetingAvailable!()).toBe(false)
    const request = () => builtinStt.transcribeMeeting!('clip', undefined, new AbortController().signal)
    await expect(request()).rejects.toThrow('MEETING_INVALID')
    await expect(request()).rejects.toThrow('MEETING_QUOTA')
    expect(send.mock.calls[1][1].body.get('speakerCount')).toBeNull()
    expect(consumeFn).not.toHaveBeenCalled()
  })
})
