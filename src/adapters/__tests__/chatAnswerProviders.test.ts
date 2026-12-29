import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { builtinLlm } from '@/adapters/builtinLlm'
import { openAiCompatLlm } from '@/adapters/openAiCompatLlm'
import { extractPartialAnswer } from '@/adapters/sseStream'
import { localSession } from '@/app/session'

vi.mock('@/app/di', () => ({
  di: {
    storage: {
      getSettings: async () => ({ llmUrl: 'https://example.com/v1/chat/completions' }),
      listMemories: async () => [],
    },
    secrets: { get: async () => 'test' },
  },
}))
vi.mock('@/app/accountStore', () => ({
  useAccountStore: { getState: () => ({ account: { id: 'u1', type: 'network' } }) },
}))
vi.mock('@/app/quotaStore', () => ({
  useQuotaStore: { getState: () => ({ consume: vi.fn() }) },
}))

beforeEach(() => {
  localStorage.clear()
  localSession.set({ jwt: 'test', refreshToken: 'r', expiresAt: '2099' })
})
afterEach(() => { vi.unstubAllGlobals() })

const opts = {
  question: 'q', conversation: [],
  cites: [{ id: 'e1', createdAt: '2026-07-17T10:00:00+08:00', categorySlug: 'example', tags: [], textExcerpt: '例' }],
}
const frame = (choice: object) => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n'
function stream(parts: string[], tail = '') {
  const body = parts.map(content => frame({ delta: { content }, finish_reason: null })).join('') + tail
  vi.stubGlobal('fetch', async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
}

describe.each([['BYOK', openAiCompatLlm], ['builtin', builtinLlm]] as const)('%s 回复完整性', (name, llm) => {
  it.each([
    ['静默 EOF', '', true],
    ['空 finish_reason', frame({ finish_reason: '' }), true],
    ['仅 [DONE] 尾帧', 'data: [DONE]  ', false],
    ['仅 stop，后有 usage', frame({ finish_reason: 'stop' }) + 'data: {"choices":[]}\n\n', false],
    ['length 后有 [DONE]', frame({ finish_reason: 'length' }) + 'data: [DONE]\n\n', true],
  ] as const)('%s，已闭合的 JSON 不能代替流结束标志', async (_, tail, incomplete) => {
    stream(['{"answer":"正文","citedEntryIds":[]}'], tail)
    const result = await llm.answerChat(opts, () => {})
    expect(result).toEqual({ answer: '正文', citedEntryIds: [], ...(incomplete ? { incomplete: true } : {}) })
  })

  it('散文静默 EOF 也标为未完成', async () => {
    stream(['普通文本'])
    expect(await llm.answerChat(opts, () => {})).toEqual({ answer: '普通文本', citedEntryIds: [], incomplete: true })
  })

  it('字段任意顺序，预览和最终答案都不带原始封包，仍校验引用和追问', async () => {
    stream(['{"followUps":["下一步？","删除"],', '"citedEntryIds":["e1","假"],',
      '"answer":"正文\\n\\"引', '号\\"","extra":42}'], 'data: [DONE]\n\n')
    let raw = ''
    const previews: string[] = []
    const result = await llm.answerChat(opts, ev => {
      if (ev.type !== 'content') return
      raw += ev.delta
      previews.push(extractPartialAnswer(raw))
    })
    expect(previews).toEqual(['', '', '正文\n"引', '正文\n"引号"'])
    expect(result).toEqual({ answer: '正文\n"引号"', citedEntryIds: ['e1'], followUps: ['下一步？'] })
  })

  it.each([
    ['```JSON\n{"followUps":["隐藏"],"answer":"说\\"好\\"\\n\\u4e2d\\u56', '说"好"\n中'],
    ['{"meta":{"answer":"隐藏"},"answer":"正文}', '正文}'],
    ['{"answer":"路径\\\\foo\\t\\u4e2d","followUps":["追问', '路径\\foo\t中'],
    ['{"citedEntryIds":[],"answer":"正文\\', '正文'],
  ])('即使收到 [DONE] 也只保留截断包里的正文 %s', async (raw, answer) => {
    stream([raw], 'data: [DONE]\n\n')
    expect(await llm.answerChat(opts, () => {})).toEqual({ answer, citedEntryIds: [], incomplete: true })
  })

  it('answer 未到就断流，按缺正文处理', async () => {
    stream(['{"followUps":["隐藏"],"citedEntryIds":["e1'])
    await expect(llm.answerChat(opts, () => {})).rejects.toThrow(/缺 content/)
  })

  it('截断时只保留已完整收到并通过白名单的引用，清理臆造的内联引用', async () => {
    stream(['{"citedEntryIds":["e1","bogus"],"answer":"正文（见 e1） （见 bogus）'])
    expect(await llm.answerChat(opts, () => {})).toEqual({
      answer: '正文（见 e1）', citedEntryIds: ['e1'], incomplete: true,
    })
  })

  it('截断时仍剥离被写入正文末尾的引用列表', async () => {
    stream(['{"answer":"正文 citedEntryIds: [\\"e1\\",\\"bogus\\"]","cited'])
    expect(await llm.answerChat(opts, () => {})).toEqual({ answer: '正文', citedEntryIds: ['e1'], incomplete: true })
  })

  it('用户取消与静默断流分开处理，不返回已取消的答案', async () => {
    stream(['{"answer":"第一段', '第二段"}'], 'data: [DONE]\n\n')
    const controller = new AbortController()
    const result = llm.answerChat({ ...opts, signal: controller.signal }, () => controller.abort())
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('额外转义的完整封包保留正文内 Markdown 和引用', async () => {
    const answer = '示例\n```json\n{"foo":"bar"}\n```'
    const packet = JSON.stringify({ citedEntryIds: ['e1'], answer })
    stream([JSON.stringify(packet)], 'data: [DONE]\n\n')
    expect(await llm.answerChat(opts, () => {})).toEqual({ answer, citedEntryIds: ['e1'] })
  })

  it('外层围栏仅剥一层，保留正文里的代码块', async () => {
    const answer = '示例\n```ts\nconst a = "x"\n```'
    stream(['```json\n', JSON.stringify({ answer }), '\n```'], frame({ finish_reason: 'stop' }))
    expect(await llm.answerChat(opts, () => {})).toEqual({ answer, citedEntryIds: [] })
  })

  it('非流式响应也不把截断封包作为正文', async () => {
    const content = '{"followUps":[],"answer":"正文\\n第'
    const data = name === 'builtin' ? { reply: content } : { choices: [{ message: { content } }] }
    vi.stubGlobal('fetch', async () => Response.json(data))
    expect(await llm.answerChat(opts)).toEqual({ answer: '正文\n第', citedEntryIds: [], incomplete: true })
  })
})
