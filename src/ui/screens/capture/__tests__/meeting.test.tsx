import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAccountStore } from '@/app/accountStore'
import { setCurrentLang } from '@/app/currentLang'
import { di } from '@/app/di'
import { useQuotaStore } from '@/app/quotaStore'
import { useUiStore as store } from '@/app/store'
import Capture from '..'

vi.mock('@/app/di', () => ({
  di: {
    capture: {
      startAudio: vi.fn(async () => {}),
      stopAudio: vi.fn(async () => ({
        ref: crypto.randomUUID(), durationSec: 12, mime: 'audio/webm', blob: new Blob(['test']),
      })),
      stopCamera: vi.fn(),
    },
    stt: { transcribeMeeting: vi.fn(), transcribe: vi.fn() },
    storage: { saveMedia: vi.fn(async () => {}), getMedia: vi.fn(async () => undefined) },
  },
}))
vi.mock('@/adapters/webCapture', () => ({ getMicAnalyser: () => null }))
vi.mock('@/adapters/recordingCheckpoint', () => ({ updateRecordingCheckpoint: vi.fn() }))
vi.mock('@/app/syncEngine', () => ({ maybeStartSync: vi.fn(), stopSync: vi.fn(), syncNow: vi.fn() }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
let root: Root
const probe = vi.fn<() => Promise<boolean>>()
const start = vi.fn(store.getInitialState().startRecording)
const panel = () => host.querySelector('[role="dialog"]')
const button = (name: string) => Array.from(host.querySelectorAll('button'))
  .find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)
const click = (name: string) => act(async () => { button(name)!.click() })

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  probe.mockReset().mockResolvedValue(true)
  di.stt.meetingAvailable = probe
  setCurrentLang('zh')
  useAccountStore.setState({
    ...useAccountStore.getInitialState(),
    account: { type: 'network', plan: 'free', nickname: 'Test', id: 'test', createdAt: '2026-01-01' },
  })
  useQuotaStore.setState(useQuotaStore.getInitialState())
  const initial = store.getInitialState()
  store.setState({
    ...initial, primeLocation: vi.fn(), startRecording: start,
    settings: { ...initial.settings, keySource: 'builtin' },
  })
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.useRealTimers()
  // None of the capture controls should call a transcription endpoint.
  expect(di.stt.transcribeMeeting).not.toHaveBeenCalled()
  expect(di.stt.transcribe).not.toHaveBeenCalled()
})

async function show() {
  await act(async () => {
    root.render(<StrictMode><MemoryRouter initialEntries={['/capture?mode=voice']}><Capture /></MemoryRouter></StrictMode>)
  })
}

it('首页进入和普通录音不查询会议能力，会议确认后才录制，书签和模式只属于对应片段', async () => {
  await show()
  expect(start).not.toHaveBeenCalled()
  expect(panel()).toBeNull()
  await click('语音')
  expect(start.mock.calls).toEqual([[]])
  await click('停止录音')
  expect(probe).not.toHaveBeenCalled()
  await click('会议录音')
  expect(probe).toHaveBeenCalledOnce()
  expect(button('自动识别')?.getAttribute('aria-pressed')).toBe('true')
  for (const phrase of ['仅本段生效', '同意', '保存后', '云端', '区分说话人', '语音额度', '60 分钟', '25 MB']) {
    expect(panel()?.textContent).toContain(phrase)
  }
  for (const label of ['2 人', '4 人', '3 人']) {
    await click(label)
    expect(button(label)?.getAttribute('aria-pressed')).toBe('true')
  }
  expect(start).toHaveBeenCalledOnce()
  await click('开始会议录音')
  expect(panel()).toBeNull()
  expect(start).toHaveBeenLastCalledWith({ meeting: true, speakerCount: 3 })
  expect(host.querySelector('[role="timer"]')?.textContent).toContain('会议录音中')
  expect(host.querySelector('.capture-interim')?.textContent).toContain('3 人')
  expect(host.textContent).not.toContain('正在转写')
  await click('标记重点')
  await click('停止录音')
  const clips = host.querySelectorAll('.capture-audio-part')
  expect(clips[0].textContent).toContain('语音 · 00:12')
  expect(clips[1].textContent).toContain('会议录音 · 00:12')
  expect(clips[1].textContent).toContain('1 个书签')
  await click('语音')
  expect(start.mock.calls.at(-1)).toEqual([])
  expect(store.getState().capture.recordingMeeting).toBeUndefined()
  expect(probe).toHaveBeenCalledOnce()
})

