import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '@/domain/types'
import { useUiStore as store } from '@/app/store'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { di } from '@/app/di'
import { db } from '@/data/db'
import { focusEvidence } from '@/app/focusChat'
import { normalizeBookmarks } from '@/domain/audioBookmarks'

const current = getCurrentOwner()
const owner = 'reading-room'
const get = store.getState
function note(id: string, text: string): Entry {
  const now = '2026-11-10T04:05:06Z'
  return { id, ownerId: owner, createdAt: now, updatedAt: now, title: text, status: 'ready',
    parts: [{ type: 'text', content: text }] }
}
const notes = [note('n1','先在北门碰面'), note('n2','改到南门集合'), note('n3','不应传出的文字')]
beforeEach(async () => {
  setCurrentOwner(owner)
  await db.conversations.clear()
  store.setState({ ...store.getInitialState(), entries: notes, online: true, hydrated: true })
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setCurrentOwner(current)
  store.setState(store.getInitialState(), true)
})

it('固定记录会话跳过意图、联网、其他笔记与记忆，重开后仍按原选择顺序追问', async () => {
  const parse = vi.spyOn(di.llm, 'parseChatIntent')
  const remember = vi.spyOn(di.llm, 'extractMemory')
  const answer = vi.spyOn(di.llm, 'answerChat').mockResolvedValue({ answer: '改在南门（见 n2）。', citedEntryIds: ['n2', 'n3'] })
  expect(get().startFocusChat(['n2', 'n1'])).toBe(true)
  const id = get().conversation!.id
  expect(await di.storage.getConversation(id)).toBeUndefined()
  expect(answer).not.toHaveBeenCalled()
  await get().sendMessage('比较这两次讨论')
  expect(get().conversation!.messages.at(-1)?.citedEntryIds).toEqual(['n2'])
  get().newConversation()
  await get().loadConversation(id)
  expect(get().conversation?.focusEntryIds).toEqual(['n2', 'n1'])
  await get().sendMessage('记住它，再联网搜一下')
  expect(parse).not.toHaveBeenCalled()
  expect(remember).not.toHaveBeenCalled()
  expect(answer).toHaveBeenCalledTimes(2)
  for (const [payload] of answer.mock.calls) {
    expect(payload.selectedOnly).toBe(true)
    expect(payload.cites.map(c => c.id)).toEqual(['n2', 'n1'])
    expect(JSON.stringify(payload)).not.toContain('不应传出的文字')
  }
  expect(answer.mock.calls[1][0].conversation).toHaveLength(2)
  expect(fetch).not.toHaveBeenCalled()
})

it('缺失、私密、重复、异账号和超量选择均不可启动，已开启的会话不得回退到全库', async () => {
  store.setState({ entries: [...notes, { ...note('x', 'x'), privateAt: 'today' },
    { ...note('y', 'y'), ownerId: 'other' }, { ...note('z', 'z'), deletedAt: 'today' },
    ...Array.from({ length: 9 }, (_, i) => note(String(i),'a'))] })
  for (const ids of [[], ['absent'], ['x'], ['y'], ['z'], ['n1', 'n1'], Array.from({ length: 9 }, (_, i) => String(i))]) {
    expect(get().startFocusChat(ids)).toBe(false)
  }
  const answer = vi.spyOn(di.llm, 'answerChat')
  get().startFocusChat(['n1','n2'])
  store.setState({ entries: notes.slice(1) })
  await get().sendMessage('还能看到吗')
  expect(answer).not.toHaveBeenCalled()
  expect(get().conversation?.messages.at(-1)?.error).toBe(true)
})

it('读取长转写的头尾和命中段，避免上传坐标、原附件或存储引用', () => {
  const long = note('book', '会议记录')
  long.parts = [{ type: 'audio', ref: 'sensitive-path', durationSec: 218,
    transcript: '第一段' + '上'.repeat(16500) + '预算额度三千元' + '下'.repeat(9800) + '最后一段' }]
  long.location = { lat: 10, lng: 20, address: '不需要的地址' }
  const result = focusEvidence([long], {}, '预算额度')
  expect(result.cites[0].textExcerpt).toMatch(/第一段[\s\S]*预算额度三千元[\s\S]*最后一段/)
  expect(JSON.stringify(result.cites)).not.toMatch(/sensitive-path|不需要的地址/)
  expect(result.cites[0].textExcerpt.length).toBeLessThan(12100)
})

