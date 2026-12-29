import { describe, it, expect, beforeEach, vi } from 'vitest'
import { di } from '@/app/di'
import { openAiCompatLlm } from '@/adapters/openAiCompatLlm'

// M3 回归锁（2026-12-08）：classify 的 vision 去图降级重发必须传 { fallback: false }。
// 背景：postChat 在「规范化改写过 + 路由 404」时会回退原填地址重试一次。classify 含图条目
// 首轮若 404，会走「去图纯文本重发」——若这次重发仍允许回退，单次分类最坏 4 次请求
// （其中两次带 base64 图，弱网/移动端下带宽与时延放大实打实）。
// 本文件断言：最坏恰好 3 次，且第 3 次打的是规范化地址（未被再回退）。

const fixtures = vi.hoisted(() => ({
  settings: {
    llmUrl: 'https://gw.example.com', // 裸域名 → 每次 postChat 都会规范化
    llmModel: 'deepseek-v4-flash',
    videoVisionEnabled: true,
    videoFrameIntervalSec: 10,
    // vlmUrl/vlmModel 留空 + builtinDefaults mock 置空 → vision 回落主 LLM（见下方 mock 注释）
    vlmUrl: undefined as string | undefined,
    vlmModel: undefined as string | undefined,
  },
  // 1 段文本 + 1 个 video part → hasImages 走 vision 分支，content 非空故允许降级重发
  entry: {
    id: 'e1',
    createdAt: '2026-07-17T10:00:00+08:00',
    updatedAt: '',
    status: 'idle' as const,
    parts: [
      { type: 'text', content: '测试内容' },
      { type: 'video', mediaRef: 'm1', durationSec: 0 },
    ],
  },
}))

vi.mock('@/app/di', () => ({
  di: {
    storage: {
      getSettings: vi.fn(async () => fixtures.settings),
      getEntry: vi.fn(async () => fixtures.entry),
      getEntryAi: vi.fn(async () => undefined),
      listCategories: vi.fn(async () => []),
      listTags: vi.fn(async () => []),
      listMemories: vi.fn(async () => []),
      saveTag: vi.fn(async () => {}),
      saveCategory: vi.fn(async () => {}),
      getMedia: vi.fn(async () => new Blob(['x'], { type: 'video/mp4' })),
    },
    secrets: { get: vi.fn(async () => 'sk-test') },
  },
}))

// collectEntryImages 依赖 visionMedia（canvas/createImageBitmap，jsdom 无）→ mock 假 data URL。
vi.mock('@/adapters/visionMedia', () => ({
  compressImage: vi.fn(async () => 'data:image/jpeg;base64,AAAA'),
  pickFrameTimes: vi.fn(() => [0]),
  extractFrame: vi.fn(async () => new Blob(['f'], { type: 'image/jpeg' })),
}))

const fetchUrls = (): string[] =>
  (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]))

const always404 = () => {
  globalThis.fetch = vi.fn(async () =>
    new Response('{"error":{"message":"Not Found","type":"not_found_error"}}', { status: 404 }),
  ) as never
}

beforeEach(() => {
  vi.clearAllMocks()
  fixtures.settings.llmUrl = 'https://gw.example.com'
  fixtures.settings.vlmUrl = undefined
  fixtures.settings.vlmModel = undefined
})

describe('classify × postChat 回退（M3）', () => {
  it('★ 含图条目全 404 → 恰好 3 次请求（首轮 2 + 降级 1），降级重发不再回退', async () => {
    always404()
    await expect(openAiCompatLlm.classify('e1')).rejects.toThrow(/404/)
    const urls = fetchUrls()
    expect(urls).toHaveLength(3)
    expect(urls[0]).toBe('https://gw.example.com/v1/chat/completions') // 首轮规范化
    expect(urls[1]).toBe('https://gw.example.com') // 首轮回退原填
    expect(urls[2]).toBe('https://gw.example.com/v1/chat/completions') // 降级重发：规范化，未再回退
  })

  it('★ 降级重发不打原填地址（证明 fallback:false 生效，非碰巧）', async () => {
    always404()
    await expect(openAiCompatLlm.classify('e1')).rejects.toThrow(/404/)
    const urls = fetchUrls()
    // 原填地址只应出现 1 次（首轮回退）；若降级也回退会出现 2 次
    expect(urls.filter((u) => u === 'https://gw.example.com')).toHaveLength(1)
  })

  it('llmUrl 已是完整 URL（不触发规范化）→ 无回退，含图 404 降级共 2 次', async () => {
    fixtures.settings.llmUrl = 'https://gw.example.com/v1/chat/completions'
    always404()
    await expect(openAiCompatLlm.classify('e1')).rejects.toThrow(/404/)
    const urls = fetchUrls()
    expect(urls).toHaveLength(2)
    expect(urls.every((u) => u === 'https://gw.example.com/v1/chat/completions')).toBe(true)
  })
})

it('旧图库的照片仍使用统一图文模型，只读主密钥，并保留图片识别结果', async () => {
  fixtures.settings.llmUrl = 'https://api.deepseek.com/v1'
  fixtures.settings.vlmUrl = 'https://unused.example/v1'
  fixtures.settings.vlmModel = 'old-vision'
  const reply = { categorySlug: 'art', tags: [], mediaDescription: { images: '红色正方形和蓝色圆形' } }
  const upstream = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
    choices: [{ message: { content: JSON.stringify(reply) } }],
  }))
  vi.stubGlobal('fetch', upstream)
  try {
    const result = await openAiCompatLlm.classify('e1')
    expect(di.secrets.get).toHaveBeenCalledExactlyOnceWith('llm:key')
    expect(upstream).toHaveBeenCalledOnce()
    const [url, init] = upstream.mock.calls[0]
    expect(url).toBe('https://api.deepseek.com/v1/chat/completions')
    const body = JSON.parse(String(init.body))
    expect(body.model).toBe('deepseek-flash')
    expect(body.messages.at(-1).content[1].type).toBe('image_url')
    expect(result.modelUsed).toBe('deepseek-flash')
    expect(result.mediaDescription).toEqual(reply.mediaDescription)
  } finally {
    vi.unstubAllGlobals()
  }
})
