import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentOwner } from '@/app/currentOwner'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { di } from '@/app/di'
import { useUiStore } from '@/app/store'
import type { ChatMessage, Conversation, Entry, EntryAi } from '@/domain/types'
import { focusEn, focusZh } from './focusStrings'
import { historyIndex, searchHistory } from './historySearch'
import Chat from './index'

vi.mock('@/app/di', () => ({ di: { storage: { getConversation: vi.fn() } } }))
vi.mock('./AiBubble', () => ({ AiBubble: () => null }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const time = '2026-10-08T09:00:00Z'
const note: Entry = { id: 'note-a', title: '运河边的展览', createdAt: time, updatedAt: time, status: 'ready', parts: [] }
const second = { ...note, id: 'note-b', title: '周六行程' }
const ask = (content: string): ChatMessage => ({ role: 'user', id: 'q', createdAt: time, content })
const reply = (content: string, fields: Partial<ChatMessage> = {}): ChatMessage =>
  ({ role: 'assistant', id: 'a', createdAt: time, content, ...fields })
const chat = (id: string, ...messages: ChatMessage[]): Conversation => ({ id, messages, updatedAt: time })
const focused = { ...chat('focus', ask(focusZh['focus.compareQ']), reply('在北门取票')), focusEntryIds: [note.id, second.id] }
const ordinary = chat('normal', ask('普通对话'), reply('一起吃午饭'))

describe('历史搜索的可见范围', () => {
  it('保留会话顺序，多轮问题和长回答就近截取，同一会话仅一次，按字面匹配', () => {
    const chats = [chat('a', ask('第一问'), reply('之前说过 C++'), ask('哪个版本？'),
      reply('开头' + '🌿'.repeat(100) + '选择 **Ｃ＋＋** 版本' + '。'.repeat(80) + '结尾')), chat('b', ask('用 C++'))]
    const index = historyIndex(chats, [], {}, 'local')
    const hits = searchHistory(index, '  c++ ')
    expect(hits.map(h => h.row.id)).toEqual(['a', 'b'])
    expect(hits[0].hit).toMatchObject({ kind: 'answer', match: 'Ｃ＋＋' })
    expect(hits[0].hit?.before).toMatch(/^…🌿+选择 $/u)
    expect(hits[0].hit?.after).toMatch(/^ 版本。+…$/)
    expect(searchHistory(index, '哪个')[0].hit?.kind).toBe('question')
    expect(searchHistory(index, '.*')).toEqual([])
    expect(searchHistory(index, '  ')).toHaveLength(2)
  })

  it('用当前可见的标题识别专属提问，保留具体问题，校验 AI 标题的所属笔记和版本', () => {
    const analysis: EntryAi = {
      id: 'new', entryId: second.id, titleSuggestion: '票务安排', version: 2, createdAt: time,
      modelUsed: 'test', tags: [], facets: {}, category: '',
    }
    const chats = [focused, { ...focused, id: 'en', messages: [ask(focusEn['focus.tasksQ'])] },
      { ...focused, id: 'own', messages: [ask('几点出发去北门？')] }]
    const entries = [note, { ...second, title: '', aiId: 'new' }]
    const index = historyIndex(chats, entries, { [second.id]: analysis }, 'local')
    expect(index.map(row => row.title)).toEqual([note.title, note.title, '几点出发去北门？'])
    expect(searchHistory(index, '票务').map(h => h.hit?.kind)).toEqual(['note', 'note', 'note'])
    expect(searchHistory(index, '按时间对照')).toHaveLength(1)
    for (const bad of [{ id: 'old' }, { entryId: 'other' }]) {
      const stale = historyIndex(chats, entries, { [second.id]: { ...analysis, ...bad } }, 'local')
      expect(searchHistory(stale, '票务')).toEqual([])
    }
  })

  it('引用、来源和旧内联标记都用当前标题，完全忽略历史标签、引文和内部字段', () => {
    const chats = [
      chat('a', reply('会场（见 note-a）')),
      chat('b', reply('会场', { citedEntryIds: [note.id] })),
      chat('legacy', reply('会场', { trace: { recalled: [{ id: note.id, label: '旧名称' }] } })),
      { ...chat('c', reply('会场', { sources: [{ id: note.id, excerpt: '旧引文' }],
        trace: { recalled: [{ id: note.id, label: '旧标签' }], reasoning: '旧推理' }, followUps: ['旧追问'] })), rollingSummary: '旧摘要' },
    ]
    const index = historyIndex(chats, [note], {}, 'local')
    expect(searchHistory(index, '运河')).toHaveLength(4)
    expect(searchHistory(index, 'note-a')).toEqual([])
    expect(searchHistory(index, '旧')).toEqual([])
  })

  it('开场推荐问题中的引文也不能把已撤回的标题带回列表', () => {
    const chats = [chat('zh', ask('「运河边的展览」里写了什么？')), chat('en', ask('What did I write about “运河边的展览”?'))]
    expect(searchHistory(historyIndex(chats, [note], {}, 'local'), '运河')).toHaveLength(2)
    const withdrawn = historyIndex(chats, [{ ...note, privateAt: time }], {}, 'local')
    expect(withdrawn.every(row => !row.title)).toBe(true)
    expect(searchHistory(withdrawn, '运河')).toEqual([])
  })

  it('跨账号和无主会话不混入登录账号，失效来源整条回答不可检索，保留独立的正常问答', () => {
    const messages = [
      ask('我的问题'), reply('仍然可见'),
      reply('不公开一', { citedEntryIds: [note.id] }),
      reply('不公开二', { sources: [{ id: note.id, excerpt: '不公开三' }] }),
      reply('不公开四', { trace: { recalled: [{ id: note.id, label: '不公开五' }] } }),
      reply('不公开六（见 note-a）'), reply('不公开七（见 eb9feecb-4150-4948-8424-92e9fd48d175）'),
      reply('不公开八 [note-a]'), reply('{"answer":"不公开九","citedEntryIds":["note-a"]}'),
    ]
    const chats = [{ ...chat('a', ...messages), ownerId: 'A' }, { ...focused, ownerId: 'A' },
      { ...ordinary, ownerId: 'B' }, chat('orphan', ask('无主问题'))]
    const active = { ...note, ownerId: 'A' }
    for (const hidden of [{ privateAt: time }, { deletedAt: time }, { ownerId: 'B' }, { mediaChangedAt: time }]) {
      const index = historyIndex(chats, [{ ...active, ...hidden }, { ...second, ownerId: 'A' }], {}, 'A')
      expect(index.map(row => row.id)).toEqual(['a', 'focus'])
      expect(searchHistory(index, '我的问题')).toHaveLength(1)
      expect(searchHistory(index, '仍然可见')).toHaveLength(1)
      expect(searchHistory(index, '不公开')).toEqual([])
      expect(searchHistory(index, '北门')).toEqual([])
      if (!('mediaChangedAt' in hidden)) expect(searchHistory(index, '运河')).toEqual([])
    }
    const missing = historyIndex(chats, [], {}, 'A')
    expect(searchHistory(missing, '不公开')).toEqual([])
    expect(searchHistory(missing, '北门')).toEqual([])
  })

  it('排除内部标记、错误、异常封包、回执、未完成输出，仅检索可读正文', () => {
    const index = historyIndex([chat('a',
      ask('最近\n  进度？'), reply('<think>隐藏推理</think>**快到** [车站](https://example.org/隐藏网址) <b>了</b> aji_ref2'),
      reply('{"answer":"可读内容","followUps":["隐藏提示"]}'), reply('{"answer":"隐藏中断'),
      reply('隐藏失败', { error: true }), reply('隐藏草稿', { streaming: true }),
      reply('隐藏断流', { interrupted: 'network' }), reply('隐藏回执', { actionReceiptFor: 'm' }),
      reply('隐藏操作', { kind: 'actionConfirm' }), reply('隐藏记忆', { kind: 'memoryConfirm' }),
      reply('隐藏异常', { trace: { error: 'offline' } }),
    )], [], {}, 'local')
    for (const term of ['隐藏', 'think', 'aji_ref', 'followUps', '<b>', 'https', '**']) expect(searchHistory(index, term)).toEqual([])
    for (const term of ['最近 进度', '快到 车站', '可读内容']) expect(searchHistory(index, term)).toHaveLength(1)
  })
})

describe('历史搜索面板', () => {
  const initial = useUiStore.getState()
  const lang = getCurrentLang()
  const send = vi.fn(async (_text: string) => {})
  let root: Root
  let host: HTMLDivElement
  const sheet = () => host.querySelector<HTMLElement>('[role="dialog"]')!
  const input = () => sheet().querySelector<HTMLInputElement>('input[type="search"]')!
  const composer = () => host.querySelector('textarea')!
  const row = () => sheet().querySelector<HTMLButtonElement>('li button')!
  async function click(el: HTMLElement) { await act(async () => el.click()) }
  async function change(value: string, el: HTMLInputElement | HTMLTextAreaElement = input()) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  async function open() {
    await act(async () => root.render(<MemoryRouter><Chat /></MemoryRouter>))
    await click(host.querySelector<HTMLButtonElement>('header [aria-label="历史"], header [aria-label="History"]')!)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    setCurrentLang('zh')
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    useUiStore.setState({ conversation: ordinary, chatList: [ordinary, focused], entries: [note, second],
      aiByEntry: {}, online: true, sendMessage: send, refreshChatList: vi.fn(async () => {}) })
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    setCurrentOwner('local')
    setCurrentLang(lang)
    useUiStore.setState(initial, true)
  })

  it('标题命中显示范围，回答命中有高亮，点入原会话能接着问，返回当前项不重载', async () => {
    vi.mocked(di.storage.getConversation).mockResolvedValueOnce(focused)
    await open()
    await change('周六')
    expect(row().textContent).toContain('提问范围 · 2 条笔记')
    expect(row().textContent).toContain('运河边的展览')
    expect(row().querySelector('mark')?.textContent).toBe('周六')
    await change('北门')
    expect(row().textContent).toContain('回答在北门取票')
    await click(row())
    expect(sheet()).toBeNull()
    expect(useUiStore.getState().conversation?.focusEntryIds).toEqual(focused.focusEntryIds)
    await change('几点集合？', composer())
    await open()
    expect(input().value).toBe('')
    await change('北门')
    expect(row().textContent).toContain('草稿')
    await click(row())
    expect(di.storage.getConversation).toHaveBeenCalledExactlyOnceWith('focus')
    expect(composer().value).toBe('几点集合？')
    await click(host.querySelector<HTMLButtonElement>('[aria-label="发送"]')!)
    expect(send).toHaveBeenCalledExactlyOnceWith('几点集合？')
  })

  it('改名、转私密即时撤回命中，清空恢复列表，切换账号清空搜索', async () => {
    await open()
    await change('运河')
    await act(async () => useUiStore.setState({ entries: [{ ...note, title: '新展馆' }, second] }))
    expect(sheet().textContent).toContain('没有找到匹配的对话')
    await change('新展馆')
    expect(row().textContent).toContain('新展馆')
    await change('北门')
    await act(async () => useUiStore.setState({ entries: [{ ...note, privateAt: time }, second] }))
    expect(row()).toBeNull()
    await click(sheet().querySelector<HTMLButtonElement>('[aria-label="清空搜索"]')!)
    expect(sheet().querySelectorAll('li')).toHaveLength(2)
    expect(sheet().textContent).not.toContain('运河')
    await change('普通')
    await act(async () => setCurrentOwner('other'))
    expect(sheet()).toBeNull()
    expect(host.textContent).not.toContain('普通')
  })

  it('长列表仍搜索全部会话，清空后可继续展开', async () => {
    const chats = Array.from({ length: 60 }, (_, i) => chat(String(i), ask('问题 ' + i)))
    useUiStore.setState({ chatList: chats })
    await open()
    expect(sheet().textContent).not.toContain('问题 59')
    await change('59')
    expect(row().textContent).toContain('问题 59')
    await change('')
    await click(sheet().querySelector<HTMLButtonElement>('ul li:last-child button')!)
    expect(sheet().textContent).toContain('问题 59')
  })

  it('英文无匹配、搜索中切换关键词取消删除确认，确认删除仅作用于命中项', async () => {
    setCurrentLang('en')
    const remove = vi.fn(async () => { useUiStore.setState({ chatList: [ordinary] }) })
    useUiStore.setState({ deleteChatConversation: remove })
    await open()
    await change('absent')
    expect(sheet().textContent).toContain('No matching chats')
    await change('周六')
    const trash = () => sheet().querySelector<HTMLButtonElement>('li button[aria-label="Delete"]')!
    await click(trash())
    await change('午饭')
    expect(sheet().querySelector('[role="alert"]')).toBeNull()
    expect(remove).not.toHaveBeenCalled()
    await change('周六')
    await click(trash())
    await click(sheet().querySelector<HTMLButtonElement>('li button:last-child')!)
    expect(remove).toHaveBeenCalledExactlyOnceWith('focus')
    expect(sheet().textContent).toContain('No matching chats')
  })
})
