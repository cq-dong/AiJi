import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatAnswerCache } from '@/app/chatHelpers'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { di } from '@/app/di'
import { useUiStore as store } from '@/app/store'
import { db } from '@/data/db'
import type { ChatAnswer, Entry } from '@/domain/types'
import type { LlmPort } from '@/ports'

const get = store.getState
const last = () => get().conversation?.messages.at(-1)
const originalOwner = getCurrentOwner()
const originalLlm = di.llm
const answer = vi.fn<LlmPort['answerChat']>()
const pending: Array<() => Promise<void>> = []
const timestamp = '2026-06-01T12:00:00.000Z'

function note(id: string, content: string): Entry {
  return {
    id, ownerId: getCurrentOwner(), createdAt: timestamp, updatedAt: timestamp,
    status: 'ready', parts: [{ type: 'text', content }],
  }
}

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('禁止联网')))
  di.llm = {
    ...originalLlm,
    parseChatIntent: async () => ({ scope: null, keywords: ['书店'] }),
    answerChat: answer.mockReset(),
    embed: undefined,
    extractMemory: async () => null,
    summarizeConversation: async () => '',
  }
  await db.conversations.clear()
  chatAnswerCache.clear()
  setCurrentOwner('test-A')
  store.setState({
    online: true, hydrated: true, entries: [note('book', '周末去书店买书。')],
    settings: { ...get().settings, autoMemory: false },
  })
})

afterEach(async () => {
  vi.useRealTimers()
  try {
    // 即使断言提前失败，也让悬挂的请求在本用例内结束。
    await Promise.all(pending.splice(0).map((finish) => finish()))
    await db.conversations.clear()
  } finally {
    setCurrentOwner(originalOwner)
    store.setState(store.getInitialState(), true)
    chatAnswerCache.clear()
    di.llm = originalLlm
    vi.unstubAllGlobals()
  }
})

// 模拟不理会取消的上游。等占位消息落库后再切换、删除或停止，精确控制返回顺序。
async function startStream(question: string) {
  let resolve!: (result: ChatAnswer) => void
  const response = new Promise<ChatAnswer>((done) => { resolve = done })
  let emit: Parameters<LlmPort['answerChat']>[1]
  answer.mockImplementationOnce((_, onEvent) => {
    emit = onEvent
    return response
  })
  const request = get().sendMessage(question)
  const finish = (text: string) => {
    resolve({ answer: text, citedEntryIds: [] })
    return request
  }
  pending.push(() => finish('清理未完成请求'))
  await vi.waitFor(() => expect(emit).toBeTypeOf('function'), { interval: 5 })
  const id = get().conversation!.id
  const msgId = last()!.id
  expect(get().chatLoading).toBe('answer')
  await vi.waitFor(async () => {
    const row = await db.conversations.get(id)
    expect(row?.messages.at(-1)).toMatchObject({ id: msgId, role: 'assistant', streaming: true })
  }, { interval: 5 })
  return { id, msgId, finish, chunk: (delta: string) => emit!({ type: 'content', delta }) }
}

