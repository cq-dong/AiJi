// src/adapters/builtinLlm.ts
// Slice B 内置 key 代理 LLM 适配器：实现 LlmPort，所有调用代理到后端 POST /api/llm/chat。
// 后端注入真实 DeepSeek key 并扣配额；前端只持 JWT（network 账号会话）。
// 与 openAiCompatLlm（BYOK）共存——后续 llmProxy(T11) 按 settings.keySource 路由。
//
// 与 openAiCompatLlm 的差异仅 3 点：(1) fetch 端点 /api/llm/chat （支持图文）；
// (2) auth=JWT（401→refresh 重试一次，前端不持 LLM/VLM key）；(3) 每次 LLM/VLM 调用 bump 配额（consume('llm',1)）。
// Vision（A2，2026-07-21）：含图条目附 image_url 走后端 /api/llm/chat，
// settings.videoVisionEnabled 守门、collectEntryImages 抽图、buildPrompt 传 hasImages+locationAddress、
// 降级镜像 BYOK D14/D17（vlm 非 OK 且有文本→去图重发 /api/llm/chat；纯图无文本→throw）。
// prompt 组装 / JSON 解析 / EntryAi·Aggregate 构造逻辑复用 openAiCompatLlm 的 helper。
import type { LlmPort, ChatStreamEvent } from '@/ports'
import { NotNetworkError } from '@/ports'
import type { Aggregate, ChatAnswer, EntryAi } from '@/domain/types'
import { di } from '@/app/di'
import { getCurrentLang } from '@/app/currentLang'
import { useAccountStore } from '@/app/accountStore'
import { useQuotaStore } from '@/app/quotaStore'
import { resolveClassificationCategory } from '@/domain/categoryCatalog'
import { captureAuthScope, assertIdentityCurrent, requestWithSession, type IdentityScope } from './sessionRequest'
import { parseChatReply, readChatStream } from '@/adapters/sseStream'
import {
  entryText, toLocalIso, buildPrompt, parseJson,
  buildAggregatePrompt, parseAggregateJson,
  buildIntentPrompt, parseIntentJson,
  buildAnswerPrompt, parseAnswerJson, sanitizeInlineCites,
  buildExtractMemoryPrompt, parseMemoryReply,
  buildConversationSummaryPrompt,
  buildMemoryAdjudicationPrompt, parseAdjudicationJson,
  buildProactiveGreetingPrompt, parseProactiveGreetingReply,
  collectEntryImages, inferMediaType, loadEnabledMemoryContents,
  type VisionTextPart, type VisionImagePart,
} from '@/adapters/llmShared'

const BASE = import.meta.env.VITE_AIJI_BACKEND_BASE ?? ''

function assertNetwork(): void {
  const a = useAccountStore.getState().account
  if (!a || a.type !== 'network') throw new NotNetworkError()
}

// 统一 chat 端点：所有 LLM 方法组装成 OpenAI 兼容 messages 发后端。
// POST /api/llm/chat 支持文本与图片。后端注入真实 key 并扣配额。
// 401 → refresh 重试一次 → 再 401 抛 SessionExpiredError（SSE 流式响应同样可能 401，骨架共用）。
// role 用 string（非字面量联合）：buildIntentPrompt/buildAnswerPrompt 无显式返回类型，
// 推断为 role:string；这里放宽以接受所有 helper 产出，后端负责校验。
// extraBody（2026-09-28 流式输出）：流式答案轮传 { stream:true, thinking:true }，
// 服务端 /api/llm/chat 收到后上游 stream:true 并原样透传 SSE 字节（缺省行为不变）。
function chatFetch(
  scope: IdentityScope,
  messages: { role: string; content: unknown }[],
  extraBody?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Response> {
  return requestWithSession({
    scope,
    refresh: (token) => di.auth.refresh(token),
    request: (jwt) => fetch(`${BASE}/api/llm/chat`, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, opts: {}, ...extraBody }),
    }),
  })
}

// 从成功响应抽 reply 字符串。非 OK 抛带状态码错误（降级逻辑在 classify 内单独处理）。
async function extractReply(res: Response): Promise<string> {
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error(`builtinLlm HTTP ${res.status}: ${t.slice(0, 200)}`)
  }
  const data = await res.json()
  const reply = data?.reply
  if (typeof reply !== 'string') throw new Error('builtinLlm 响应缺 reply')
  return reply
}

