// Domain models — pure TS, zero I/O, framework-agnostic (PRD §7.3).
// erasableSyntaxOnly is on: no enums/namespaces/param-props. Use unions + `as const`.

export type PartType = 'text' | 'audio' | 'video'

// D7: media type annotation for LLM prompt chunking. Distinguishes photos
// (VideoPart durationSec=0) from videos, and labels source modality so the
// LLM can chunk "以下图片内容：" / "以下语音转文字：" etc. Optional on all parts;
// absent on pre-D7 parts → consumers infer from `type` (+ durationSec for photo).
export type MediaType = 'text' | 'image' | 'video' | 'audio'

export interface TextPart {
  type: 'text'
  content: string
  mediaType?: MediaType
}

export interface MeetingTurn {
  speaker: number // 1-based and local to a single recording, never a voiceprint.
  startMs: number
  endMs: number
  text: string
}

export interface MeetingInfo {
  speakerCount?: number // A hint only. The observed speaker count may differ.
  turns?: MeetingTurn[]
  names?: Record<number, string>
}

export interface AudioPart {
  meeting?: MeetingInfo
  bookmarks?: number[] // Distinct ascending cue points in whole seconds.
  type: 'audio'
  ref: string // OPFS blob ref (mock: placeholder)
  durationSec: number
  transcript?: string
  // D5: capture-time MIME (e.g. 'audio/webm'). OPFS files are stored under an
  // extension-less ref → getFile().type==="" on read-back, so the blob loses its
  // type. Carrying mime on the part lets export derive the right extension without
  // relying on OPFS filename→type inference. Absent on pre-D5 parts (→ fallback).
  mime?: string
  mediaType?: MediaType
}

export interface VideoPart {
  // Photos retain their existing media references and position in Entry.parts.
  // Optional metadata keeps older drafts, archives and synced notes readable.
  caption?: string
  width?: number
  height?: number
  type: 'video'
  ref: string
  durationSec: number
  transcript?: string
  // D5: capture-time MIME (see AudioPart.mime). 'image/jpeg' for photos.
  mime?: string
  mediaType?: MediaType
}

export type EntryPart = TextPart | AudioPart | VideoPart

export type EntryStatus =
  | 'idle'
  | 'processing' // AI 处理中
  | 'ready' // AI 已完成
  | 'failed' // AI 处理失败
  | 'offline-pending' // 离线待补跑

export interface Facets {
  mood?: string
  person?: string[]
  place?: string
  project?: string
  event?: string
}

export interface GeoPoint {
  lat: number
  lng: number
  label?: string // 反查地点名（可选；LLM/后置填）
  // D5: reverse-geocoded human-readable address (e.g. "北京市朝阳区望京街道").
  // Async-filled after capture (enrichLocation); absent when offline/timeout →
  // UI falls back to label ?? lat/lng. Separate from `label` (LLM-filled) to
  // avoid clobbering user-curated labels on re-geocode.
  address?: string
}

export interface Entry {
  id: string
  // 账号分区键（Slice B 本地账号分区）：'local'=未登录本地数据 | network account.id。
  // 可选仅为构造期便利——dexieStorage.saveEntry 强制盖章 ownerId=getCurrentOwner()，
  // 覆盖调用方传入值；db v7 upgrade 回填存量行 'local'。运行时所有行都有具体 ownerId。
  ownerId?: string
  createdAt: string // ISO
  updatedAt: string // ISO
  parts: EntryPart[]
  title?: string // Optional title supplied during capture
  moodSelf?: string // 可选用户自标情绪侧面
  location?: GeoPoint // 记录地点（settings.recordLocation 开时，采集时取一次）
  status: EntryStatus
  deferredReason?: 'offline' | 'quota' // Only meaningful for offline-pending.
  mediaChangedAt?: string // Last change to the ordered photo/video set.
  aiId?: string // 指向当前 EntryAi
  // D25: 最近一次 AI 处理失败的具体原因（processEntry catch 块写入，成功时清空）。
  // 让 FailedBody 显示可操作信息（如「LLM BYOK 未配置」「内容为空」），而非泛泛「网络异常」，
  // 用户能据此判断是去配 key、补转写文本，还是单纯重试。
  processError?: string
  // Wave 4: 30-day trash (soft delete). Set to ISO timestamp when trashed; absent = active.
  // listEntries filters these out; trash view surfaces them; hydrate purges >30d hard.
  // Kept separate from EntryStatus (AI-processing state) so recover = clear field, no
  // need to remember pre-delete status.
  deletedAt?: string
  // Private space timestamp. When set, the entry is hidden from home, search,
  // categories, summaries, and AI chat until unlocked inside the Private Space.
  privateAt?: string
  reflectionOf?: string // ID only. Resolve against the live visible notes.
  favoriteAt?: string // ISO, independent of the capture date
  projects?: string[] // User-curated membership, independent of AI facets
}