it('过滤超出音频时长、重复及无效的书签', () => {
  expect(normalizeBookmarks([12, 1.5, 3, -1, 3, 0, '7', NaN, 10], 10)).toEqual([0, 3])
  expect(normalizeBookmarks(Array.from({ length: 100 }, (_, i) => i), 100)).toHaveLength(60)
})

it('待办可以勾选、重新载入并继续追问，原回答原文不变', async () => {
  const source = '本周\n\n- [ ] 约店主\n- [x] 取票'
  const answer = vi.spyOn(di.llm, 'answerChat').mockResolvedValue({ answer: source, citedEntryIds: ['n1'] })
  get().startFocusChat(['n1'])
  await get().sendMessage('整理待办')
  const conv = get().conversation!
  await get().setChatTask(conv.messages.at(-1)!, 1, true)
  expect(get().conversation!.messages.at(-1)!.taskChecks).toBeUndefined()
  await get().setChatTask(conv.messages.at(-1)!, 3, true)
  get().newConversation()
  await get().loadConversation(conv.id)
  const message = get().conversation!.messages.at(-1)!
  expect(message.content).toBe(source)
  expect(message.taskChecks).toEqual({ 3: true })
  await get().sendMessage('还有什么没做？')
  expect(answer.mock.calls[1][0].conversation.at(-1)?.content).toContain('- [x] 约店主')
})

it('进度保存失败时恢复原勾选状态', async () => {
  get().startFocusChat(['n1'])
  const conv = get().conversation!
  const msg = { id: 'reply', role: 'assistant' as const, content: '- [ ] 带相机', createdAt: conv.updatedAt }
  store.setState({ conversation: { ...conv, messages: [msg] } })
  vi.spyOn(di.storage, 'saveConversation').mockRejectedValueOnce(new Error('disk full'))
  await expect(get().setChatTask(msg, 1, true)).rejects.toThrow('disk full')
  expect(get().conversation!.messages[0]).toBe(msg)
})

it('同步重载保留未发送的选材和正在流式回答的会话', async () => {
  await di.storage.saveEntry(notes[0])
  await di.storage.saveConversation({ id: 'older', ownerId: owner, updatedAt: notes[0].updatedAt, messages: [
    { id: 'old', role: 'user', createdAt: notes[0].createdAt, content: '旧对话' },
  ] })
  expect(get().startFocusChat(['n1'])).toBe(true)
  const thread = get().conversation!.id
  await get().rehydrate()
  expect(get().conversation?.id).toBe(thread)
  expect(get().conversation?.focusEntryIds).toEqual(['n1'])
  let release!: () => void
  const answer = vi.spyOn(di.llm, 'answerChat').mockImplementation(() => new Promise(resolve => {
    release = () => resolve({ answer: '在北门。', citedEntryIds: ['n1'] })
  }))
  const sending = get().sendMessage('在哪里？')
  await vi.waitFor(() => expect(answer).toHaveBeenCalled())
  try {
    await get().rehydrate()
    expect(get().conversation?.id).toBe(thread)
    expect(get().conversation?.messages.at(-1)?.streaming).toBe(true)
    expect(get().chatLoading).toBe('answer')
  } finally {
    release()
    await sending
  }
  expect(get().conversation?.messages.at(-1)?.content).toBe('在北门。')
})

it('没有转写、图注或说明的纯媒体不白扣请求', async () => {
  const onlyAudio = { ...notes[0], parts: [{ type: 'audio' as const, ref: 'no-transcript', durationSec: 5 }] }
  store.setState({ entries: [onlyAudio] })
  const answer = vi.spyOn(di.llm, 'answerChat')
  expect(get().startFocusChat(['n1'])).toBe(true)
  await get().sendMessage('说了什么')
  expect(answer).not.toHaveBeenCalled()
  expect(get().conversation?.messages.at(-1)?.retryable).toBe(false)
})