// 纯文本路径快捷：fetch /api/llm/chat → 抽 reply。VLM 含图路径在 classify 内走 chatFetch + 降级。
async function chat(authScope: IdentityScope, messages: { role: string; content: unknown }[], signal?: AbortSignal): Promise<string> {
  const res = await chatFetch(authScope, messages, undefined, signal)
  const reply = await extractReply(res)
  assertIdentityCurrent(authScope)
  return reply
}

// 流式 answer 轮（2026-09-28 问 AI 流式输出）：POST /api/llm/chat 带 stream:true + thinking:true
// （builtin 链路答案轮启用思考模型，reasoning 实时流入「思考过程」折叠块），服务端透传上游 SSE。
// 逐帧分流与 BYOK answerChatStreaming 一致：reasoning_content → onEvent reasoning；
// content → 累积 rawAccum + onEvent content。收口一致：parseAnswerJson → sanitizeInlineCites
// → validIds 过滤。中途断流：rawAccum 有内容 → 宽容返回部分答案；空 → 抛错走现有 error 路径。
async function chatAnswerStreaming(
  authScope: IdentityScope,
  messages: { role: string; content: unknown }[],
  cites: { id: string }[],
  onEvent: (ev: ChatStreamEvent) => void,
  signal?: AbortSignal,
  compactStream?: boolean,
): Promise<ChatAnswer> {
  const res = await chatFetch(authScope, messages, {
    stream: true, thinking: true, ...(compactStream ? { compactStream: true } : {}),
  }, signal)
  if (!res.ok) {
    const t = await res.text().catch(() => '')
    throw new Error(`builtinLlm HTTP ${res.status}: ${t.slice(0, 200)}`)
  }
  // m8: 服务端在响应头到达时已计费（HTTP 200 即开始扣费，断流/空流也不例外），
  // 前端配额显示同步扣 1——必须在 res.ok 后立即扣，否则流式中途失败时客户端配额与服务端漂移。
  useQuotaStore.getState().consume('llm', 1)
  if (!res.body) throw new Error('builtinLlm 响应无 body（流式读取失败）')
  let rawAccum = ''
  let incomplete = false
  // rc9 实锤（2026-09-29）：老服务端未升级流式、忽略 stream:true，按旧格式返回 JSON {reply}
  // （content-type: application/json）——按 SSE 读会一无所获报「缺 content」。
  // 兼容：服务端显式声明 JSON → 按旧格式一次性解析，模拟一次 content 事件让 UI 正常出字；
  // content-type 为 text/event-stream（新服务端）或缺省 → SSE 路径逐字节不变。
  if ((res.headers.get('content-type') ?? '').includes('application/json')) {
    const data: unknown = await res.json().catch(() => null)
    assertIdentityCurrent(authScope)
    const reply = (data as { reply?: unknown } | null)?.reply
    if (typeof reply === 'string') rawAccum = reply
    if (rawAccum) onEvent({ type: 'content', delta: rawAccum })
  } else {
    const stream = await readChatStream(res.body, onEvent, () => {
      assertIdentityCurrent(authScope)
      signal?.throwIfAborted()
    })
    rawAccum = stream.raw
    incomplete = stream.incomplete
  }
  assertIdentityCurrent(authScope)
  if (!rawAccum.trim()) throw new Error('builtinLlm 响应缺 content')
  const parsed = parseChatReply(rawAccum, parseAnswerJson)
  const validIds = new Set(cites.map((c) => c.id))
  const citedEntryIds = parsed.citedEntryIds.filter((cid) => validIds.has(cid))
  // D29 内联引用清洗：与非流式分支同一 helper，双口径不漂移。
  const answer = sanitizeInlineCites(parsed.answer, validIds)
  return { ...parsed, answer, citedEntryIds, ...(incomplete ? { incomplete: true } : {}) } satisfies ChatAnswer
}

