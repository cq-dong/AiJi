import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setCurrentLang } from '@/app/currentLang'
import { di } from '@/app/di'
import { useQuotaStore } from '@/app/quotaStore'
import { useUiStore as store } from '@/app/store'
import Capture from '..'

vi.mock('@/app/di', () => ({
  di: {
    capture: {
      startAudio: vi.fn(async () => {}),
      canPauseAudio: vi.fn(() => true),
      pauseAudio: vi.fn(() => true),
      resumeAudio: vi.fn(() => true),
      stopAudio: vi.fn(async () => ({
        ref: 'clip', durationSec: 6, mime: 'audio/webm', blob: new Blob(['audio']),
      })),
      startCamera: vi.fn(async () => true),
      stopCamera: vi.fn(),
      pickMedia: vi.fn(async () => null),
    },
    storage: { saveMedia: vi.fn(async () => {}), getMedia: vi.fn(async () => undefined), saveDraft: vi.fn() },
    stt: { meetingAvailable: vi.fn(), transcribe: vi.fn(), transcribeMeeting: vi.fn() },
  },
}))
vi.mock('@/adapters/webCapture', () => ({ getMicAnalyser: () => null }))
vi.mock('@/adapters/recordingCheckpoint', () => ({
  updateRecordingCheckpoint: vi.fn(), deleteRecordingCheckpointsForDraft: vi.fn(async () => {}),
}))
vi.mock('@/app/syncEngine', () => ({ maybeStartSync: vi.fn(), stopSync: vi.fn(), syncNow: vi.fn() }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const host = document.createElement('div')
let root: Root
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
const click = (name: string) => act(async () => { button(name).click() })
const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
const timer = () => host.querySelector('[role="timer"]')?.textContent
const controls = () => Array.from(host.querySelectorAll('footer button'), b => b.getAttribute('aria-label'))

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  setCurrentLang('zh')
  useQuotaStore.setState(useQuotaStore.getInitialState())
  const initial = store.getInitialState()
  store.setState({ ...initial, primeLocation: vi.fn(), settings: { ...initial.settings, keySource: 'builtin' } })
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  expect(di.stt.meetingAvailable).not.toHaveBeenCalled()
  expect(di.stt.transcribe).not.toHaveBeenCalled()
  expect(di.stt.transcribeMeeting).not.toHaveBeenCalled()
})

async function show() {
  await act(async () => {
    root.render(<MemoryRouter initialEntries={['/capture?mode=voice']}><Capture /></MemoryRouter>)
  })
}

it('暂停冻结计时和实时提示，撤销后焦点回到继续，恢复后书签对齐原来的整秒', async () => {
  vi.mocked(di.capture.startAudio).mockImplementationOnce(async opts => { opts.onInterim?.('第一句') })
  await show()
  await click('语音')
  expect(controls()).toEqual(['标记重点', '暂停录音', '停止录音'])
  await advance(5_800)
  await click('标记重点')
  await click('暂停录音')
  expect(controls()).toEqual(['撤销上一个书签', '标记重点', '继续录音', '停止录音'])
  expect(button('标记重点').disabled).toBe(true)
  expect(button('停止录音').disabled).toBe(false)
  expect(host.querySelector('.capture-voice-bar__dot, .capture-voice-bar__wave, .capture-interim .animate-pulse')).toBeNull()
  expect(host.textContent).toContain('第一句')
  expect(host.textContent).not.toContain('正在转写')
  await advance(120_100)
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(timer()).toContain('已暂停')
  expect(timer()).toContain('00:05')
  await click('标记重点')
  expect(store.getState().capture.recordingBookmarks).toEqual([5])
  button('撤销上一个书签').focus()
  await click('撤销上一个书签')
  expect(document.activeElement).toBe(button('继续录音'))
  await click('继续录音')
  expect(document.activeElement).toBe(button('暂停录音'))
  expect(host.querySelector('.capture-voice-bar__wave')).toBeTruthy()
  expect(host.textContent).toContain('正在转写')
  await advance(199)
  expect(timer()).toContain('00:05')
  await advance(1)
  expect(timer()).toContain('00:06')
  await click('标记重点')
  expect(store.getState().capture.recordingBookmarks).toEqual([6])
  expect(di.capture.startAudio).toHaveBeenCalledOnce()
  expect(di.capture.resumeAudio).toHaveBeenCalledOnce()
})

it('暂停或继续失败时保留真实状态，暂停中可直接停止并存草稿', async () => {
  setCurrentLang('en')
  vi.mocked(di.capture.pauseAudio!).mockReturnValueOnce(false)
  vi.mocked(di.capture.resumeAudio!).mockReturnValueOnce(false)
  await show()
  await click('Voice')
  await click('Pause recording')
  expect(timer()).toContain('Recording')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t pause')
  expect(button('Bookmark').disabled).toBe(false)
  await advance(2_000)
  await click('Bookmark')
  await click('Pause recording')
  expect(host.querySelector('[role="alert"]')).toBeNull()
  await click('Resume recording')
  expect(timer()).toContain('Paused')
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t resume')
  expect(button('Bookmark').disabled).toBe(true)
  await click('Stop recording')
  expect(di.capture.stopAudio).toHaveBeenCalledOnce()
  expect(di.capture.resumeAudio).toHaveBeenCalledOnce()
  expect(timer()).toBeUndefined()
  await act(async () => { host.querySelector<HTMLButtonElement>('.capture-save-draft')!.click() })
  expect(store.getState().drafts[0].parts).toEqual([expect.objectContaining({ ref: 'clip', bookmarks: [2] })])
})