describe('聊天会话隔离', () => {
  it('换号后旧请求返回，原会话仍属于旧账号，新账号看不到它', async () => {
    const old = await startStream('周末去哪了？')
    setCurrentOwner('test-B')
    await old.finish('A 的迟到回答')

    expect.soft((await db.conversations.get(old.id))?.ownerId).toBe('test-A')
    expect.soft(await db.conversations.where('ownerId').equals('test-B').count()).toBe(0)
    expect.soft(get().chatList).toHaveLength(0)
    expect(get().conversation).toBeNull()
    expect(get().chatLoading).toBe('idle')
  })

  it('删除正在生成的会话立即解锁输入，迟到回答不能复活已删会话', async () => {
    const old = await startStream('删除前的问题')
    await get().deleteChatConversation(old.id)
    expect(get().conversation).toBeNull()
    expect(await db.conversations.get(old.id)).toBeUndefined()
    expect.soft(get().chatLoading).toBe('idle')

    await old.finish('已删会话的迟到回答')
    expect.soft(await db.conversations.get(old.id)).toBeUndefined()
    expect.soft(get().chatList).toHaveLength(0)
    expect(get().conversation).toBeNull()
    expect(get().chatLoading).toBe('idle')
  })

  it('切回仍在生成的会话，恢复已显示的回答和加载状态，不能误判为 reload', async () => {
    const stream = await startStream('上次在哪见面？')
    stream.chunk('{"answer":"约定地点是')
    await vi.waitFor(() => expect(last()?.content).toBe('约定地点是'))
    get().newConversation()
    expect(get().chatLoading).toBe('idle')
    await get().loadConversation(stream.id)

    expect.soft(get().chatLoading).toBe('answer')
    expect.soft(last()).toMatchObject({ id: stream.msgId, content: '约定地点是', streaming: true })
    expect.soft(last()?.interrupted).toBeUndefined()
    await stream.finish('约定地点是书店。')
    expect(last()).toMatchObject({ id: stream.msgId, content: '约定地点是书店。' })
    expect(get().chatLoading).toBe('idle')
  })

  it.each(['旧请求先结束', '旧请求后结束'])('切回原会话后再次提问，%s时不能覆盖新一轮', async (order) => {
    const old = await startStream('上次买了什么？')
    get().newConversation()
    await get().loadConversation(old.id)
    expect(get().conversation?.id).toBe(old.id)
    // 直接提交新问题，模拟两个发送事件交错。旧请求此时尚未返回。
    const current = await startStream('这次买了什么？')
    expect(current.id).toBe(old.id)
    expect(current.msgId).not.toBe(old.msgId)

    if (order === '旧请求先结束') {
      await old.finish('旧回答')
      expect.soft(get().chatLoading).toBe('answer')
      expect.soft(last()).toMatchObject({ id: current.msgId, streaming: true })
      expect.soft((await db.conversations.get(old.id))?.messages.at(-1)?.id).toBe(current.msgId)
      await current.finish('新回答')
    } else {
      await current.finish('新回答')
      await old.finish('旧回答')
    }

    const latestTurn = [
      { role: 'user', content: '这次买了什么？' },
      { role: 'assistant', id: current.msgId, content: '新回答' },
    ]
    expect.soft(get().conversation?.messages.slice(-2)).toMatchObject(latestTurn)
    expect.soft((await db.conversations.get(old.id))?.messages.slice(-2)).toMatchObject(latestTurn)
    expect(get().chatLoading).toBe('idle')
  })

  it('新建会话后首句重复同一追问，也不能命中上个会话的缓存', async () => {
    answer
      .mockResolvedValueOnce({ answer: '第一次回答', citedEntryIds: [] })
      .mockResolvedValueOnce({ answer: '第二次回答', citedEntryIds: [] })
    await get().sendMessage('那后来呢？')
    const firstId = get().conversation!.id
    expect(last()?.content).toBe('第一次回答')
    get().newConversation()
    await get().sendMessage('那后来呢？')
    expect(get().conversation?.id).not.toBe(firstId)
    expect.soft(last()?.content).toBe('第二次回答')
    expect(answer).toHaveBeenCalledTimes(2)
  })

  it('不同会话追问同一句话时，按各自的上文回答', async () => {
    answer
      .mockResolvedValueOnce({ answer: '小周。', citedEntryIds: [] })
      .mockResolvedValueOnce({ answer: '小周买了书。', citedEntryIds: [] })
      .mockResolvedValueOnce({ answer: '小林。', citedEntryIds: [] })
      .mockResolvedValueOnce({ answer: '小林去了车站。', citedEntryIds: [] })
    await get().sendMessage('上午在书店见了谁？')
    await get().sendMessage('那后来呢？')
    expect(last()?.content).toBe('小周买了书。')

    get().newConversation()
    await get().sendMessage('下午在书店见了谁？')
    await get().sendMessage('那后来呢？')
    expect.soft(last()?.content).toBe('小林去了车站。')
    expect(answer).toHaveBeenCalledTimes(4)
    expect(answer.mock.lastCall?.[0].conversation.at(-1)?.content).toBe('小林。')
  })

  it('切换账号后，即使条目数和更新时间相同也不会复用旧回答和引用', async () => {
    answer.mockImplementation(async ({ cites }) => ({
      answer: cites[0].textExcerpt, citedEntryIds: [cites[0].id],
    }))
    // 用不依赖上下文的问句，确保也覆盖允许缓存普通问题的实现。
    await get().sendMessage('在书店做了什么？')
    expect(last()).toMatchObject({ content: '周末去书店买书。', citedEntryIds: ['book'] })

    setCurrentOwner('test-B')
    store.setState({ entries: [note('work', '在书店开会。')] })
    await get().sendMessage('在书店做了什么？')
    expect.soft(last()).toMatchObject({ content: '在书店开会。', citedEntryIds: ['work'] })
    expect(answer).toHaveBeenCalledTimes(2)
  })
})