export const builtinLlm: LlmPort = {
  async classify(entryId) {
    assertNetwork()
    const authScope = captureAuthScope()
    const settings = await di.storage.getSettings()
    const entry = await di.storage.getEntry(entryId)
    if (!entry) throw new Error('entry not found: ' + entryId)
    const content = entryText(entry)
    const hasVideoParts = entry.parts.some((p) => p.type === 'video')
    if (!content.trim() && !hasVideoParts) throw new Error('条目无文本/媒体可分类')
    const categories = await di.storage.listCategories()
    const tags = await di.storage.listTags()
    const suppressedSlugs = (await di.storage.listSuppressedCategorySlugs?.()) ?? []
    // AI 记忆注入（2026-07-22 §3）：enabled 记忆 content 数组传入 buildPrompt。
    const memories = await loadEnabledMemoryContents()
    // 地点：entry.location.address（reverse geocoded）喂给 LLM 填 facets.place，
    // 让「类别地图·地点」能聚类。无 address（离线/未反查）时不喂，LLM 仍可从正文提取。
    const locationAddress = entry.location?.address?.trim() || entry.location?.label?.trim() || undefined
    // Vision：附图/视频帧（OpenAI image_url 多模态）。videoVisionEnabled 关 → 纯文本。
    // 图片与抽帧使用同一个主模型，客户端只持 JWT。
    let images: string[] = []
    if (settings.videoVisionEnabled && hasVideoParts) {
      images = await collectEntryImages(entry, settings.videoFrameIntervalSec)
    }
    const hasImages = images.length > 0
    if (!hasImages && !content.trim()) throw new Error('条目无文本/媒体可分类')
    const messages = buildPrompt(content, toLocalIso(entry.createdAt), categories, tags, hasImages, locationAddress, memories, suppressedSlugs)
    if (hasImages) {
      const userMsg = messages[messages.length - 1]
      if (typeof userMsg.content === 'string') {
        const imgNote = '\n\n（本条目另附图片/视频帧，请结合图像内容进行分类与摘要，并在 mediaDescription 字段返回图片/视频理解原文。）'
        const textPart: VisionTextPart = { type: 'text', text: userMsg.content + imgNote }
        const imgParts: VisionImagePart[] = images.map((u) => ({ type: 'image_url', image_url: { url: u } }))
        userMsg.content = [textPart, ...imgParts]
      }
    }
    let res = await chatFetch(authScope, messages)
    if (!res.ok && hasImages) {
      // 图文请求失败时，只有存在独立文字才可以重试。
      // 去图纯文本重发走 /api/llm/chat。但纯图无文本（content.trim()===''）不能降级——降级后
      // 空 prompt 会让 LLM 幻觉分类（照片被标 'voice' 等虚构标签）。直接 throw，标 entry failed。
      const errText = await res.text().catch(() => '')
      if (!content.trim()) {
        throw new Error(`IMAGE_INPUT_FAILED (HTTP ${res.status})`)
      }
      console.warn('[builtinLlm] vlm failed, falling back to text-only /api/llm/chat', res.status, errText.slice(0, 200))
      // 降级后无图，buildPrompt hasImages=false → 不请求 mediaDescription。
      const textMsgs = buildPrompt(content, toLocalIso(entry.createdAt), categories, tags, false, locationAddress, memories, suppressedSlugs)
      res = await chatFetch(authScope, textMsgs)
    }
    const raw = await extractReply(res)
    assertIdentityCurrent(authScope)
    useQuotaStore.getState().consume('llm', 1)
    const parsed = parseJson(raw)
    const now = new Date().toISOString()
    const dedupTags = [...new Set(parsed.tags ?? [])]
    // ⚠️ 以下 EntryAi 构造 + tag/category 涌现落库逻辑：逐行对照 openAiCompatLlm.classify 同段
    const tagSlugs = new Set(tags.map((t) => t.slug))
    for (const slug of dedupTags) {
      if (!tagSlugs.has(slug)) {
        assertIdentityCurrent(authScope)
        await di.storage.saveTag({ slug, label: slug, usageCount: 0, createdAt: now })
        tagSlugs.add(slug)
      }
    }
    const resolvedCategory = resolveClassificationCategory(
      parsed.categorySlug,
      parsed.categoryLabel,
      categories,
      new Set(suppressedSlugs),
      getCurrentLang(),
      now,
    )
    if (resolvedCategory.toSave) {
      assertIdentityCurrent(authScope)
      await di.storage.saveCategory(resolvedCategory.toSave)
    }
    const priorAi = await di.storage.getEntryAi(entryId)
    assertIdentityCurrent(authScope)
    const ai: EntryAi = {
      id: crypto.randomUUID(),
      entryId,
      version: (priorAi?.version ?? 0) + 1,
      category: resolvedCategory.slug,
      tags: dedupTags,
      facets: parsed.facets ?? {},
      titleSuggestion: parsed.titleSuggestion,
      summary: parsed.summary,
      reminderSuggestion: parsed.reminderSuggestion,
      // D21 镜像 BYOK：VLM 媒体理解原文（仅含图条目且 LLM 返回了该字段）。降级纯文本重发后无此字段。
      mediaDescription: parsed.mediaDescription,
      modelUsed: 'builtin-llm',
      createdAt: now,
    }
    return ai
  },

  async aggregate(entryIds, scope, range, detailLevel, id) {
    assertNetwork()
    const authScope = captureAuthScope()
    if (entryIds.length === 0) throw new Error('无条目可聚合')
    const entries = await Promise.all(
      entryIds.map(async (eid) => {
        const entry = await di.storage.getEntry(eid)
        if (!entry) return null
        const ai = await di.storage.getEntryAi(eid)
        // D28 镜像 BYOK：按 entry.parts 真实统计图片/视频数量 + 透传 ai?.mediaDescription，
        // 让文本模型在聚合摘要末尾综合成「图片内容：…；视频内容：…」备注。
        let imageCount = 0
        let videoCount = 0
        for (const p of entry.parts) {
          const mt = inferMediaType(p)
          if (mt === 'image') imageCount++
          else if (mt === 'video') videoCount++
        }
        return {
          id: eid,
          text: entryText(entry),
          aiSummary: ai?.summary,
          imageCount,
          videoCount,
          mediaDescription: ai?.mediaDescription,
        }
      }),
    )
    const valid = entries.flatMap((e) => (e === null ? [] : [e]))
    if (valid.length === 0) throw new Error('条目无文本可聚合')
    const clampedLevel = Math.min(5, Math.max(1, detailLevel ?? 3))
    const messages = buildAggregatePrompt(valid, scope, clampedLevel)
    const raw = await chat(authScope, messages)
    useQuotaStore.getState().consume('llm', 1)
    useQuotaStore.getState().consume('agg', 1)
    const parsed = parseAggregateJson(raw)
    // ⚠️ Aggregate 构造：逐行对照 openAiCompatLlm.aggregate 同段（scope/summary/highlights 字段）
    const now = new Date().toISOString()

    // D28: 文本模型已按 prompt 铁律在 sentences 末尾生成「图片内容：…；视频内容：…」备注。
    // 安全网：若 LLM 漏写（含图片但正文无「图片内容：」/含视频但无「视频内容：」），用 VLM 原文补上同格式备注。
    const baseSummary = parsed.sentences && parsed.sentences.length > 0 ? parsed.sentences.join('') : (parsed.summary ?? '')
    const imagesParts: string[] = []
    const videosParts: string[] = []
    for (const e of valid) {
      const md = e.mediaDescription
      if (!md) continue
      if (md.images && md.images.trim()) imagesParts.push(md.images.trim())
      if (md.videos && md.videos.trim()) videosParts.push(md.videos.trim())
    }
    const hasImages = valid.some((e) => e.imageCount > 0)
    const hasVideos = valid.some((e) => e.videoCount > 0)
    const mediaBlock: string[] = []
    if (hasImages && !baseSummary.includes('图片内容：')) {
      mediaBlock.push(`图片内容：${imagesParts.length > 0 ? imagesParts.join(' | ') : '暂未识别'}`)
    }
    if (hasVideos && !baseSummary.includes('视频内容：')) {
      mediaBlock.push(`视频内容：${videosParts.length > 0 ? videosParts.join(' | ') : '暂未识别'}`)
    }
    const summary = mediaBlock.length > 0 ? `${baseSummary}\n\n${mediaBlock.join('；')}` : baseSummary

    const ag: Aggregate = {
      id: id ?? crypto.randomUUID(),
      scope: { type: scope, range },
      summary,
      highlights: parsed.highlights,
      entryIds: valid.map((v) => v.id),
      modelUsed: 'builtin-llm',
      createdAt: now,
      stale: false,
      detailLevel: clampedLevel,
    }
    return ag
  },

  async parseChatIntent(question, nowIso, categories, context) {
    assertNetwork()
    const authScope = captureAuthScope()
    const messages = buildIntentPrompt(question, toLocalIso(nowIso), categories, context)
    const raw = await chat(authScope, messages, context?.signal)
    useQuotaStore.getState().consume('llm', 1)
    return parseIntentJson(raw)
  },

  async answerChat({ question, cites, conversation, extraSystem, signal, compactStream, selectedOnly }, onEvent) {
    assertNetwork()
    const authScope = captureAuthScope()
    // AI 记忆注入（2026-07-22 §3）：enabled 记忆 content 数组传入 buildAnswerPrompt。
    const memories = selectedOnly ? [] : await loadEnabledMemoryContents()
    const messages = buildAnswerPrompt(question, cites, conversation, memories, extraSystem)
    // 流式分支（2026-09-28）：onEvent 存在 → chatAnswerStreaming（SSE 逐帧分流）；
    // 省略 → 原非流式路径逐字节不变（向后兼容）。
    if (onEvent) return chatAnswerStreaming(authScope, messages, cites, onEvent, signal, compactStream)
    const raw = await chat(authScope, messages, signal)
    useQuotaStore.getState().consume('llm', 1)
    const parsed = parseChatReply(raw, parseAnswerJson)
    const validIds = new Set(cites.map((c) => c.id))
    const citedEntryIds = parsed.citedEntryIds.filter((cid) => validIds.has(cid))
    // 与 BYOK 路径（openAiCompatLlm.answerChat）对齐：清洗正文内联「（见 <id>）」引用，
    // 剔掉非 validIds 的臆造 id，避免 UI 拿非法 id 渲染原始 UUID/「已删除」。
    const answer = sanitizeInlineCites(parsed.answer, validIds)
    return { ...parsed, answer, citedEntryIds } satisfies ChatAnswer
  },

  // AI 记忆自动提取（2026-07-22 §4）：同 buildExtractMemoryPrompt 走 /api/llm/chat + consume('llm', 1)。
  // 401→refresh 重试由 chatFetch 内置处理；parseMemoryReply 把 NULL/空→null。
  // knownMemories 透传进提取 prompt 做判重（2026-09-10 陪伴化：每轮调用，去重靠它）。
  async extractMemory(text, knownMemories) {
    assertNetwork()
    const authScope = captureAuthScope()
    const messages = buildExtractMemoryPrompt(text, knownMemories)
    const raw = await chat(authScope, messages)
    useQuotaStore.getState().consume('llm', 1)
    return parseMemoryReply(raw)
  },

  // 内置服务没有 embeddings 端点。保留关键词降级，不发送文本、不扣配额。
  async embed(_texts, signal?: AbortSignal) {
    signal?.throwIfAborted()
    return null
  },

  // 滚动对话摘要（2026-10-03 P-B §2）：同 buildConversationSummaryPrompt 走 /api/llm/chat
  //（老服务端已支持）+ consume('llm', 1)。失败抛错由调用方吞掉（摘要失败不影响问答）。
  async summarizeConversation(prior, chunk) {
    assertNetwork()
    const authScope = captureAuthScope()
    const messages = buildConversationSummaryPrompt(prior, chunk)
    const raw = await chat(authScope, messages)
    useQuotaStore.getState().consume('llm', 1)
    return raw.trim()
  },

  // 记忆冲突裁决（2026-10-03 P-C §3）：prompt/解析与 BYOK 同源（buildMemoryAdjudicationPrompt
  // + parseAdjudicationJson），走 /api/llm/chat + consume('llm', 1)。抛错由调用方兜底默认 ADD。
  async adjudicateMemory(newMemory, similar) {
    assertNetwork()
    const authScope = captureAuthScope()
    const messages = buildMemoryAdjudicationPrompt(newMemory, similar)
    const raw = await chat(authScope, messages)
    useQuotaStore.getState().consume('llm', 1)
    return parseAdjudicationJson(raw, new Set(similar.map((s) => s.id)))
  },

  // P-D 契约桩（2026-10-03）：typecheck 过契约 commit，A 路替换真实实现。
  // P-D 主动触达（2026-10-03 §2）：prompt/NULL 解析与 BYOK 同源（buildProactiveGreetingPrompt
  // + parseProactiveGreetingReply），走 /api/llm/chat + consume('llm', 1)。
  // null = 无特别可说 → 调用方走模板兜底卡；抛错由调用方同样兜底模板 + console.warn。
  async proactiveGreeting(context) {
    assertNetwork()
    const authScope = captureAuthScope()
    const raw = await chat(authScope, buildProactiveGreetingPrompt(context))
    useQuotaStore.getState().consume('llm', 1)
    return parseProactiveGreetingReply(raw)
  },

  // ping 签名必须接受可选 opts（LlmPort.ping(opts?)），即使 builtin 忽略 opts
  async ping(_opts?: { url?: string; model?: string; key?: string }) {
    try {
      assertNetwork()
      const authScope = captureAuthScope()
      const started = performance.now()
      await chat(authScope, [{ role: 'user', content: 'ping' }])
      return { ok: true, latencyMs: Math.round(performance.now() - started) }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message.slice(0, 120) : String(e) }
    }
  },
}