it.each([true, false])('设备不支持暂停时仍能停止（仅转写 %s）', async transcriptOnly => {
  if (transcriptOnly) {
    vi.mocked(di.capture.stopAudio).mockResolvedValueOnce({ ref: '', durationSec: 1, mime: '' })
  } else vi.mocked(di.capture.canPauseAudio!).mockReturnValue(false)
  vi.mocked(di.capture.startAudio).mockImplementationOnce(async opts => {
    opts.onStarted?.(Date.now(), !transcriptOnly)
    if (transcriptOnly) opts.onFinal?.('只保留文字')
  })
  await show()
  await click('语音')
  expect(controls()).toEqual(transcriptOnly ? ['停止录音'] : ['标记重点', '停止录音'])
  await click('停止录音')
  expect(di.capture.stopAudio).toHaveBeenCalledOnce()
  if (transcriptOnly) expect(store.getState().capture.parts[0]).toMatchObject({ type: 'text', content: '只保留文字' })
})

it.each(['onInterim', 'onFinal'] as const)('收到首段有效文字 %s 才显示转写，不打断正文输入', async event => {
  useQuotaStore.setState({ exhausted: true })
  await show()
  await click('语音')
  const callbacks = vi.mocked(di.capture.startAudio).mock.calls[0][0]
  const preview = () => host.querySelector('.capture-interim')
  const field = host.querySelector<HTMLTextAreaElement>('textarea[name=captureText]')!
  expect(preview()).toBeNull()
  await act(async () => {
    field.focus()
    field.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    field.value = '笔记ni'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    callbacks.onInterim?.('   ')
  })
  expect(preview()).toBeNull()
  expect(timer()).toContain('录音中')
  await act(async () => { callbacks[event]?.('实时文字') })
  expect(preview()?.textContent).toContain('正在转写')
  expect(preview()?.textContent).toContain('实时文字')
  expect(document.activeElement).toBe(field)
  expect(field.value).toBe('笔记ni')
  await act(async () => {
    field.value = '笔记你好'
    field.dispatchEvent(new Event('compositionend', { bubbles: true }))
  })
  expect(store.getState().capture.parts[0]).toMatchObject({ type: 'text', content: '笔记你好' })
})

it('额度用尽且关闭会议时，工具栏和键盘仍允许本地采集，语音仍需点按启动', async () => {
  vi.stubEnv('VITE_AIJI_MEETINGS', 'off')
  useQuotaStore.setState({ exhausted: true })
  await show()
  expect(host.textContent).toContain('保留原件')
  expect(host.textContent).toContain('稍后')
  expect(controls()).toEqual(['语音', '文字', '相机', '相册', '撤销'])
  expect(di.capture.startAudio).not.toHaveBeenCalled()
  await click('相机')
  expect(di.capture.startCamera).toHaveBeenCalledOnce()
  await click('关闭相机')
  await click('相册')
  await act(async () => { host.querySelector<HTMLTextAreaElement>('textarea[name=captureText]')!.focus() })
  expect(controls()).toEqual(['语音', '文字', '相册', '撤销', '收起键盘'])
  await click('相册')
  expect(di.capture.pickMedia).toHaveBeenCalledTimes(2)
  await click('语音')
  expect(di.capture.startAudio).toHaveBeenCalledOnce()
  expect(host.querySelector('.capture-interim')).toBeNull()
  await click('暂停录音')
  await click('继续录音')
  expect(host.querySelector('.capture-interim')).toBeNull()
  await click('停止录音')
  expect(store.getState().capture.parts[0]).toMatchObject({ type: 'audio', ref: 'clip' })
  expect(host.querySelector('.capture-quota-banner')?.textContent).toContain('「完成」保存原件')
})

it('未配置开关时保留会议入口，英文提示可稍后整理，普通录音可用', async () => {
  vi.stubEnv('VITE_AIJI_MEETINGS', undefined)
  setCurrentLang('en')
  useQuotaStore.setState({ exhausted: true })
  await show()
  expect(controls()).toEqual(['Voice', 'Meeting recording', 'Text', 'Camera', 'Gallery', 'Undo'])
  expect(host.textContent).toContain('originals')
  expect(host.textContent).toContain('later')
  await click('Voice')
  expect(di.capture.startAudio).toHaveBeenCalledOnce()
})

it('关闭会议入口仍可显示已有会议，暂停期间冻结限时提示，继续后按有效时长提醒', async () => {
  vi.stubEnv('VITE_AIJI_MEETINGS', 'off')
  await store.getState().startRecording({ meeting: true })
  await show()
  expect(timer()).toContain('会议录音中')
  expect(host.querySelector('.capture-interim')?.textContent).toContain('会议录音')
  await advance(3_539_500)
  await click('暂停录音')
  await advance(90_000)
  const notice = host.querySelector('.capture-voice-bar__limit')!
  expect(notice.textContent).toBe('')
  await click('继续录音')
  await advance(500)
  expect(notice.textContent).toContain('即将达到转写上限')
})
