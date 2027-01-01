import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLang } from '@/app/currentLang'
import { setCurrentOwner } from '@/app/currentOwner'
import { readPlaybackProgress, savePlaybackProgress } from '@/adapters/playbackProgress'
import type { UiState } from '@/app/store'
import type { AudioPart, Entry } from '@/domain/types'
import Detail from './index'

const mock = vi.hoisted(() => ({ ui: {} as UiState, acquire: vi.fn() }))
vi.mock('@/app/store', () => ({
  useUiStore: Object.assign((select: (s: UiState) => unknown) => select(mock.ui), { getState: () => mock.ui }),
}))
vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'note' }), useLocation: () => ({ key: 'visit', search: '' }), useNavigate: () => vi.fn(),
}))
vi.mock('@/app/mediaCache', () => ({
  acquireMediaUrl: mock.acquire, invalidateMediaUrl: vi.fn(), useMediaRevision: () => '0',
}))
vi.mock('@/app/di', () => ({ di: { storage: { getEntryAi: async () => undefined } } }))
vi.mock('@/adapters/geocoding', () => ({ enrichLocation: vi.fn() }))
vi.mock('@/adapters/zipExport', () => ({ exportEntryZip: vi.fn(), shareEntry: vi.fn(), canShareEntry: () => false }))
vi.mock('@/adapters/fileShare', () => ({ canShareFiles: () => false }))

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
const key = { ownerId: 'local', entryId: 'note', mediaRef: 'voice' }
const saved = () => readPlaybackProgress(key, 300)