async function interruptStream(outcome: 'throw' | 'incomplete' = 'throw') {
  answer.mockImplementationOnce(async (_, emit) => {
    emit?.({ type: 'content', delta: '{"answer":"约定地点是' })
    if (outcome === 'incomplete') return { answer: '约定地点是', citedEntryIds: [], incomplete: true }
    throw new Error('network disconnected')
  })
  await get().sendMessage('约在哪里？')
  expect(last()).toMatchObject({ role: 'assistant', content: '约定地点是' })
  return last()!.id
}

describe('聊天请求生命周期', () => {
  it.each(['throw', 'incomplete'] as const)('断流（%s）时保留部分回答，在内存和历史中标记 network', async (outcome) => {
    const id = await interruptStream(outcome)
    const row = await db.conversations.get(get().conversation!.id)
    for (const message of [last(), row?.messages.at(-1)]) {
      expect.soft(message).toMatchObject({ id, content: '约定地点是', interrupted: 'network' })
      expect(message?.streaming).not.toBe(true)
    }
    expect(get().chatLoading).toBe('idle')
    answer.mockResolvedValueOnce({ answer: '约定地点是书店。', citedEntryIds: [] })
    await get().sendMessage('约在哪里？')
    expect(last()?.content).toBe('约定地点是书店。')
  })

  it('重新打开中途退出的会话，保留部分回答并标记 reload', async () => {
    await di.storage.saveConversation({
      id: 'unfinished', updatedAt: timestamp,
      messages: [
        { id: 'q', role: 'user', content: '约在哪里？', createdAt: timestamp },
        { id: 'a', role: 'assistant', content: '约定地点是', createdAt: timestamp, streaming: true },
      ],
    })
    await get().loadConversation('unfinished')
    expect(last()).toMatchObject({ id: 'a', content: '约定地点是', interrupted: 'reload' })
    expect(last()?.streaming).not.toBe(true)
    expect(get().chatLoading).toBe('idle')
  })

  it('停止后保留已显示的内容，忽略迟到的增量和最终回答', async () => {
    const stream = await startStream('在哪里见面？')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    stream.chunk('{"answer":"约定地点是')
    await vi.runOnlyPendingTimersAsync()
    expect(last()?.content).toBe('约定地点是')

    expect(get().stopChat).toBeTypeOf('function')
    get().stopChat()
    const stopped = { id: stream.msgId, content: '约定地点是', interrupted: 'stopped' }
    expect.soft(get().chatLoading).toBe('idle')
    expect.soft(last()).toMatchObject(stopped)
    expect.soft(last()?.streaming).not.toBe(true)

    // 先让增量经过节流计时器，再返回最终值，防止收尾清理计时器掩盖错误。
    stream.chunk('迟到的片段')
    await vi.runOnlyPendingTimersAsync()
    expect.soft(last()).toMatchObject(stopped)
    vi.useRealTimers()
    await stream.finish('迟到的完整回答')
    const row = await db.conversations.get(stream.id)
    for (const message of [last(), row?.messages.at(-1)]) {
      expect.soft(message).toMatchObject(stopped)
      expect.soft(message?.streaming).not.toBe(true)
    }
    expect(get().chatLoading).toBe('idle')
  })

  it.each([
    { mode: 'retry', reply: '在书店见。', expected: '在书店见。' },
    { mode: 'continue', reply: '书店门口。', expected: '约定地点是书店门口。' },
  ] as const)('断流后执行 $mode，不重复提问，完成后清除中断标记', async ({ mode, reply, expected }) => {
    const msgId = await interruptStream()
    const id = get().conversation!.id
    answer.mockResolvedValueOnce({ answer: reply, citedEntryIds: [] })
    expect(get().retryChat).toBeTypeOf('function')
    await get().retryChat(msgId, mode)

    const row = await db.conversations.get(id)
    for (const conv of [get().conversation, row]) {
      expect(conv?.messages).toMatchObject([
        { role: 'user', content: '约在哪里？' },
        { role: 'assistant', content: expected },
      ])
      expect(conv?.messages.at(-1)?.interrupted).toBeUndefined()
      expect(conv?.messages.at(-1)?.streaming).not.toBe(true)
    }
    expect(get().chatLoading).toBe('idle')
  })
})