export interface EntryAi {
  manualFields?: ('summary' | 'titleSuggestion' | 'tags' | 'category')[]
  id: string
  entryId: string
  version: number
  category: string // category slug
  tags: string[] // tag slugs
  facets: Facets
  titleSuggestion?: string
  summary?: string
  // LLM-detected time-based reminder intent (B4). dueAt is absolute ISO 8601;
  // label is a short summary the user can edit in TodoConfirm (B6).
  // The suggestion is NOT a scheduled Reminder — user must confirm to create one (B5).
  reminderSuggestion?: { dueAt: string; label: string }
  // 用户已对"是否建待办"做出选择（创建或忽略）→ 持久旗标，detail 不再重复弹三按钮卡。
  // 仅 local state 会在屏卸载/重进时重置导致重现；此字段随 EntryAi 落 Dexie。
  todoDismissed?: boolean
  // D21: VLM 对条目内图片/视频的完整理解文本（分类同一次多模态调用返回，省一次 VLM 请求）。
  // images=照片理解、videos=视频理解，分开存以便摘要末尾分别标注。仅当 classify 走视觉
  // （images.length>0）且 LLM 返回了该字段时填；无图/纯文本条目省略。
  mediaDescription?: { images?: string; videos?: string }
  modelUsed: string
  createdAt: string
}

export type ReminderStatus = 'pending' | 'fired' | 'snoozed' | 'missed'

export interface Reminder {
  id: string
  taskKey?: string // Opaque message ID + source line. Never stores the conversation text.
  sourceEntryIds?: string[] // Multi-note tasks are visible only while every source is public.
  // 账号分区键（同 Entry）。saveReminder 强制盖章 getCurrentOwner()。
  ownerId?: string
  // P-F（2026-10-04）：entryId 改可选——chat 里用「提醒我……」建的提醒无源头条目。
  // 消费点须 null-guard（提醒屏跳详情/调度过滤，见 docs/acceptance/pf-companion-pack.md §③）。
  entryId?: string // links back to the Entry that gave rise to this reminder
  dueAt: string // ISO 8601 absolute timestamp (LLM-parsed, Q2)
  label: string // short description shown in notification + settings sheet
  status: ReminderStatus
  createdAt: string // ISO
}

export interface Category {
  slug: string
  // 账号分区键（同 Entry）。saveCategory 强制盖章 getCurrentOwner()。
  ownerId?: string
  label: string
  aliases: string[]
  usageCount: number
  accent?: 'catIdea' | 'catProject' | 'catPending' | 'catFail'
  createdAt: string
}

export interface Tag {
  slug: string
  // 账号分区键（同 Entry）。saveTag 强制盖章 getCurrentOwner()。
  ownerId?: string
  label: string
  usageCount: number
  createdAt: string
}

export type AggregateScopeType = 'day' | 'week' | 'month'

export interface Aggregate {
  id: string
  // 账号分区键（同 Entry）。saveAggregate 强制盖章 getCurrentOwner()。
  ownerId?: string
  scope: { type: AggregateScopeType; range: string } // range: '2026-07-15' / '2026-W28' / '2026-07'
  summary: string
  highlights?: string[] // optional LLM-highlighted key items
  entryIds: string[]
  modelUsed: string
  createdAt: string
  stale: boolean
  // Wave 3: detail level the digest was generated at (1-5). Absent on pre-Wave3
  // rows → treated as 3 (standard). Changing settings.aggregateDetailLevel marks
  // existing aggregates stale so recompute regenerates at the new verbosity.
  detailLevel?: number
}

