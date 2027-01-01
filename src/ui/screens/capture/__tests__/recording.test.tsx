import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setCurrentLang } from '@/app/currentLang'
import { di } from '@/app/di'
import { useUiStore as store } from '@/app/store'
import Capture from '..'

vi.mock('@/app/di', () => ({
  di: {
    capture: {
      startAudio: vi.fn(async () => {}),
      stopAudio: vi.fn(async () => ({
        ref: 'clip', durationSec: 70, mime: 'audio/webm', blob: new Blob(['audio']),
      })),
      stopCamera: vi.fn(),
    },
    storage: { saveMedia: vi.fn(async () => {}), getMedia: vi.fn(async () => undefined) },
  },
}))
vi.mock('@/adapters/webCapture', () => ({ getMicAnalyser: () => null }))
vi.mock('@/adapters/recordingCheckpoint', () => ({ updateRecordingCheckpoint: vi.fn() }))
vi.mock('@/app/syncEngine', () => ({ maybeStartSync: vi.fn(), stopSync: vi.fn(), syncNow: vi.fn() }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
const host = document.createElement('div')
const find = (selector: string) => host.querySelector(selector)
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
const click = (name: string) => act(async () => { button(name).click() })
const status = () => find('.capture-voice-bar [role="status"]')?.textContent
const timer = () => find('[role="timer"]')?.textContent

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  setCurrentLang('zh')
  store.setState({ ...store.getInitialState(), primeLocation: vi.fn() })
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  vi.useRealTimers()
})

async function show(path = '/capture') {
  await act(async () => { root.render(<MemoryRouter initialEntries={[path]}><Capture /></MemoryRouter>) })
}

it.each(['/capture', '/capture?mode=voice'])('%s 首次进入不开录，点语音后才启动', async path => {
  await show(path)
  expect(di.capture.startAudio).not.toHaveBeenCalled()
  expect(find('.capture-voice-bar')).toBeNull()
  await click('语音')
  expect(di.capture.startAudio).toHaveBeenCalledOnce()
  expect(find('[role="timer"]')?.closest('[role="status"]')).toBeNull()
})

it('按整秒标记并可逐个撤销，新录音不继承上次的书签', async () => {
  await show()
  await click('语音')
  await click('标记重点')
  await click('标记重点')
  expect(status()).toContain('00:00')
  expect(status()).toContain('1 个书签')
  await act(async () => { vi.advanceTimersByTime(5300) })
  await click('标记重点')
  expect(status()).toContain('00:05')
  expect(status()).toContain('2 个书签')
  await click('撤销上一个书签')
  expect(status()).toContain('00:00')
  expect(store.getState().capture.recordingBookmarks).toEqual([0])
  await click('停止录音')
  expect(find('.capture-audio-part')?.textContent).toContain('1 个书签')
  expect(find('.capture-voice-bar')).toBeNull()
  await click('语音')
  expect(timer()).toContain('00:00')
  expect(button('撤销上一个书签')).toBeNull()
  await click('标记重点')
  button('撤销上一个书签').focus()
  await click('撤销上一个书签')
  expect(document.activeElement).toBe(button('标记重点'))
  expect(store.getState().capture.recordingBookmarks).toEqual([])
})

it('按开始时间显示时长，从后台恢复后重新对齐整秒', async () => {
  await store.getState().startRecording()
  const start = store.getState().capture.recordingStartedAt!
  vi.setSystemTime(start + 12_800)
  await show()
  expect(timer()).toContain('00:12')
  await act(async () => { vi.advanceTimersByTime(200) })
  expect(timer()).toContain('00:13')
  vi.setSystemTime(start + 63_100)
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(timer()).toContain('01:03')
  await click('标记重点')
  expect(status()).toContain('01:03')
})

it('英文上限反馈可撤销，录完仅对应片段显示数量', async () => {
  setCurrentLang('en')
  store.getState().addPart({ type: 'audio', ref: 'old', durationSec: 30 })
  await store.getState().startRecording()
  const marks = Array.from({ length: 60 }, (_, index) => index)
  store.setState(s => ({ capture: { ...s.capture, recordingBookmarks: marks } }))
  vi.advanceTimersByTime(60_000)
  await show()
  expect(status()).toContain('00:59')
  expect(status()).toContain('Limit of 60 reached')
  expect(button('Bookmark').disabled).toBe(true)
  expect(button('Stop recording').disabled).toBe(false)
  await click('Undo last bookmark')
  expect(button('Bookmark').disabled).toBe(false)
  expect(status()).toContain('59 bookmarks')
  await click('Stop recording')
  expect(find('[data-media-ref="old"]')?.textContent).not.toContain('bookmark')
  expect(find('[data-media-ref="clip"]')?.textContent).toContain('59 bookmarks')
})