describe('交错写入与多轮追问', () => {
  it('另一标签页删除会话后，回答与摘要都不能重建该会话', async () => {
    const active = await startStream('在哪里见面？')
    await db.conversations.delete(active.id)
    await active.finish('书店门口')
    expect(await db.conversations.get(active.id)).toBeUndefined()
    await vi.waitFor(() => expect(get().conversation).toBeNull())
    expect(get().chatLoading).toBe('idle')
  })

  it('归档中换号，剩余旧记忆不能盖上新账号的戳', async () => {
    const memories = ['one', 'two'].map(id => ({
      id, ownerId: 'test-A', content: id, enabled: true, updatedAt: timestamp, createdAt: timestamp,
    }))
    await db.memories.bulkPut(memories)
    store.setState({ memories })
    const original = di.storage.saveMemory.bind(di.storage)
    const spy = vi.spyOn(di.storage, 'saveMemory').mockImplementationOnce(async m => {
      await original(m)
      setCurrentOwner('test-B')
    })
    try {
      await get().archiveStaleMemories('2027-03-10T15:00:00Z')
      expect(spy).toHaveBeenCalledTimes(1)
      expect(await di.storage.listMemories()).toHaveLength(0)
      await expect(original(memories[1])).rejects.toMatchObject({ name: 'AbortError' })
      await expect(original({ ...memories[1], ownerId: undefined })).rejects.toMatchObject({ name: 'AbortError' })
      expect((await db.memories.get('two'))?.ownerId).toBe('test-A')
    } finally {
      spy.mockRestore()
      await db.memories.bulkDelete(['one', 'two'])
    }
  })

  it('闲聊追问保留对话，不传无关个人记录，不做向量检索', async () => {
    di.llm.parseChatIntent = async q => ({ scope: null, mode: 'conversation', keywords: [], followUp: q.includes('再') })
    di.llm.embed = vi.fn()
    answer.mockResolvedValue({ answer: '一个笑话', citedEntryIds: [] })
    await get().sendMessage('讲个笑话吧')
    await get().sendMessage('再讲一个吧')
    expect(answer.mock.calls[1][0].conversation).toHaveLength(2)
    expect(answer.mock.calls.map(([args]) => args.cites)).toEqual([[], []])
    expect(di.llm.embed).not.toHaveBeenCalled()
  })

  it('追问重试可跨过迟到的记忆回执，保留原问题和回执各一次', async () => {
    const msgId = await interruptStream()
    const conv = get().conversation!
    const [q, a] = conv.messages
    expect(a.replyToMessageId).toBe(q.id)
    const updated = { ...conv, messages: [q, {
      role: 'assistant' as const, kind: 'memoryConfirm' as const, id: 'receipt', content: '已记住', createdAt: timestamp,
    }, a] }
    store.setState({ conversation: updated })
    await di.storage.saveConversation(updated)
    answer.mockResolvedValueOnce({ answer: '书店。', citedEntryIds: [] })
    await get().retryChat(msgId, 'continue')
    expect(answer).toHaveBeenCalledTimes(2)
    expect(last()?.content).toBe('约定地点是书店。')
    expect((await db.conversations.get(conv.id))?.messages.map(m => m.id)).toEqual([q.id, 'receipt', a.id])
  })

  it('流式中确认一条提醒再切走，返回时提醒仍为已确认且只创建一次', async () => {
    const parse = di.llm.parseChatIntent
    di.llm.parseChatIntent = async () => ({
      kind: 'action', scope: null, keywords: [], action: { op: 'createReminder', entryHint: '还书', dueAt: '2099-01-01T15:00:00Z' },
    })
    await get().sendMessage('明天下午三点提醒我还书')
    const msgId = last()!.id
    di.llm.parseChatIntent = parse
    const active = await startStream('书店在哪？')
    try {
      await get().resolveChatAction(msgId, 'confirm')
      expect(get().conversation!.messages.find(m => m.id === msgId)?.action?.status).toBe('done')
      get().newConversation()
      await active.finish('在路口')
      await get().loadConversation(active.id)
      expect(get().conversation!.messages.find(m => m.id === msgId)?.action?.status).toBe('done')
      expect(get().conversation!.messages.find(m => m.id === active.msgId)?.content).toBe('在路口')
      await get().resolveChatAction(msgId, 'confirm')
      expect(get().reminders.filter(m => m.label === '还书')).toHaveLength(1)
    } finally {
      await db.reminders.delete(msgId)
    }
  })
})

it('模型漏判“还剩哪些工作没做”时继续从上一轮长转写的命中位置取证', async () => {
  const text = '前半段讲了天气。'.repeat(80) + '北坡工程原定周一验收，负责人是杜青。压力测试还有两项没有完成。'
  store.setState({ entries: [note('project', text), note('other', '另一份工作已经结束。')] })
  di.llm.parseChatIntent = async q => ({
    scope: null, mode: q.startsWith('还剩') ? 'analysis' : 'lookup',
    keywords: [q.startsWith('还剩') ? '工作' : '北坡工程'], followUp: false,
  })
  answer.mockResolvedValue({ answer: '根据原文', citedEntryIds: ['project'] })
  await get().sendMessage('北坡工程验收是谁负责？')
  await get().sendMessage('还剩哪些工作没做？')
  const cites = answer.mock.calls[1][0].cites
  expect(cites.map(c => c.id)).toEqual(['project'])
  expect(cites[0].textExcerpt).toContain('压力测试')
  expect(last()?.sources?.[0].excerpt).toMatch(/^北坡工程.*压力测试/)
})