// Wave 4: multi-row persistent capture drafts. Lets a user pause multiple in-progress
// entries and resume any later from the drafts view.
// Legacy unowned/numeric-key drafts remain in a separate read-only recovery table.
export interface Draft {
  reflectionOf?: string
  id: string
  ownerId?: string // Always set by the active StoragePort; optional for old exports.
  parts: EntryPart[]
  title?: string
  location?: GeoPoint
  createdAt: string
  updatedAt: string
}

export interface Settings {
  llmProvider: string
  apiKeyRef?: string
  llmUrl?: string // BYOK endpoint (OpenAI-compatible chat completions)
  llmModel?: string // e.g. 'deepseek-flash'
  // embedding 模型（2026-10-03 P-B 语义召回，BYOK 先行）：缺省 'text-embedding-3-small'。
  // 本期无设置页 UI，字段为未来留口；复用 BYOK baseUrl/key。
  embeddingModel?: string
  sttProvider: string
  sttModel?: string // e.g. 'paraformer-realtime-v2' (DashScope realtime WS, BYOK)
  sttKeyRef?: string // 'stt:key' when a key is set in SecretStorePort
  recordLocation: boolean
  dailyReminder: boolean
  theme: 'light' | 'dark' | 'system'
  profileCover?: 'sail' | 'coast' | 'night' | 'bloom' | 'auto'
  // A2: 首次运行 onboarding gating。onboarding 完成 → true；absent/undefined 视为未完成（存量用户首次也会见一次 onboarding，符合引入 gating 的预期）。
  onboarded?: boolean
  // Wave 3: aggregate digest verbosity (1-5, default 3). Stored on Aggregate so
  // changing this marks existing digests stale → recompute at new verbosity.
  aggregateDetailLevel: 1 | 2 | 3 | 4 | 5
  // P-F ②（2026-10-04）：周回顾总开关。缺省 true；false → 首页 mount 不再惰性触发
  // 上周 aggregate 重算（省 BYOK quota）。BYOK 未配置时调用自然失败静默，与开关无关。
  weeklyReviewEnabled?: boolean
  // Multimodal + universal BYOK (2026-07-17). STT dual-mode: 'stream'=DashScope
  // WS paraformer (works on public DashScope where REST is CORS/404-dead);
  // 'whisper'=OpenAI-compatible REST /audio/transcriptions (PI / OpenAI / Groq).
  // sttUrl: stream→DashScope WS base; whisper→OpenAI REST base (e.g. PI /compatible-mode/v1).
  sttMode: 'stream' | 'whisper'
  sttUrl?: string
  // Vision: classify 附图/视频帧总开关（默认 true）；videoFrameIntervalSec=视频抽帧间隔（默认 10s）。
  videoVisionEnabled: boolean
  videoFrameIntervalSec: number
  // Historical rows only. Retain these fields during updates without using them for routing.
  vlmProvider?: string
  vlmUrl?: string
  vlmModel?: string
  vlmKeyRef?: string
  // D24: 反向地理编码 BYOK Key（高德 web 服务）。未配 → 回落 Nominatim（OSM，国内网络常超时/不可达，
  // 此时地址显示退化为坐标）。配了高德 Key → 国内地址解析稳定可靠。Key 存 SecretStorePort('geocoding:key')。
  // 能力大补（2026-09-29）：同一 key 复用于高德天气 API（同为 Web 服务类型 key，天气查询无需新 key）。
  geocodingKeyRef?: string
  // 网络搜索 BYOK Key（2026-09-29 能力大补）：Tavily（api.tavily.com）。Key 存 SecretStorePort('search:key')。
  // 未配 → 问 AI 的搜索意图友好降级（answer 轮收降级数据块，引导去设置配置）。
  searchKeyRef?: string
  // Slice B：AI 调用来源。undefined 视同 'byok'；游客强制 'byok'（store 守卫）。
  keySource?: 'byok' | 'builtin'
  // i18n（2026-07-22）：界面语言。undefined = 未固化（boot hydrate 时按系统语言 detect 并写回，
  // 一次性——之后系统语言变化不跟随，用户在设置里手动改）。
  language?: 'zh' | 'en'
  // 云端同步（Phase 2）：开=保存即推+开 App 即拉+5min 兜底。仅 network 账号可开（UI 门）。
  syncEnabled?: boolean
  // AI 陪伴 · 自动记忆（2026-09-10）：聊天每轮自动提取值得长期记住的信息落 AI 记忆。
  // undefined 视同 true；显式「记住 X」意图不受此开关影响（用户明示永远生效）。
  // 关掉后只剩手动添加（设置→AI 记忆）。builtin 路径每次提取 consume('llm', 1)，
  // 在意配额的用户可关。
  autoMemory?: boolean
}