describe('long recordings in detail', () => {
  let host: HTMLDivElement
  let root: Root
  let part: AudioPart
  let entry: Entry
  const render = async () => act(async () => { root.render(<Detail />) })
  const leave = async () => act(async () => { root.render(null) })
  const audio = () => host.querySelector('audio')!
  const resume = () => host.querySelector<HTMLButtonElement>('.detail-audio__resume')
  const button = (name: string) => {
    const found = [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)
    expect(found, name).toBeDefined()
    return found!
  }
  const click = async (name: string) => act(async () => { button(name).click() })
  const notify = async (event: string, time: number) => act(async () => {
    audio().currentTime = time
    audio().dispatchEvent(new Event(event))
  })

  beforeEach(() => {
    setCurrentLang('zh')
    localStorage.clear()
    mock.acquire.mockReset().mockResolvedValue({ url: 'blob:voice', release: vi.fn() })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    part = { type: 'audio', ref: 'voice', durationSec: 300, bookmarks: [20, 75], transcript: 'Only in the note' }
    entry = { id: 'note', parts: [part], status: 'ready', createdAt: '2026-12-01', updatedAt: '2026-12-01' }
    mock.ui = {
      entries: [entry], privateEntries: [], settings: { language: 'zh' }, hydrated: true,
      categories: [], tags: [], reminders: [], aiByEntry: {},
    } as unknown as UiState
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    vi.restoreAllMocks()
    localStorage.clear()
    setCurrentOwner('local')
    setCurrentLang('zh')
  })

  it('clamps skips, cycles all speeds on the same player and never starts sound to adjust either', async () => {
    await render()
    const clip = audio()
    expect(host.querySelectorAll('audio')).toHaveLength(1)
    await click('前进 10 秒')
    expect(clip.currentTime).toBe(10)
    clip.currentTime = 6
    await click('回退 10 秒')
    expect(clip.currentTime).toBe(0)
    for (const rate of [1.25, 1.5, 2, 0.75, 1]) {
      await click('切换倍速，当前 ' + clip.playbackRate + '×')
      expect(clip.playbackRate).toBe(rate)
    }
    expect(clip.play).not.toHaveBeenCalled()
    await click('播放')
    Object.defineProperty(clip, 'duration', { value: 190.5 })
    clip.currentTime = 185
    await click('前进 10 秒')
    expect(clip.currentTime).toBe(190.5)
    await click('回退 10 秒')
    expect(clip.currentTime).toBe(180.5)
    expect(audio()).toBe(clip)
    expect(clip.play).toHaveBeenCalledOnce()
    expect(clip.pause).not.toHaveBeenCalled()
  })

  it('flushes the final second on leaving and offers an explicit, non-seeking resume across untouched visits', async () => {
    await render()
    await click('播放')
    await notify('timeupdate', 131)
    await notify('timeupdate', 134.9)
    expect(saved()).toBe(131)
    await leave()
    expect(saved()).toBe(134)
    await render()
    await notify('timeupdate', 0)
    await leave()
    await render()
    expect(audio().currentTime).toBe(0)
    expect(audio().play).toHaveBeenCalledOnce()
    await click('从 02:14 继续')
    expect(audio().currentTime).toBe(134)
    expect(audio().play).toHaveBeenCalledTimes(2)
    expect(resume()).toBeNull()
    await notify('pause', 137.5)
    expect(saved()).toBe(137)
  })

  it('keeps the start button independent and gives priority to bookmarks, timed speech and manual seeking', async () => {
    part.meeting = { turns: [{ text: '测试发言', startMs: 43250, endMs: 47000, speaker: 1 }] }
    savePlaybackProgress(key, 134, 300)
    await render()
    await click('从 01:15 播放')
    expect(audio().currentTime).toBe(75)
    expect(resume()).toBeNull()
    await leave()
    await render()
    expect(resume()?.textContent).toBe('从 01:15 继续')
    await click('测试发言')
    expect(audio().currentTime).toBe(43.25)
    expect(resume()).toBeNull()
    await leave()
    await render()
    expect(resume()?.textContent).toBe('从 00:43 继续')
    const range = host.querySelector<HTMLInputElement>('[aria-label="播放位置"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, '88')
      range.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await notify('loadedmetadata', 88)
    expect(range.getAttribute('aria-valuetext')).toBe('01:28 / 05:00')
    expect(audio().play).toHaveBeenCalledTimes(2)
    expect(resume()).toBeNull()
    await leave()
    await render()
    expect(resume()?.textContent).toBe('从 01:28 继续')
    await click('播放')
    expect(audio().currentTime).toBe(0)
    expect(resume()).toBeNull()
  })

  it('clears near the end or on ended and ignores late media events even with an infinite WebM duration', async () => {
    await render()
    Object.defineProperty(audio(), 'duration', { value: Infinity })
    await click('播放')
    await notify('timeupdate', 289)
    expect(saved()).toBe(289)
    await notify('timeupdate', 290)
    expect(saved()).toBeUndefined()
    await click('回退 10 秒')
    expect(saved()).toBe(280)
    await notify('ended', 280)
    await notify('pause', 280)
    await notify('timeupdate', 280)
    await leave()
    expect(saved()).toBeUndefined()
    await render()
    expect(resume()).toBeNull()
  })

  it('keeps short audio light, follows corrected metadata and degrades to retry on decode failure', async () => {
    part.durationSec = 59
    await render()
    expect(host.querySelector('.detail-audio__tools')).toBeNull()
    await click('从 00:20 播放')
    expect(saved()).toBeUndefined()
    Object.defineProperty(audio(), 'duration', { value: 300 })
    await notify('durationchange', 20)
    await click('前进 10 秒')
    expect(saved()).toBe(30)
    await notify('error', 30)
    expect(host.textContent).toContain('音频暂不可用')
    expect(host.querySelector('.detail-audio__tools, audio')).toBeNull()
    await click('重试')
    expect(audio().play).toHaveBeenCalledOnce()
    expect(button('播放').disabled).toBe(false)
  })

  it.each([45, 140])('rechecks decoded duration %i before accepting a stale resume button', async duration => {
    savePlaybackProgress(key, 134, 300)
    await render()
    Object.defineProperty(audio(), 'duration', { value: duration })
    await click('从 02:14 继续')
    expect(audio().play).not.toHaveBeenCalled()
    expect(audio().currentTime).toBe(0)
    expect(resume()).toBeNull()
    expect(saved()).toBeUndefined()
  })

  it('does not play or seek on a speed error and gives each recording its own position and speed', async () => {
    entry.parts.push({ ...part, ref: 'second', bookmarks: [90] })
    savePlaybackProgress(key, 134, 300)
    await render()
    const [first, second] = host.querySelectorAll('audio')
    vi.spyOn(first, 'playbackRate', 'set').mockImplementationOnce(() => { throw new Error('unsupported') })
    await click('切换倍速，当前 1×')
    expect(host.querySelector('[role=alert]')?.textContent).toBe('暂时无法切换倍速。')
    expect(first.play).not.toHaveBeenCalled()
    expect(first.currentTime).toBe(0)
    await click('切换倍速，当前 1×')
    expect(first.playbackRate).toBe(1.25)
    expect(second.playbackRate).toBe(1)
    await click('从 02:14 继续')
    expect(document.activeElement).toBe(host.querySelector('input[type=range]'))
    await click('从 01:30 播放')
    expect(first.currentTime).toBe(134)
    expect(second.currentTime).toBe(90)
    await leave()
    await render()
    expect([...host.querySelectorAll('.detail-audio__resume')].map(el => el.textContent)).toEqual(['从 02:14 继续', '从 01:30 继续'])
  })

  it('uses the same history in source view and provides English button names', async () => {
    await render()
    await click('从 00:20 播放')
    await click('更多')
    await click('原态')
    expect(resume()?.textContent).toBe('从 00:20 继续')
    setCurrentLang('en')
    await render()
    await click('Change playback speed, currently 1×')
    await click('Resume at 00:20')
    await click('Forward 10 seconds')
    expect(audio().currentTime).toBe(30)
    await click('Back 10 seconds')
    expect(audio().currentTime).toBe(20)
    expect(audio().playbackRate).toBe(1.25)
  })

  it('forgets public stops on a move to private and never persists private playback even when unlocked', async () => {
    savePlaybackProgress(key, 134, 300)
    await render()
    await click('从 02:14 继续')
    mock.ui.entries = []
    mock.ui.privateUnlocked = true
    mock.ui.privateEntries = [{ ...entry, privateAt: entry.updatedAt }]
    await notify('timeupdate', 171)
    expect(saved()).toBe(134)
    await render()
    expect(resume()).toBeNull()
    expect(saved()).toBeUndefined()
    await click('从 01:15 播放')
    await click('前进 10 秒')
    expect(audio().currentTime).toBe(85)
    await notify('timeupdate', 140)
    await notify('pause', 143)
    await leave()
    expect(saved()).toBeUndefined()
  })

  it('does not write from a deleted note or a replaced clip, including during unmount', async () => {
    await render()
    await click('播放')
    entry.parts = [{ ...part, ref: 'new' }]
    await notify('timeupdate', 125)
    await render()
    expect(saved()).toBeUndefined()
    await click('播放')
    entry.deletedAt = entry.updatedAt
    await notify('timeupdate', 150)
    await leave()
    expect(readPlaybackProgress({ ...key, mediaRef: 'new' }, 300)).toBeUndefined()
  })

  it('rejects stale events across owner changes and flushes pagehide for the active owner only', async () => {
    await render()
    await click('播放')
    await notify('timeupdate', 132)
    audio().currentTime = 134.5
    window.dispatchEvent(new Event('pagehide'))
    expect(saved()).toBe(134)
    setCurrentOwner('other-test-owner')
    await notify('timeupdate', 211)
    await render()
    expect(resume()).toBeNull()
    expect(audio().currentTime).toBe(0)
    await click('从 00:20 播放')
    expect(readPlaybackProgress({ ...key, ownerId: 'other-test-owner' }, 300)).toBe(20)
    expect(saved()).toBe(134)
  })
})
