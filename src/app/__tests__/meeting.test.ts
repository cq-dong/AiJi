import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AudioPart, Entry, MeetingTurn } from '@/domain/types'
import { NEW_MEETING_SPEAKER, normalizeMeeting, meetingTranscript } from '@/domain/meeting'
import { correctTurn } from '@/app/meeting'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { focusEvidence } from '@/app/focusChat'
import { di } from '@/app/di'
import { db } from '@/data/db'
import { useUiStore as store } from '@/app/store'

const owner = getCurrentOwner()
const lang = getCurrentLang()
const get = store.getState
const turns: MeetingTurn[] = [
  { speaker: 1, startMs: 0, endMs: 2170, text: '这周先录两段。' },
  { speaker: 2, startMs: 2200, endMs: 4900, text: '我周三交初稿。' },
  { speaker: 1, startMs: 4900, endMs: 5900, text: '好。' },
]
const clip: AudioPart = { type: 'audio', ref: 'clip', durationSec: 6, bookmarks: [2], meeting: { speakerCount: 2 } }
const note: Entry = {
  id: 'meeting', createdAt: '2026-12-30T01:00:00Z', updatedAt: '2026-12-30T01:00:00Z',
  status: 'processing', parts: [clip],
}
const part = () => get().entries[0].parts[0] as AudioPart
beforeEach(async () => {
  setCurrentOwner('meeting-qa')
  setCurrentLang('zh')
  await db.entries.clear()
  await di.storage.saveEntry(structuredClone(note))
  store.setState({ ...store.getInitialState(), entries: [structuredClone(note)], hydrated: true })
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  vi.spyOn(di.stt, 'transcribe').mockResolvedValue('不应重复转写')
  vi.spyOn(di.stt, 'meetingAvailable').mockResolvedValue(true)
  vi.spyOn(di.stt, 'transcribeMeeting').mockResolvedValue({ turns, durationSec: 6 })
  vi.spyOn(di.llm, 'classify').mockRejectedValue(new Error('classification offline'))
  vi.spyOn(di.storage, 'getSettings').mockResolvedValue({ ...get().settings, keySource: 'builtin' })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setCurrentOwner(owner)
  setCurrentLang(lang)
  store.setState(store.getInitialState(), true)
})