// ── AI Chat · 纯读检索 (docs/design/ai-chat-impl-plan.md) ───────────────────
// MVP: 单会话（conversations 表 id=1 单行），messages 内嵌数组。多会话 schema 预留，v1.1 再用。

// 问 AI 意图类别（2026-09-29 能力大补）：判别式单字段，dispatch/缓存旁路/trace 走一个 switch。
// undefined 视同 'recall'（旧解析结果/旧客户端兼容）。
export type ChatIntentKind = 'recall' | 'weather' | 'search' | 'action'

// LLM intent 轮解析问句→结构化 query。scope 为时间约束（null=不限时间）；
// keywords 用于本地 substring 召回；categorySlugs 可选过滤。LLM 不参与检索，只解析意图。
export interface ChatContext {
  history: { role: ChatMessageRole; content: string; date?: string }[]
  summary?: string
  signal?: AbortSignal
}

export type NoteActionOp = 'changeCategory' | 'createReminder' | 'deleteEntry' | 'renameEntry' | 'appendText' | 'replaceText'

export interface ChatQuery {
  mode?: 'lookup' | 'review' | 'progress' | 'analysis' | 'conversation'
  // The original question remains visible. Rewrite is used only for local recall.
  standalone?: string
  followUp?: boolean
  clarification?: string

  scope: { type: AggregateScopeType; range: string } | null
  keywords: string[]
  categorySlugs?: string[]
  // 能力大补（2026-09-29）：
  kind?: ChatIntentKind // weather=查天气 / search=搜网络 / action=改条目分类；缺省=recall
  // 问句含时间意图（今天/昨天/几点/周几，或需知道当前时间才能准确回答）→ answer 轮注入当前时间行。
  // 与 kind 正交：recall 问题也可能需要时间。严格 ===true 才生效。
  timeIntent?: boolean
  city?: string // weather：intent 轮从问句提取的城市名（无则调用方回落设备定位）
  // action：条目操作意图。entryHint=用户指的条目线索原文（「桂花拿铁那条」）；
  // categorySlug=命中现有类别的 slug；categoryLabel=用户说的类别名（slug 未命中时名称匹配/新类别）。
  // P-F（2026-10-04）：op 区分操作类型——changeCategory（缺省，旧兼容）/ createReminder / deleteEntry。
  // createReminder：reminderLabel=提醒文本原文；dueAt=intent 轮 LLM 直接解析自然语言时间为 ISO 8601
  // （prompt 给了 nowIso，「明天下午三点」→ 绝对时间戳；解析不出 → 缺省走模板追问，不落库）。
  action?: {
    op?: NoteActionOp
    text?: string
    oldText?: string
    entryHint: string
    categorySlug?: string
    categoryLabel?: string
    reminderLabel?: string
    dueAt?: string
  }
}

// 旧的 AI 说明按图片/视频整组保存。没有单张依据时省略 ref。
export interface MediaAnchor {
  kind: 'caption' | 'ai' | 'transcript'
  group: 'images' | 'videos'
  ref?: string
}

export interface ChatSource {
  id: string
  excerpt: string
  media?: MediaAnchor
}

// 压缩传给 answer LLM 的召回条目。ref 只供客户端定位，不拼入提示词。
export interface ChatCite {
  // Machine-generated descriptions of existing media, separate from user-authored text.
  mediaDescription?: EntryAi['mediaDescription']
  groupDescriptions?: MediaAnchor['group'][]
  mediaExcerpt?: { text: string; media: MediaAnchor }
  captions?: string[]
  captionOrdinal?: string
  title?: string
  id: string
  createdAt: string
  categorySlug: string
  tags: string[]
  summary?: string
  textExcerpt: string
  place?: string // entry.location.address 或 facets.place，让 answer LLM 能答地点相关问题
}

