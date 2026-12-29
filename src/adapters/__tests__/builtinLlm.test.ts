import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Category, Entry, EntryAi, Settings, Tag } from '@/domain/types'
import { builtinLlm } from '@/adapters/builtinLlm'
import { collectEntryImages } from '@/adapters/llmShared'
import { compressImage, extractFrame, pickFrameTimes } from '@/adapters/visionMedia'
import { SessionExpiredError, NotNetworkError } from '@/ports'
import { localSession } from '@/app/session'
import { useAccountStore } from '@/app/accountStore'

// 可变 entry/ai/fixtures，供单个用例覆盖（含图条目、纯图条目等）。
interface Fixtures {
  entry: Entry
  ai: Pick<EntryAi, 'summary' | 'mediaDescription'> | undefined
  categories: Category[]
  tags: Tag[]
  settings: Pick<Settings, 'videoVisionEnabled' | 'videoFrameIntervalSec'>
  mediaBlob: Blob
}

const fixtures = vi.hoisted((): Fixtures => ({
  entry: {
    id: 'e1', createdAt: '2026-07-17T10:00:00+08:00', updatedAt: '', status: 'idle',
    parts: [{ type: 'text', content: '测试内容' }],
  },
  ai: undefined,
  categories: [],
  tags: [],
  settings: { videoVisionEnabled: true, videoFrameIntervalSec: 10 },
  mediaBlob: new Blob(['x'], { type: 'image/jpeg' }),
}))

const { netState, refreshFn, consumeFn } = vi.hoisted(() => ({
  netState: () => ({ account: { id: 'u1', type: 'network', nickname: 'n', plan: 'free', createdAt: '' } }),
  refreshFn: vi.fn(async () => ({ jwt: 'newjwt', refreshToken: 'r', expiresAt: '2099' })),
  consumeFn: vi.fn(),
}))

vi.mock('@/app/di', () => ({
  di: {
    storage: {
      getEntry: vi.fn(async () => fixtures.entry),
      getEntryAi: vi.fn(async () => fixtures.ai),
      listCategories: vi.fn(async () => fixtures.categories),
      listTags: vi.fn(async () => fixtures.tags),
      saveTag: vi.fn(async () => {}),
      saveCategory: vi.fn(async () => {}),
      getSettings: vi.fn(async () => fixtures.settings),
      getMedia: vi.fn(async () => fixtures.mediaBlob),
      // AI 记忆注入（2026-07-22）：classify/answerChat 调 listMemories → 默认空数组（不注入）。
      listMemories: vi.fn(async () => []),
    },
    auth: { refresh: refreshFn },
  },
}))
vi.mock('@/app/accountStore', () => ({
  useAccountStore: { getState: netState },
}))
vi.mock('@/app/quotaStore', () => ({
  useQuotaStore: { getState: () => ({ consume: consumeFn }) },
}))
// collectEntryImages 依赖 visionMedia（canvas/createImageBitmap，jsdom 无）→ mock 成假 data URL。
vi.mock('@/adapters/visionMedia', () => ({
  compressImage: vi.fn(async () => 'data:image/jpeg;base64,AAAA'),
  pickFrameTimes: vi.fn(() => [0]),
  extractFrame: vi.fn(async () => new Blob(['f'], { type: 'image/jpeg' })),
}))

const okReply = (reply: string) => (globalThis.fetch = vi.fn(async () =>
  new Response(JSON.stringify({ reply }), { status: 200, headers: { 'Content-Type': 'application/json' } })
) as never)

const statusReply = (status: number, body = '') =>
  (globalThis.fetch = vi.fn(async () => new Response(body, { status })) as never)

const lastFetchInit = (): RequestInit => {
  const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
  return calls[calls.length - 1][1] as RequestInit
}
const lastFetchUrl = (): string => {
  const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
  return String(calls[calls.length - 1][0])
}

beforeEach(() => {
  localStorage.clear()
  localSession.set({ jwt: 'oldjwt', refreshToken: 'r', expiresAt: '2099' })
  vi.clearAllMocks()
  ;(useAccountStore as unknown as { getState: () => unknown }).getState = netState
  // 重置 fixtures 到默认（纯文本条目）
  fixtures.entry = {
    id: 'e1', createdAt: '2026-07-17T10:00:00+08:00', updatedAt: '', status: 'idle',
    parts: [{ type: 'text', content: '测试内容' }],
  }
  fixtures.ai = undefined
  fixtures.categories = []
  fixtures.tags = []
  fixtures.settings = { videoVisionEnabled: true, videoFrameIntervalSec: 10 }
  fixtures.mediaBlob = new Blob(['x'], { type: 'image/jpeg' })
})