it('识别结果先于分类独立保存，重试和重命名都不重复发送录音', async () => {
  await get().processEntry(note.id, true)
  expect(di.stt.transcribeMeeting).toHaveBeenCalledWith('clip', 2, expect.any(AbortSignal))
  expect(part().meeting?.turns).toEqual(turns)
  expect(part().transcript).toContain('[00:02] 发言人 2：我周三交初稿。')
  expect(part().bookmarks).toEqual([2])
  await get().renameMeetingSpeaker(note.id, 'clip', 1, ' 小林 ')
  expect(part().transcript?.match(/小林/g)).toHaveLength(2)
  expect((await di.storage.getEntry(note.id))?.parts[0]).toEqual(part())
  await get().renameMeetingSpeaker(note.id, 'clip', 1, '')
  expect(part().transcript).toContain('发言人 1')
  await get().processEntry(note.id, false)
  expect(di.stt.transcribeMeeting).toHaveBeenCalledOnce()
  expect(di.stt.transcribe).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('部分成功只补失败的那段，自动队列不重传', async () => {
  const second = { ...clip, ref: 'second' }
  await get().updateEntry(note.id, { parts: [clip, second] })
  vi.mocked(di.stt.transcribeMeeting!).mockResolvedValueOnce({ turns, durationSec: 6 }).mockRejectedValueOnce(new Error('MEETING_QUOTA'))
  await get().processEntry(note.id, true)
  expect(part().meeting?.turns).toEqual(turns)
  expect(get().entries[0].processError).toContain('额度')
  expect(di.llm.classify).not.toHaveBeenCalled()
  await get().retryFailedEntries()
  expect(di.stt.transcribeMeeting).toHaveBeenCalledTimes(2)
  await get().processEntry(note.id, false)
  expect(di.stt.transcribeMeeting).toHaveBeenCalledTimes(3)
  expect(di.stt.transcribeMeeting).toHaveBeenLastCalledWith('second', 2, expect.any(AbortSignal))
})

it('手工编辑保留文字、书签和原声，去掉已失效的对话稿', async () => {
  await get().processEntry(note.id, true)
  await get().updateEntry(note.id, { parts: [{ ...part(), transcript: '编辑修订，周四提交。' }] })
  expect(part().meeting).toBeUndefined()
  expect(part().bookmarks).toEqual([2])
  expect(part().ref).toBe('clip')
  await expect(get().renameMeetingSpeaker(note.id, 'clip', 2, '张三')).rejects.toThrow()
  expect(part().transcript).toBe('编辑修订，周四提交。')
})

it('服务未启用不上传，也不走普通语音兜底', async () => {
  vi.mocked(di.stt.meetingAvailable!).mockResolvedValue(false)
  await get().processEntry(note.id, true)
  expect(get().entries[0].status).toBe('failed')
  expect(part()).toEqual(clip)
  expect(di.stt.transcribeMeeting).not.toHaveBeenCalled()
  expect(di.stt.transcribe).not.toHaveBeenCalled()
  expect(di.llm.classify).not.toHaveBeenCalled()
})

it('切到私密空间时立即取消，迟到的结果不写入也不发送给 AI', async () => {
  let finish!: () => void
  const waiting = new Promise<void>(done => { finish = done })
  const transcribe = vi.mocked(di.stt.transcribeMeeting!).mockImplementationOnce(async () => {
    await waiting
    return { turns, durationSec: 6 }
  })
  const job = get().processEntry(note.id, true)
  await vi.waitFor(() => expect(transcribe).toHaveBeenCalledOnce())
  await get().moveToPrivate(note.id)
  expect(transcribe.mock.calls[0][2].aborted).toBe(true)
  finish()
  await job
  const saved = await di.storage.getEntry(note.id)
  expect(saved?.parts[0]).toEqual(clip)
  expect(saved?.status).toBe('failed')
  expect(get().entries).toHaveLength(0)
  expect(di.llm.classify).not.toHaveBeenCalled()
})

it('导入和响应的说话人、顺序、片段时长及名称均须有效', () => {
  expect(normalizeMeeting({}, 8)).toEqual({})
  expect(normalizeMeeting({ turns, names: { 1: '陈\n清', 4: '未知人' } }, 6)?.names).toEqual({ 1: '陈 清' })
  for (const bad of [
    { speakerCount: 0 }, { turns: [] }, { turns: [{ ...turns[0], speaker: 0 }] },
    { turns: [{ ...turns[0], startMs: 2500 }] }, { turns: [...turns].reverse() },
    { turns: [{ ...turns[0], endMs: 9000 }] }, { turns: [{ ...turns[0], text: ' ' }] },
  ]) expect(normalizeMeeting(bad, 6)).toBeUndefined()
})

it('长会按完整发言节选，保留命中和末尾更正，不附带媒体地址', () => {
  const many = Array.from({length: 1800}, (_, i) => ({speaker: 1, startMs: i * 1800, endMs: i * 1800 + 1500,
    text: i === 430 ? '项目预算已定' : i === 1799 ? '最后更正' : '会议发言。'.repeat(6)}))
  const meeting = { turns: many }
  const long = { ...note, parts: [{ ...clip, ref: 'unknown-path', durationSec: 3600, meeting, transcript: meetingTranscript(meeting, 'zh') }] }
  const { cites } = focusEvidence([long], {}, '项目预算')
  expect(cites[0].textExcerpt).toMatch(/项目预算已定[\s\S]*最后更正/)
  expect(cites[0].textExcerpt.length).toBeLessThanOrEqual(48_000)
  expect(cites[0].textExcerpt).toContain('[…]')
  expect(JSON.stringify(cites)).not.toContain('unknown-path')
})

it('逐句校对只调整选中发言和归属，保留时间轴，拒绝过期快照和伪造发言人', async () => {
  await get().processEntry(note.id, true)
  await get().correctMeetingTurn(note.id, 'clip', 2, turns[2], 2, '周五交改稿。')
  expect(part().meeting?.turns).toEqual([turns[0], turns[1], { ...turns[2], speaker: 2, text: '周五交改稿。' }])
  expect(part().transcript).toContain('[00:04] 发言人 2：周五交改稿。')
  expect(get().entries[0].mediaChangedAt).toBeTruthy()
  await expect(get().correctMeetingTurn(note.id, 'clip', 2, turns[2], 1, '过时修订')).rejects.toThrow()
  await expect(get().correctMeetingTurn(note.id, 'clip', 1, turns[1], 9, '无此人')).rejects.toThrow()
  expect(part().bookmarks).toEqual([2])
  expect(di.stt.transcribeMeeting).toHaveBeenCalledOnce()
})

it('误合并的单句须显式新建发言人，保存后可复用并统一改名', async () => {
  const merged = turns.map(turn => ({ ...turn, speaker: 1 }))
  const meeting = { speakerCount: 2, turns: merged, names: { 1: '小林' } }
  await get().updateEntry(note.id, { parts: [{ ...clip, meeting, transcript: meetingTranscript(meeting, 'zh') }] })
  const correct = (speaker: number) => get().correctMeetingTurn(note.id, 'clip', 1, merged[1], speaker, merged[1].text)
  await expect(correct(2)).rejects.toThrow()
  await correct(NEW_MEETING_SPEAKER)
  expect(part().meeting).toEqual({ ...meeting, turns })
  expect(part().transcript).toContain('[00:02] 发言人 2：我周三交初稿。')
  await expect(correct(NEW_MEETING_SPEAKER)).rejects.toThrow()
  await get().correctMeetingTurn(note.id, 'clip', 2, merged[2], 2, merged[2].text)
  await get().renameMeetingSpeaker(note.id, 'clip', 2, '小陈')
  expect(part().transcript).toBe('[00:00] 小林：这周先录两段。\n[00:02] 小陈：我周三交初稿。\n[00:04] 小陈：好。')
  expect(part().bookmarks).toEqual([2])
  expect((await di.storage.getEntry(note.id))?.parts[0]).toEqual(part())
  expect(di.stt.transcribeMeeting).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

it('自动模式使用空缺编号，不改其他发言人和录音，已有 100 人时拒绝新增', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    speaker: i === 1 ? 1 : i + 1, startMs: i * 1000, endMs: i * 1000 + 900, text: 'Hello',
  }))
  const names = { 1: 'Alex', 100: 'Sam' }
  const meeting = { turns: rows, names }
  const audio = { ...clip, durationSec: 100, meeting, transcript: meetingTranscript(meeting, 'en') }
  const other = { ...clip, ref: 'other' }
  const parts = correctTurn({ ...note, parts: [audio, other] }, 'clip', 1, rows[1], NEW_MEETING_SPEAKER, 'Hi')
  const edited = parts[0] as AudioPart
  expect(edited.meeting).toEqual({ names, turns: [rows[0], { ...rows[1], speaker: 2, text: 'Hi' }, ...rows.slice(2)] })
  expect(edited.transcript).toContain('[00:01] Speaker 2: Hi')
  expect(parts[1]).toEqual(other)
  expect(() => correctTurn({ ...note, parts }, 'clip', 0, rows[0], NEW_MEETING_SPEAKER, 'Hi')).toThrow()
})