export type ChatMessageRole = 'user' | 'assistant'

// 用户消息只存 content；AI 消息存 content + citedEntryIds（后校验剔非法后的子集）。
// error 非空时 content 是失败文案、citedEntryIds 空。
// trace 只记录意图与召回信息，供回答依据展示。
export interface ChatTrace {
  intent?: {
    keywords: string[]
    scope?: { type: string; range: string } | null
    categorySlugs?: string[]
    // 能力大补（2026-09-29）：与 ChatQuery 同义，trace 面板展示用。
    kind?: ChatIntentKind
    timeIntent?: boolean
    city?: string
    actionHint?: string
  }
  recalled?: { id: string; label: string; score?: number }[]
  error?: string // 真实失败原因（error 消息才填）
  // 仅兼容旧记录。新会话不显示或持久化模型推理。
  reasoning?: string
}
export interface ChatMessage {
  // Local link to the copy saved from this reply. Resolve only in the active account.
  savedEntryId?: string
  taskChecks?: Record<number, boolean>
  replyToMessageId?: string
  actionReceiptFor?: string
  interrupted?: 'network' | 'stopped' | 'reload'
  sources?: ChatSource[]
  webSources?: { title: string; url: string }[]
  followUps?: string[]
  retryable?: boolean

  id: string
  role: ChatMessageRole
  content: string
  citedEntryIds?: string[]
  createdAt: string
  error?: boolean
  trace?: ChatTrace
  // 视觉分化（2026-09-10 陪伴化）：'memoryConfirm' = 系统确认（静默/显式记忆落库回执），
  // 渲染成安静的胶囊卡片而非助手对话气泡——系统回执 ≠ 伙伴在说话。
  // 'actionConfirm'（2026-09-29 能力大补）= 改条目分类确认卡：AI 提议、用户点确认才执行。
  kind?: 'memoryConfirm' | 'actionConfirm'
  memoryId?: string // memoryConfirm 对应的可撤销记忆
  memoryUndone?: boolean // 撤销状态持久化，避免重开会话后再次显示撤销按钮
  // actionConfirm 消息负载（2026-09-29）：条目/类别解析结果 + 状态机。
  // pending=单一候选待确认；ambiguous=多候选待选；done/cancelled=终态（静态回执）；
  // notFound=没匹配到条目（或确认时条目已删）。内存+落库双写，杀进程恢复后卡仍可操作。
  // P-F（2026-10-04）：op 区分操作（缺省=changeCategory，旧消息零迁移兼容）。
  // createReminder：无条目解析，candidates 空、reminderLabel/reminderDueAt 填好即 pending 卡。
  // deleteEntry：复用 changeCategory 的条目解析（entryHint→候选），确认后 trashEntry 软删。
  action?: {
    op?: NoteActionOp
    text?: string
    oldText?: string
    entryHint: string
    status: 'pending' | 'ambiguous' | 'done' | 'cancelled' | 'notFound' | 'stale' | 'undone'
    candidates: {
      entryId: string
      label: string
      fromCategory: string
      fromCategoryLabel?: string
      updatedAt?: string
      createdAt?: string
      title?: string
      excerpt?: string
      aiVersion?: number
      analysisId?: string
    }[]
    appliedEntryId?: string
    undo?: {
      updatedAt: string
      aiVersion: number
      analysisId?: string
      partIndex?: number
      offset?: number
      deletedAt?: string
      createdCategoryAt?: string
      priorManualFields?: EntryAi['manualFields']
    }
    toCategorySlug: string
    toCategoryLabel: string
    isNewCategory?: boolean
    reminderLabel?: string // createReminder：提醒文本
    reminderDueAt?: string // createReminder：ISO 8601（intent 轮已解析为绝对时间）
  }
  // 流式渲染中（2026-09-28 流式输出）：true = 该 assistant 消息正逐帧更新，UI 跳过入场
  // 动画并隐藏 LoadingBubble；结束置 false。内存态语义，Dexie 无需升版（messages 内嵌非索引）。
  streaming?: boolean
}

