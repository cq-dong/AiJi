import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLang } from '@/app/currentLang'
import { correctTurn } from '@/app/meeting'
import type { UiState } from '@/app/store'
import { meetingTranscript } from '@/domain/meeting'
import type { AudioPart, Entry, MeetingInfo } from '@/domain/types'
import Detail from './index'

const mock = vi.hoisted(() => ({
  ui: {} as UiState,
  location: { key: 'initial', search: '', state: {} as { highlight?: string } },
  acquire: vi.fn(), retry: vi.fn(), rename: vi.fn(), correct: vi.fn(), save: vi.fn(),
  focus: vi.fn(), navigate: vi.fn(), send: vi.fn(),
}))
vi.mock('@/app/store', () => ({
  useUiStore: Object.assign((select: (s: UiState) => unknown) => select(mock.ui), { getState: () => mock.ui }),
}))
vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'note' }), useLocation: () => mock.location, useNavigate: () => mock.navigate,
}))
vi.mock('@/app/mediaCache', () => ({
  acquireMediaUrl: mock.acquire, invalidateMediaUrl: vi.fn(), useMediaRevision: () => '0',
}))
vi.mock('@/app/di', () => ({ di: { storage: { getEntryAi: async () => undefined } } }))
vi.mock('@/adapters/geocoding', () => ({ enrichLocation: vi.fn() }))
vi.mock('@/adapters/zipExport', () => ({ exportEntryZip: vi.fn(), shareEntry: vi.fn(), canShareEntry: () => false }))
vi.mock('@/adapters/fileShare', () => ({ canShareFiles: () => false }))

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function recording(length: number, ref = 'clip'): AudioPart {
  const meeting: MeetingInfo = {
    names: { 100: '林老师' },
    turns: Array.from({ length }, (_, i) => ({
      speaker: i % 2 ? 100 : 1,
      startMs: 4250 + i * 2000, endMs: 5600 + i * 2000,
      text: i === 0 ? '你好' : '第' + i + '句' + ([2, 7, 13].includes(i) ? ' [A+B]' : ''),
    })),
  }
  return { type: 'audio', ref, durationSec: 6 + length * 2, bookmarks: [1], meeting, transcript: meetingTranscript(meeting, 'zh') }
}