it('换话题优先查唯一匹配的活动原文，随后从同一条记录查同行人', async () => {
  store.setState({ entries: [note('event', '秋声展览的门票每人35元，和小周在北门集合。'), note('other', '春节活动在西门集合。')] })
  di.llm.parseChatIntent = async q => ({
    scope: null, kind: 'search', clarification: '是哪个场馆？', keywords: q.startsWith('换') ? ['秋声展览', '门票'] : [],
  })
  answer.mockResolvedValue({ answer: '见记录', citedEntryIds: ['event'] })
  await get().sendMessage('换个话题，秋声展览的门票每人多少钱？')
  await get().sendMessage('和谁去？在哪儿集合？')
  expect(answer.mock.calls.map(([o]) => o.cites.map(c => c.id))).toEqual([['event'], ['event']])
  expect(answer.mock.calls[0][0].compactStream).toBe(true)
})

it('同名活动、外部查询和无匹配时保留澄清，不偷用其他记录', async () => {
  const event = note('one', '秋声展览的门票每人35元')
  store.setState({ entries: [event, note('two', '秋声展览的门票每人40元')] })
  di.llm.parseChatIntent = async () => ({ scope: null, kind: 'search', keywords: [], clarification: '请补充场馆。' })
  await get().sendMessage('秋声展览的门票多少钱？')
  store.setState({ entries: [event] })
  await get().sendMessage('请联网查询，秋声展览的门票多少钱？')
  await get().sendMessage('春江展览的门票多少钱？')
  expect(answer).not.toHaveBeenCalled()
  expect(last()?.content).toBe('请补充场馆。')
})

it('追问按钮排除模型编出的时间、写入指令和助手口吻', async () => {
  answer.mockResolvedValueOnce({
    answer: '没写具体时间。', citedEntryIds: ['book'],
    followUps: ['我们约的是周六十点。', '帮我记下这个时间', '需要我帮你约吗？', '帮我起草一条确认时间的消息。'],
  })
  await get().sendMessage('几点去书店？')
  expect(last()?.followUps).toEqual(['帮我起草一条确认时间的消息。'])
})

it('同一记录的追问保留上次照片，命中新图注时切换 ref，只有整组说明时不猜图', async () => {
  const entry = note('album', '无关的文字')
  entry.parts.push(
    { type: 'video', ref: 'north', durationSec: 0, caption: '北门的水杉' },
    { type: 'video', ref: 'south', durationSec: 0, caption: '南门的银杏' },
  )
  store.setState({ entries: [entry], aiByEntry: { album: {
    id: 'ai', entryId: 'album', version: 1, category: '', tags: [], facets: {}, modelUsed: 'test', createdAt: timestamp,
    mediaDescription: { images: '花园里有一座白色温室。' },
  } } })
  di.llm.parseChatIntent = async question => ({
    scope: null, mode: 'lookup', keywords: ['水杉', '银杏', '温室'].filter(k => question.includes(k)),
    followUp: question.startsWith('那'),
  })
  answer.mockResolvedValue({ answer: '依据图片（见 album、fake）', citedEntryIds: [] })
  await get().sendMessage('水杉在哪？')
  expect(last()?.citedEntryIds).toEqual(['album'])
  expect(last()?.sources?.[0]).toMatchObject({ excerpt: '北门的水杉', media: { ref: 'north' } })
  await get().sendMessage('那具体呢？')
  expect(last()?.sources?.[0]?.media?.ref).toBe('north')
  await get().sendMessage('那银杏呢？')
  expect(last()?.sources?.[0]).toMatchObject({ excerpt: '南门的银杏', media: { ref: 'south' } })
  await get().sendMessage('那温室呢？')
  expect(last()?.sources).toEqual([{
    id: 'album', excerpt: '花园里有一座白色温室。', media: { kind: 'ai', group: 'images' },
  }])
  await vi.waitFor(async () => {
    const saved = await db.conversations.get(get().conversation!.id)
    expect(saved?.messages.at(-1)?.sources).toEqual(last()?.sources)
  })
})