// MVP 单会话：固定 id=1。多会话时改 schema + listConversations，UI 不动。
export interface Conversation {
  // A thread with explicit sources is read-only and never falls back to library search.
  focusEntryIds?: string[]
  id: string
  // 账号分区键（同 Entry）。saveConversation 强制盖章 getCurrentOwner()。
  ownerId?: string
  messages: ChatMessage[]
  updatedAt: string
  // 滚动对话摘要（2026-10-03 P-B）：messages 区间 [summaryStart ?? 0, summarizedCount) 已被压缩进
  // rollingSummary；最近 6 条永远保持原文（与 chatHistory 窗口同边界）。
  // 非索引字段，Dexie 无需升版。清空对话/新会话时两字段一并清空；
  // summarizedCount > messages.length（杀进程恢复）按 0 处理重算。
  rollingSummary?: string
  summaryStart?: number
  summarizedCount?: number
}

// 条目向量（2026-10-03 P-B 语义召回）：Dexie v10 embeddings 表行。
// textHash 是被嵌文本的 hash——条目文本变了 → 重嵌；model 是第二重失效键（换模型重嵌）。
export interface EntryEmbedding {
  entryId: string // 主键
  ownerId: string
  vector: number[]
  model: string
  textHash: string
  updatedAt: string
}

// LLM answer 轮返回。citedEntryIds 必须来自传入 cites 的 id 集——port 层后校验剔非法。
export interface ChatAnswer {
  followUps?: string[]
  incomplete?: boolean
  answer: string
  citedEntryIds: string[]
}

// 使用反馈（settings → /feedback）。一次提交多条建议，每条 = 可选图片 + 文字。
// images 是 UI 已压缩的 Blob（≤1600px / JPEG 0.8）；适配器负责传图 + 建 Issue。
// 见 docs/superpowers/specs/2026-07-19-feedback-feature-design.md。
export interface FeedbackItem {
  text: string
  images: Blob[]
}

// AI 记忆（用户明确记忆）— docs/superpowers/specs/2026-07-22-ai-memory-design.md
// 用户显式书写的记忆/偏好，两个消费点：① answerChat 回答时参考；② classify 分类时遵循
// （如「X 都归到 Y 类」「我对花生过敏」）。enabled=false 停用不删除（不参与 prompt 注入）。
// 不加 kind/category 枚举——分类理解靠 content 自然语言本身，枚举是过度设计。
// 账号分区同 Entry：ownerId 可选 + save 盖章 + adoptLocal 收养（v8 新表，无存量回填负担）。
export interface Memory {
  id: string // uuid
  ownerId?: string // 账号分区（同 Entry）：save 强制盖章 getCurrentOwner()
  content: string // 用户原文
  enabled: boolean // 停用不删除（参与 prompt 与否的开关）
  createdAt: string // ISO
  updatedAt: string // ISO
  // P-C 记忆生命周期（2026-10-03，可选非索引字段，db 不升版）：
  // lastConfirmedAt 提取/裁决保留/手动恢复时刷新；缺省老数据按 createdAt 算。
  // sourceConversationId/sourceMessageId 指向首次提取该事实的聊天来源（可选，兼容旧记录）。
  // archivedAt 非空 = 过期自动归档（90 天未确认），区别于 enabled=false 手动停用；
  // prompt 注入过滤 archivedAt，UI 归档组可恢复（恢复清此字段）。
  lastConfirmedAt?: string // ISO
  archivedAt?: string // ISO
  sourceConversationId?: string
  sourceConversationTitle?: string
  sourceMessageId?: string
}

// P-C：记忆冲突裁决结果（向量初筛命中后 LLM 四选一，spec §3）。
// replace=同一事实的新值（旧行 enabled=false 留痕）；merge=互补合并（旧行 content=merged）；
// skip=旧记忆已覆盖（只刷 lastConfirmedAt）；add=全新信息（新行落库）。
export type MemoryVerdict =
  | { action: 'add' }
  | { action: 'replace'; oldId: string }
  | { action: 'merge'; oldId: string; merged: string }
  | { action: 'skip'; oldId?: string }