describe('builtinLlm', () => {
  it('classify returns EntryAi with modelUsed=builtin-llm', async () => {
    okReply(JSON.stringify({ categorySlug: 'idea', tags: ['t'], facets: {} }))
    const ai = await builtinLlm.classify('e1')
    expect(ai.modelUsed).toBe('builtin-llm')
  })
  it('classify sends JWT Authorization header', async () => {
    okReply(JSON.stringify({ categorySlug: 'idea', tags: [], facets: {} }))
    await builtinLlm.classify('e1')
    const init = lastFetchInit()
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer oldjwt')
  })
  it('classify does NOT read vlm:key secret (VLM 走后端 JWT，不读 BYOK secret)', async () => {
    okReply(JSON.stringify({ categorySlug: 'idea', tags: [], facets: {} }))
    await builtinLlm.classify('e1') // di.secrets 未 mock → 若读 vlm:key 会抛
  })
  it('classify consumes llm quota', async () => {
    okReply(JSON.stringify({ categorySlug: 'idea', tags: [], facets: {} }))
    await builtinLlm.classify('e1')
    expect(consumeFn).toHaveBeenCalledWith('llm', 1)
  })
  it('aggregate consumes llm + agg quota', async () => {
    okReply(JSON.stringify({ sentences: ['x'], highlights: [] }))
    await builtinLlm.aggregate(['e1'], 'day', '2026-07-17', 3)
    expect(consumeFn).toHaveBeenCalledWith('llm', 1)
    expect(consumeFn).toHaveBeenCalledWith('agg', 1)
  })
  it('guest account throws NotNetworkError', async () => {
    const m = await import('@/app/accountStore')
    ;(m.useAccountStore as unknown as { getState: () => unknown }).getState = () => ({ account: { id: 'g', type: 'guest', nickname: 'g', plan: 'guest', createdAt: '' } })
    okReply('{}')
    await expect(builtinLlm.classify('e1')).rejects.toBeInstanceOf(NotNetworkError)
  })
  it('401 → refresh → retry succeeds', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      if (calls === 1) return new Response('', { status: 401 })
      return new Response(JSON.stringify({ reply: JSON.stringify({ categorySlug: 'idea', tags: [], facets: {} }) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as never
    await builtinLlm.classify('e1')
    expect(calls).toBe(2)
    expect(localSession.get()?.jwt).toBe('newjwt')
    expect(refreshFn).toHaveBeenCalledOnce()
  })
  it('401 → refresh fails → SessionExpiredError + session cleared', async () => {
    refreshFn.mockRejectedValueOnce(new SessionExpiredError())
    globalThis.fetch = vi.fn(async () => new Response('', { status: 401 })) as never
    await expect(builtinLlm.classify('e1')).rejects.toBeInstanceOf(SessionExpiredError)
    expect(localSession.get()).toBeNull()
  })
  it('no session → SessionExpiredError', async () => {
    localSession.clear()
    okReply('{}')
    await expect(builtinLlm.classify('e1')).rejects.toBeInstanceOf(SessionExpiredError)
  })

  // ── A2 VLM 多模态 ──────────────────────────────────────────────
  it('含图条目走 /api/llm/chat 且 mediaDescription 落 EntryAi', async () => {
    // 照片 part（durationSec<=0 → image）+ 文本
    fixtures.entry = {
      id: 'e2', createdAt: '2026-07-17T10:00:00+08:00', updatedAt: '', status: 'idle',
      parts: [
        { type: 'text', content: '路边拍到一只猫' },
        { type: 'video', ref: 'm1', durationSec: 0 },
      ],
    }
    okReply(JSON.stringify({
      categorySlug: 'life', tags: ['cat'], facets: {},
      mediaDescription: { images: '一只橘猫蹲在路边的花坛上。' },
    }))
    const ai = await builtinLlm.classify('e2')
    expect(lastFetchUrl()).toContain('/api/llm/chat')
    // user message content 为多模态数组（含 image_url）
    const init = lastFetchInit()
    const body = JSON.parse(init.body as string)
    const userMsg = body.messages[body.messages.length - 1]
    expect(Array.isArray(userMsg.content)).toBe(true)
    expect(userMsg.content.some((p: { type: string }) => p.type === 'image_url')).toBe(true)
    expect(ai.mediaDescription?.images).toBe('一只橘猫蹲在路边的花坛上。')
  })

  it('extracts a first frame for an explicit zero-duration video while compressing legacy photos directly', async () => {
    const result = await collectEntryImages({
      ...fixtures.entry,
      parts: [
        { type: 'video', ref: 'photo', durationSec: 0 },
        { type: 'video', ref: 'movie', durationSec: 0, mime: 'video/mp4' },
      ],
    }, 10)
    expect(result).toHaveLength(2)
    expect(pickFrameTimes).not.toHaveBeenCalled()
    expect(extractFrame).toHaveBeenCalledOnce()
    expect(extractFrame).toHaveBeenCalledWith(fixtures.mediaBlob, 0)
    expect(compressImage).toHaveBeenNthCalledWith(1, fixtures.mediaBlob)
  })

  it('纯图无文本 + 图文请求 500 → throw 不降级', async () => {
    // 仅一张照片，无文本 part → content.trim()===''
    fixtures.entry = {
      id: 'e3', createdAt: '2026-07-17T10:00:00+08:00', updatedAt: '', status: 'idle',
      parts: [{ type: 'video', ref: 'm1', durationSec: 0 }],
    }
    statusReply(500, 'upstream error')
    await expect(builtinLlm.classify('e3')).rejects.toThrow(/IMAGE_INPUT_FAILED/)
    // 只调了一次 fetch（vlm），未降级到 /api/llm/chat
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
    expect(calls).toHaveLength(1)
    expect(String(calls[0][0])).toContain('/api/llm/chat')
  })

  it('含图+文本但 图文请求非 OK → 降级去图走 /api/llm/chat', async () => {
    fixtures.entry = {
      id: 'e4', createdAt: '2026-07-17T10:00:00+08:00', updatedAt: '', status: 'idle',
      parts: [
        { type: 'text', content: '有文本可降级' },
        { type: 'video', ref: 'm1', durationSec: 0 },
      ],
    }
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      if (calls === 1) return new Response('vlm boom', { status: 500 })
      return new Response(JSON.stringify({ reply: JSON.stringify({ categorySlug: 'idea', tags: [], facets: {} }) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as never
    const ai = await builtinLlm.classify('e4')
    expect(calls).toBe(2)
    expect(String((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[1][0])).toContain('/api/llm/chat')
    // 降级后无 mediaDescription
    expect(ai.mediaDescription).toBeUndefined()
  })

  it('aggregate 媒体统计透传（imageCount + mediaDescription 进 prompt）', async () => {
    fixtures.entry = {
      id: 'e5', createdAt: '2026-07-17T10:00:00+08:00', updatedAt: '', status: 'idle',
      parts: [
        { type: 'text', content: '今天看到的' },
        { type: 'video', ref: 'm1', durationSec: 0 }, // 照片 → image
        { type: 'video', ref: 'm2', durationSec: 12 }, // 真视频 → video
      ],
    }
    fixtures.ai = { summary: '看图', mediaDescription: { images: '一只橘猫。', videos: '猫跳上墙。' } }
    okReply(JSON.stringify({ sentences: ['x'], highlights: [] }))
    await builtinLlm.aggregate(['e5'], 'day', '2026-07-17', 3)
    const init = lastFetchInit()
    const bodyStr = init.body as string
    // buildAggregatePrompt 把 imageCount/videoCount/mediaDescription 编进 user content
    expect(bodyStr).toContain('图片=1张')
    expect(bodyStr).toContain('视频=1段')
    expect(bodyStr).toContain('一只橘猫。')
    expect(bodyStr).toContain('猫跳上墙。')
  })
})

// ── aggregate mediaBlock 安全网（W0：对齐 BYOK openAiCompatLlm.aggregate D28 兜底）──────
// BYOK 在 LLM 漏写「图片内容：/视频内容：」备注时用 VLM 原文（ai.mediaDescription）补齐；
// builtin 此前缺这张网，两路行为漂移（builtin 用户聚合摘要静默丢图/视频理解备注）。
describe('builtinLlm — aggregate mediaBlock 安全网（对齐 BYOK D28）', () => {
  const entryWith = (id: string, parts: Entry['parts']) => {
    fixtures.entry = {
      id, createdAt: '2026-07-17T10:00:00+08:00', updatedAt: '', status: 'idle',
      parts,
    }
  }

  it('LLM 漏写图片备注 + 有 VLM images 原文 → 摘要末尾补「图片内容：…」', async () => {
    entryWith('e6', [
      { type: 'text', content: '今天看到的' },
      { type: 'video', ref: 'm1', durationSec: 0 }, // 照片 → image
    ])
    fixtures.ai = { summary: '看图', mediaDescription: { images: '一只橘猫。' } }
    okReply(JSON.stringify({ sentences: ['今天很好。'], highlights: [] }))
    const ag = await builtinLlm.aggregate(['e6'], 'day', '2026-07-17', 3)
    expect(ag.summary).toBe('今天很好。\n\n图片内容：一只橘猫。')
  })

  it('LLM 漏写视频备注 + 有 VLM videos 原文 → 摘要末尾补「视频内容：…」', async () => {
    entryWith('e7', [
      { type: 'text', content: '今天看到的' },
      { type: 'video', ref: 'm2', durationSec: 12 }, // 真视频 → video
    ])
    fixtures.ai = { summary: '看视频', mediaDescription: { videos: '猫跳上墙。' } }
    okReply(JSON.stringify({ sentences: ['今天很好。'], highlights: [] }))
    const ag = await builtinLlm.aggregate(['e7'], 'day', '2026-07-17', 3)
    expect(ag.summary).toBe('今天很好。\n\n视频内容：猫跳上墙。')
  })

  it('图+视频都漏写 → 同段补齐，用「；」连接（与 BYOK 逐字节同格式）', async () => {
    entryWith('e8', [
      { type: 'text', content: '今天看到的' },
      { type: 'video', ref: 'm1', durationSec: 0 },
      { type: 'video', ref: 'm2', durationSec: 12 },
    ])
    fixtures.ai = { summary: '看图看视频', mediaDescription: { images: '一只橘猫。', videos: '猫跳上墙。' } }
    okReply(JSON.stringify({ sentences: ['x'], highlights: [] }))
    const ag = await builtinLlm.aggregate(['e8'], 'day', '2026-07-17', 3)
    expect(ag.summary).toBe('x\n\n图片内容：一只橘猫。；视频内容：猫跳上墙。')
  })

  it('LLM 已写「图片内容：」→ 不重复补（摘要原样）', async () => {
    entryWith('e9', [
      { type: 'text', content: '今天看到的' },
      { type: 'video', ref: 'm1', durationSec: 0 },
    ])
    fixtures.ai = { summary: '看图', mediaDescription: { images: '一只橘猫。' } }
    okReply(JSON.stringify({ sentences: ['今天很好。图片内容：一只猫在晒太阳。'], highlights: [] }))
    const ag = await builtinLlm.aggregate(['e9'], 'day', '2026-07-17', 3)
    expect(ag.summary).toBe('今天很好。图片内容：一只猫在晒太阳。')
  })

  it('含图但无 VLM 原文 → 补「图片内容：暂未识别」', async () => {
    entryWith('e10', [
      { type: 'text', content: '今天看到的' },
      { type: 'video', ref: 'm1', durationSec: 0 },
    ])
    fixtures.ai = { summary: '看图' } // 无 mediaDescription
    okReply(JSON.stringify({ sentences: ['今天很好。'], highlights: [] }))
    const ag = await builtinLlm.aggregate(['e10'], 'day', '2026-07-17', 3)
    expect(ag.summary).toBe('今天很好。\n\n图片内容：暂未识别')
  })

  it('无媒体条目 → 摘要原样不追加（守护：不过度补齐）', async () => {
    // 默认 fixtures.entry = 纯文本条目
    okReply(JSON.stringify({ sentences: ['纯文本的一天。'], highlights: [] }))
    const ag = await builtinLlm.aggregate(['e1'], 'day', '2026-07-17', 3)
    expect(ag.summary).toBe('纯文本的一天。')
  })
})

// ── extractMemory（AI 记忆自动提取，§4）──────────────────────────────────────
// 走 /api/llm/chat（chatFetch 内置 401→refresh 重试）+ consume('llm', 1)。
// parseMemoryReply 把 NULL/空 → null。BYOK 路径不 consume（在 openAiCompatLlm 测，此处只测 builtin）。
describe('builtinLlm — extractMemory', () => {
  it('非 NULL 回复 → 返记忆原文 + consume llm quota', async () => {
    okReply('我对花生过敏')
    const mem = await builtinLlm.extractMemory('别忘了我对花生过敏')
    expect(mem).toBe('我对花生过敏')
    expect(consumeFn).toHaveBeenCalledWith('llm', 1)
  })

  it('NULL 回复 → 返 null（仍 consume，LLM 已被调）', async () => {
    okReply('NULL')
    const mem = await builtinLlm.extractMemory('今天天气怎么样')
    expect(mem).toBeNull()
    expect(consumeFn).toHaveBeenCalledWith('llm', 1)
  })

  it('401 → refresh → retry succeeds（chatFetch 内置 401 处理）', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      if (calls === 1) return new Response('', { status: 401 })
      return new Response(JSON.stringify({ reply: '我对花生过敏' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as never
    const mem = await builtinLlm.extractMemory('记住我对花生过敏')
    expect(calls).toBe(2)
    expect(mem).toBe('我对花生过敏')
    expect(localSession.get()?.jwt).toBe('newjwt')
    expect(refreshFn).toHaveBeenCalledOnce()
  })

  it('guest account throws NotNetworkError', async () => {
    const m = await import('@/app/accountStore')
    ;(m.useAccountStore as unknown as { getState: () => unknown }).getState = () => ({
      account: { id: 'g', type: 'guest', nickname: 'g', plan: 'guest', createdAt: '' },
    })
    okReply('NULL')
    await expect(builtinLlm.extractMemory('hi')).rejects.toBeInstanceOf(NotNetworkError)
  })
})