describe('meeting detail', () => {
  let host: HTMLDivElement
  let root: Root
  let entry: Entry
  const render = async () => act(async () => { root.render(<Detail />) })
  const rows = () => [...host.querySelectorAll('.detail-turn__text')].map(el => el.textContent)
  const button = (text: string) => {
    const node = [...host.querySelectorAll('button')].find(el => el.textContent === text || el.getAttribute('aria-label') === text)
    expect(node, text).toBeDefined()
    return node!
  }
  const click = async (node: HTMLElement) => act(async () => { node.click() })
  const input = async (selector: string, value: string) => {
    const node = host.querySelector(selector)!
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')!.set!.call(node, value)
      node.dispatchEvent(new Event(node instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    })
  }
  const search = 'input[type="search"]'
  const speakerName = 'input[aria-label="发言人姓名"]'

  beforeEach(() => {
    setCurrentLang('zh')
    vi.resetAllMocks()
    sessionStorage.clear()
    mock.location = { key: 'initial', search: '', state: {} }
    mock.acquire.mockImplementation(async (ref: string) => ({ url: 'blob:' + ref, release: vi.fn() }))
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    entry = { id: 'note', parts: [recording(14)], status: 'ready', createdAt: '2026-12-01', updatedAt: '2026-12-01' }
    mock.ui = {
      entries: [entry], privateEntries: [], settings: { language: 'zh' }, hydrated: true,
      categories: [], tags: [], reminders: [], aiByEntry: {},
      renameMeetingSpeaker: mock.rename, correctMeetingTurn: mock.correct, processEntry: mock.retry, startFocusChat: mock.focus,
      sendMessage: mock.send, updateEntry: mock.save,
    } as unknown as UiState
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    host.remove()
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('plays each sentence, timestamp and bookmark on its own recording with subsecond precision', async () => {
    entry.parts = [recording(2), recording(2, 'second')]
    await render()
    expect(host.textContent).not.toContain('找发言')
    expect(host.querySelector('.detail-transcript')).toBeNull()
    expect(host.querySelectorAll('audio')).toHaveLength(2)
    const [first, second] = host.querySelectorAll('audio')
    await click(button('你好'))
    expect(first.currentTime).toBe(4.25)
    await click(button('从 00:06 回听'))
    expect(first.currentTime).toBe(6.25)
    expect(host.querySelector('[aria-current="true"] .detail-turn__name')?.textContent).toBe('林老师')
    await click(button('从 00:01 播放'))
    expect(first.currentTime).toBe(1)
    expect(first.play).toHaveBeenCalledOnce()
    await click(host.querySelectorAll<HTMLButtonElement>('.detail-turn__text')[3])
    expect(second.currentTime).toBe(6.25)
    expect(vi.mocked(first.pause).mock.contexts).toContain(first)
  })

  it('limits mounted turns, combines literal search and speaker filters, and restores the original page', async () => {
    entry.parts = [recording(1500)]
    await render()
    expect(rows()).toHaveLength(6)
    await click(button('下一页对话'))
    const original = rows()
    expect(original[0]).toBe('第6句')
    await click(button('找发言'))
    await input(search, ' [a+b] ')
    expect(rows()).toEqual(['第2句 [A+B]', '第7句 [A+B]', '第13句 [A+B]'])
    expect(host.querySelectorAll('.detail-match')).toHaveLength(3)
    await input('select', '100')
    expect(rows()).toEqual(['第7句 [A+B]', '第13句 [A+B]'])
    expect(host.textContent).toContain('共 2 句')
    await click(button('第13句 [A+B]'))
    const audio = host.querySelector('audio')!
    expect(audio.currentTime).toBe(30.25)
    await click(button('从 00:18 回听'))
    expect(audio.currentTime).toBe(18.25)
    await input(search, '无结果')
    expect(host.textContent).toContain('没有匹配的发言')
    expect(rows()).toEqual([])
    await input(search, '')
    expect(rows().every(text => Number(text!.match(/\d+/)?.[0]) % 2 === 1)).toBe(true)
    await click(button('下一页对话'))
    expect(rows()[0]).toBe('第13句 [A+B]')
    await click(button('清空筛选'))
    expect(rows()).toEqual(original)
    expect(host.querySelector('audio')).toBe(audio)
    await click(host.querySelector<HTMLButtonElement>('.detail-meeting__toggle')!)
    expect(rows()).toHaveLength(0)
  })

  it('locates a timestamped deep citation, clears filters on a new citation and keeps the selected page', async () => {
    mock.location.state.highlight = '[00:30] 林老师：第13句 [A+B]'
    mock.acquire.mockResolvedValue(null)
    await render()
    expect(host.querySelector('.detail-citation')?.textContent).toBe('第13句 [A+B]')
    expect(button('第13句 [A+B]').disabled).toBe(true)
    await click(button('找发言'))
    await input(search, '第7')
    expect(rows()).toEqual(['第7句 [A+B]'])
    mock.location = { key: 'prefix', search: '', state: { highlight: '[00:04] 发言人 1：你好' } }
    await render()
    expect(host.querySelector(search)).toBeNull()
    expect(host.querySelector('mark')?.textContent).toBe('你好')
    mock.location = { key: 'time', search: '', state: { highlight: '[00:18]' } }
    await render()
    expect(host.querySelector('.detail-turn__time mark')?.textContent).toBe('00:18')
    await click(button('取消高亮'))
    expect(host.querySelector('mark')).toBeNull()
    expect(rows()[0]).toBe('第6句')
  })

  it('highlights adjacent turns across a speaker prefix and renders English controls without duplicating stored text', async () => {
    setCurrentLang('en')
    mock.location.state.highlight = '好\n[00:06] 林老师：第1'
    await render()
    expect([...host.querySelectorAll('mark')].map(node => node.textContent)).toEqual(['好', '第1'])
    expect(host.textContent).not.toContain('发言人 1：你好')
    expect(button('Rename speaker · Speaker 1')).toBeDefined()
    await click(button('Find'))
    await input('select', '1')
    expect(host.textContent).toContain('Matches · 7')
    await click(button('Clear filters'))
    expect(rows()[0]).toBe('你好')
  })

  it('allows cancelling a rename, retaining a failed edit, saving and resetting only that speaker', async () => {
    await render()
    await click(button('重命名发言人 · 发言人 1'))
    await input(speakerName, '临时')
    await click(button('取消'))
    expect(mock.rename).not.toHaveBeenCalled()
    await click(button('重命名发言人 · 发言人 1'))
    await input(speakerName, '  小田  ')
    mock.rename.mockRejectedValueOnce(new Error('disk full'))
    await click(button('保存'))
    expect(host.querySelector('[role=alert]')?.textContent).toContain('保存失败')
    expect(host.querySelector<HTMLInputElement>(speakerName)?.value).toBe('  小田  ')
    await click(button('保存'))
    expect(mock.rename).toHaveBeenLastCalledWith('note', 'clip', 1, '小田')
    expect(host.querySelector('[role=dialog]')).toBeNull()
    await click(button('重命名发言人 · 林老师'))
    await input(speakerName, '   ')
    await click(button('保存'))
    expect(mock.rename).toHaveBeenLastCalledWith('note', 'clip', 100, '')
    expect(mock.save).not.toHaveBeenCalled()
  })

  it('warns before manual edits and detaches only the changed transcript, preserving bookmarks', async () => {
    const changed = recording(2)
    const other = recording(1, 'other')
    entry.parts = [changed, other]
    await render()
    await click(button('手动编辑'))
    expect(host.querySelector('[role=dialog]')?.textContent).toContain('失去发言人分段')
    await input('textarea', '校订稿')
    await click(button('保存'))
    expect(mock.save).toHaveBeenCalledWith('note', { title: undefined, parts: [
      { type: 'audio', ref: 'clip', durationSec: 10, bookmarks: [1], transcript: '校订稿' }, other,
    ] })
    expect(changed.meeting?.turns).toHaveLength(2)
  })

  it('flags merged speakers until corrected and offers the new speaker on the next turn', async () => {
    const clip = recording(3)
    const turns = clip.meeting!.turns!.map(turn => ({ ...turn, speaker: 1 }))
    clip.meeting = { speakerCount: 2, turns, names: { 1: '小林' } }
    clip.transcript = meetingTranscript(clip.meeting, 'zh')
    entry.parts = [clip]
    mock.correct.mockImplementation(async (_id, ref, index, expected, speaker, text) => {
      entry.parts = correctTurn(entry, ref, index, expected, speaker, text)
    })
    await render()
    expect(host.textContent).toContain('预计 2 人，识别出 1 人。点姓名可校对。')
    const chooseSpeaker = async (index: number, label: string) => {
      await click(host.querySelectorAll<HTMLButtonElement>('.detail-turn__name')[index])
      await click(button('校对这句'))
      const select = host.querySelector<HTMLSelectElement>('[role=dialog] select')!
      expect(select.value).toBe('1')
      const option = [...select.options].find(o => o.textContent === label)
      expect(option).toBeDefined()
      await input('[role=dialog] select', option!.value)
      await click(button('保存'))
      await render()
    }
    await chooseSpeaker(1, '新发言人')
    expect(host.textContent).not.toContain('预计')
    expect((entry.parts[0] as AudioPart).meeting?.turns).toEqual([turns[0], { ...turns[1], speaker: 2 }, turns[2]])
    await chooseSpeaker(2, '发言人 2')
    expect([...host.querySelectorAll('.detail-turn__name')].map(el => el.textContent)).toEqual(['小林', '发言人 2', '发言人 2'])
  })

  it('counts distinct speakers in English and stops offering new speakers at 100', async () => {
    setCurrentLang('en')
    const clip = recording(100)
    clip.meeting!.speakerCount = 3
    entry.parts = [clip]
    await render()
    expect(host.textContent).toContain('Expected 3 speakers, detected 2. Tap a name to edit.')
    await click(button('Rename speaker · Speaker 1'))
    await click(button('Edit this turn'))
    expect(host.querySelector('[role=dialog] select')?.textContent).toContain('New speaker')
    await click(button('Cancel'))
    const turns = clip.meeting!.turns!.map((turn, i) => ({ ...turn, speaker: i + 1 }))
    const meeting = { speakerCount: 3, turns }
    entry.parts = [{ ...clip, meeting, transcript: meetingTranscript(meeting, 'en') }]
    await render()
    expect(host.textContent).not.toContain('Expected')
    await click(button('Rename speaker · Speaker 1'))
    await click(button('Edit this turn'))
    expect(host.querySelectorAll('[role=dialog] option')).toHaveLength(100)
    expect(host.querySelector('[role=dialog] select')?.textContent).not.toContain('New speaker')
    expect(button('Save').disabled).toBe(false)
  })

  it('corrects the original turn after filtering in automatic mode, keeping timestamps', async () => {
    const clip = recording(14)
    const original = clip.meeting!.turns![13]
    entry.parts = [clip]
    mock.correct.mockImplementation(async (_id, ref, index, expected, speaker, text) => {
      entry.parts = correctTurn(entry, ref, index, expected, speaker, text)
    })
    await render()
    expect(host.textContent).not.toContain('预计')
    await click(button('找发言'))
    await input(search, '[a+b]')
    await input('select', '100')
    await click(host.querySelectorAll<HTMLButtonElement>('.detail-turn__name')[1])
    expect(button('统一改名').getAttribute('aria-pressed')).toBe('true')
    await click(button('校对这句'))
    expect([...host.querySelectorAll('[role=dialog] option')].map(o => o.textContent)).toEqual(['发言人 1', '林老师', '新发言人'])
    expect(host.querySelector('textarea')?.value).toBe(original.text)
    await input('textarea', '   ')
    expect(button('保存').disabled).toBe(true)
    await input('textarea', '  校订后  ')
    await input('[role=dialog] select', '1')
    await click(button('保存'))
    expect(mock.correct).toHaveBeenCalledExactlyOnceWith('note', 'clip', 13, original, 1, '校订后')
    expect(mock.correct.mock.calls[0][3]).not.toBe(original)
    expect(mock.rename).not.toHaveBeenCalled()
    await render()
    expect(rows()).toEqual(['第7句 [A+B]'])
    await click(button('清空筛选'))
    await input(search, '校订后')
    expect(button('重命名发言人 · 发言人 1')).toBeDefined()
    await click(button('校订后'))
    expect(host.querySelector('audio')?.currentTime).toBe(30.25)
    expect((entry.parts[0] as AudioPart).meeting?.turns?.[13]).toEqual({ ...original, speaker: 1, text: '校订后' })
  })

  it('keeps the opening snapshot on concurrent changes and retains the draft for copying or cancellation', async () => {
    const clip = recording(2)
    entry.parts = [clip]
    await render()
    await click(button('重命名发言人 · 发言人 1'))
    const snapshot = { ...clip.meeting!.turns![0] }
    entry.parts = correctTurn(entry, 'clip', 0, snapshot, 1, '另一端的修改')
    await render()
    await click(button('校对这句'))
    expect(host.querySelector('textarea')?.value).toBe('你好')
    await input('textarea', '本地的修改')
    mock.correct.mockImplementation(async () => correctTurn(entry, 'clip', 0, snapshot, 1, '本地的修改'))
    await click(button('保存'))
    expect(mock.correct).toHaveBeenCalledExactlyOnceWith('note', 'clip', 0, snapshot, 1, '本地的修改')
    expect(host.querySelector('[role=alert]')?.textContent).toContain('这句发言已更新')
    expect(host.querySelector('textarea')?.value).toBe('本地的修改')
    await click(button('取消'))
    expect(rows()[0]).toBe('另一端的修改')
    expect(mock.rename).not.toHaveBeenCalled()
  })

  it.each(['idle', 'offline-pending'] as const)('requires a manual, quota-labelled submission for %s', async status => {
    entry.parts = [{ type: 'audio', ref: 'imported', durationSec: 22, meeting: { speakerCount: 2 } }]
    entry.status = status
    mock.ui.online = false
    await render()
    expect(host.textContent).toContain('联网后请手动提交会议识别')
    expect(button('提交会议识别').disabled).toBe(true)
    mock.ui.online = true
    await render()
    expect(host.textContent).toContain('会议录音待识别，请手动提交')
    expect(host.textContent).not.toContain('AI 处理中')
    expect(host.textContent).toContain('录音将上传云端并扣除语音额度')
    expect(mock.retry).not.toHaveBeenCalled()
    await click(button('提交会议识别'))
    expect(mock.retry).toHaveBeenCalledExactlyOnceWith('note')
    mock.ui.entries = []
    mock.ui.privateUnlocked = true
    mock.ui.privateEntries = [{ ...entry, privateAt: entry.updatedAt }]
    await render()
    expect(host.textContent).not.toMatch(/提交会议识别|重试转写|语音额度/)
  })

  it('shows a pending status and shares the existing retry lock without hiding fallback text', async () => {
    entry.parts = [{ type: 'audio', ref: 'wait', meeting: {}, durationSec: 6, transcript: '临时转写' }]
    entry.status = 'processing'
    await render()
    expect(host.textContent).toContain('正在转写并区分发言人')
    expect(host.textContent).toContain('临时转写')
    expect(host.textContent).not.toContain('重试转写')
    entry.status = 'failed'
    await render()
    mock.retry.mockImplementation(() => new Promise<void>(() => {}))
    const retry = button('重试转写')
    await act(async () => { retry.click(); retry.click() })
    expect(mock.retry).toHaveBeenCalledExactlyOnceWith('note')
    expect(host.textContent).toContain('正在转写并区分发言人')
    expect(host.textContent).not.toContain('重试转写')
  })

  it('opens focused chat without sending and never offers cloud processing in a private recording', async () => {
    mock.focus.mockReturnValue(true)
    entry.parts.push({ type: 'audio', ref: 'pending', durationSec: 10, meeting: {} })
    entry.status = 'failed'
    await render()
    await click(button('会议纪要'))
    expect(mock.focus).toHaveBeenCalledExactlyOnceWith(['note'])
    expect(mock.navigate).toHaveBeenCalledExactlyOnceWith('/chat')
    expect(mock.send).not.toHaveBeenCalled()
    const stale = button('重试转写')
    mock.ui.entries = []
    mock.ui.privateUnlocked = true
    mock.ui.privateEntries = [{ ...entry, privateAt: entry.updatedAt }]
    await click(stale)
    expect(mock.retry).not.toHaveBeenCalled()
    await render()
    await click(button('AI 整理'))
    expect(host.textContent).not.toMatch(/重试|重处理|会议纪要|问这条/)
    expect(host.textContent).toContain('私密录音不会上传转写')
    expect(rows()).toHaveLength(6)
  })
})