it('英文更多人数使用准确数字，重开回到自动识别且省略 speakerCount', async () => {
  setCurrentLang('en')
  await show()
  await click('Meeting recording')
  expect(panel()?.textContent).toContain('This clip only')
  expect(panel()?.textContent).toContain('consent')
  const select = panel()!.querySelector<HTMLSelectElement>('select[aria-label="More"]')!
  expect(select.options[1].value).toBe('5')
  expect(select.options[select.options.length - 1].value).toBe('100')
  await act(async () => {
    select.value = '8'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(di.capture.startAudio).not.toHaveBeenCalled()
  await click('Start meeting recording')
  expect(start).toHaveBeenLastCalledWith({ meeting: true, speakerCount: 8 })
  await click('Stop recording')
  expect(host.textContent).toContain('Meeting recording · 00:12')
  await click('Meeting recording')
  expect(button('Detect automatically')?.getAttribute('aria-pressed')).toBe('true')
  await click('Start meeting recording')
  expect(start.mock.calls.at(-1)).toStrictEqual([{ meeting: true }])
  expect(store.getState().capture.recordingMeeting).toEqual({})
})

it('查询期间可退出，旧请求迟到不会解锁新面板或触发录音', async () => {
  let resolve!: (ok: boolean) => void
  probe.mockReturnValueOnce(new Promise<boolean>(done => { resolve = done })).mockResolvedValueOnce(false)
  await show()
  button('会议录音')!.focus()
  await click('会议录音')
  expect(panel()?.textContent).toContain('正在检查')
  expect(button('开始会议录音')).toBeUndefined()
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(panel()).toBeNull()
  expect(document.activeElement).toBe(button('会议录音'))
  await click('会议录音')
  await act(async () => { resolve(true) })
  expect(probe).toHaveBeenCalledTimes(2)
  expect(panel()?.textContent).toContain('暂不可用')
  expect(button('开始会议录音')).toBeUndefined()
  expect(start).not.toHaveBeenCalled()
})

it('拒绝麦克风后重试需重新确认会议，不能悄悄切到普通录音', async () => {
  vi.mocked(di.capture.startAudio).mockRejectedValueOnce(new Error('mic-unavailable'))
  await show()
  await click('会议录音')
  await click('2 人')
  await click('开始会议录音')
  expect(store.getState().capture.micDenied).toBe(true)
  await click('重试')
  expect(probe).toHaveBeenCalledTimes(2)
  expect(start).toHaveBeenCalledOnce()
  expect(button('自动识别')?.getAttribute('aria-pressed')).toBe('true')
  await click('开始会议录音')
  expect(start.mock.calls.at(-1)).toStrictEqual([{ meeting: true }])
  expect(store.getState().capture.recordingMeeting).toEqual({})
})

it('面板打开后切换到 BYOK 也不能开录，关闭后回到普通录音', async () => {
  await show()
  await click('会议录音')
  await click('4 人')
  await act(async () => { store.setState(s => ({ settings: { ...s.settings, keySource: 'byok' } })) })
  expect(panel()?.textContent).toContain('BYOK')
  expect(button('开始会议录音')).toBeUndefined()
  await click('关闭')
  await click('语音')
  expect(start.mock.calls).toEqual([[]])
})

it.each(['未登录', '过期', 'BYOK', '未启用', '接口缺失', '请求失败'])('%s 时不给会议开录选项，仍可普通录音', async reason => {
  if (reason === '未登录') useAccountStore.setState({ account: null })
  if (reason === '过期') useAccountStore.setState({ sessionExpired: true })
  if (reason === 'BYOK') store.setState(s => ({ settings: { ...s.settings, keySource: 'byok' } }))
  if (reason === '未启用') probe.mockResolvedValue(false)
  if (reason === '接口缺失') di.stt.meetingAvailable = undefined
  if (reason === '请求失败') probe.mockRejectedValue(new Error('offline'))
  await show()
  await click('会议录音')
  expect(probe).toHaveBeenCalledTimes(['未启用', '请求失败'].includes(reason) ? 1 : 0)
  expect(panel()?.textContent).toContain('普通录音')
  expect(button('开始会议录音')).toBeUndefined()
  await click('关闭')
  expect(di.capture.startAudio).not.toHaveBeenCalled()
  await click('语音')
  expect(start.mock.calls).toEqual([[]])
})

function setQuota(sttLimitSec: number, sttUsedSec = 0) {
  useQuotaStore.setState({ quota: {
    llmUsed: 0, llmLimit: 10, sttUsedSec, sttLimitSec,
    aggUsed: 0, aggLimit: 10, resetAt: '2099-01-01',
  } })
}

it('面板跟随账户语音额度变化，额度归零时撤下确认按钮', async () => {
  setQuota(120, 45)
  await show()
  await click('会议录音')
  expect(panel()?.textContent).toContain('01:15')
  await act(async () => { useQuotaStore.getState().consume('stt', 75) })
  expect(panel()?.textContent).toContain('语音额度不足')
  expect(button('开始会议录音')).toBeUndefined()
  expect(start).not.toHaveBeenCalled()
})

const notice = () => host.querySelector('.capture-voice-bar__limit')
const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })

it('120 秒额度在第 60 秒提醒，达限后继续录音，书签和超限原声完整保留', async () => {
  setQuota(120)
  await show()
  await click('会议录音')
  await click('开始会议录音')
  const region = notice()!
  expect(region.getAttribute('aria-live')).toBe('polite')
  expect(host.querySelector('[role="timer"]')?.getAttribute('aria-live')).toBe('off')
  await advance(59_999)
  expect(region.textContent).toBe('')
  await advance(1)
  expect(region.textContent).toContain('即将达到转写上限（02:00）')
  const changes = vi.fn()
  const observer = new MutationObserver(changes)
  observer.observe(region, { subtree: true, characterData: true, childList: true })
  await click('标记重点')
  await advance(1_000)
  await advance(58_999)
  expect(changes).not.toHaveBeenCalled()
  expect(host.querySelector('.capture-voice-bar__summary')?.textContent).toContain('01:00')
  await advance(1)
  expect(region.textContent).toContain('本段可能无法转写')
  expect(region.textContent).toContain('保留原声')
  await advance(10_000)
  await click('标记重点')
  expect(changes).toHaveBeenCalledOnce()
  observer.disconnect()
  expect(notice()).toBe(region)
  expect(di.capture.stopAudio).not.toHaveBeenCalled()
  expect(host.querySelector('[role="timer"]')?.textContent).toContain('02:10')
  vi.mocked(di.capture.stopAudio).mockResolvedValueOnce({
    ref: 'long', durationSec: 131, blob: new Blob(['complete']), mime: 'audio/webm',
  })
  await click('停止录音')
  expect(store.getState().capture.parts[0]).toMatchObject({
    type: 'audio', durationSec: 131, bookmarks: [60, 130], meeting: {},
  })
  expect(notice()).toBeNull()
  await click('语音')
  await advance(130_000)
  expect(notice()).toBeNull()
  expect(di.capture.stopAudio).toHaveBeenCalledOnce()
})

it('额度不足一分钟时立即提示，录音期间额度变化按原开录时间重新计算', async () => {
  setCurrentLang('en')
  setQuota(120, 75)
  await show()
  await click('Meeting recording')
  await click('Start meeting recording')
  expect(notice()?.textContent).toContain('Nearing the 00:45 transcription limit')
  await advance(10_000)
  await act(async () => { setQuota(120, 30) })
  expect(notice()?.textContent).toBe('')
  await advance(20_000)
  expect(notice()?.textContent).toContain('01:30')
  await advance(60_000)
  expect(notice()?.textContent).toContain('may not be transcribed')
  expect(notice()?.textContent).toContain('original audio will be kept')
  expect(store.getState().capture.recording).toBe(true)
})

it.each([7200, -1, null])('额度 %s 时按 60 分钟上限提醒，后台恢复后立即校正', async limit => {
  if (limit !== null) setQuota(limit)
  await show()
  await click('会议录音')
  await click('开始会议录音')
  const startedAt = store.getState().capture.recordingStartedAt!
  const resume = (sec: number) => act(async () => {
    vi.setSystemTime(startedAt + sec * 1000)
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await resume(3539)
  expect(notice()?.textContent).toBe('')
  await resume(3540)
  expect(notice()?.textContent).toContain('60:00')
  await resume(3650)
  expect(notice()?.textContent).toContain('已达转写上限')
  expect(di.capture.stopAudio).not.toHaveBeenCalled()
})
