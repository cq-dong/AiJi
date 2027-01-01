import { historyText } from './chatReferences'
import { noteContextStart } from './contentRevision'
import type { ChatCite, ChatMessage, Conversation, Entry, EntryAi, EntryEmbedding } from '@/domain/types'
import { dateKey, toCite } from '@/ui/screens/chat/helpers'
import { semanticArm, mergeCites, queryVectorCache, DEFAULT_EMBEDDING_MODEL } from '@/app/semanticRecall'
import { buildEmbeddingText, textHash, listEmbeddings, saveEmbedding, deleteStaleEmbeddings } from '@/data/embeddings'
import { chatExists } from './chatSession'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { di } from './di'
import type { UiState } from '@/app/store'

// store 创建后注入滚动摘要所需的会话读写接口，避免运行时循环依赖。
// 每轮问答的生命周期和取消由 chatSession 管理。
type ChatHelpersStore = {
  getState: () => Pick<UiState, 'conversation' | 'entries'>
  setState: (partial: Pick<UiState, 'conversation'>) => void
}
let useUiStore!: ChatHelpersStore

export function initChatHelpers(store: ChatHelpersStore): void {
  useUiStore = store
}

// 回答时带入的历史消息条数。
export const CHAT_HISTORY_WINDOW = 6

// Single-entry debounce, keyed by the previous assistant message, never a global question.
type AnswerStamp = Pick<UiState, 'entries' | 'memories' | 'settings' | 'tags' | 'categories'> & {
  revision: number; conversation: Conversation; question: string; ai: UiState['aiByEntry']; at: number
}
export const chatAnswerCache = new Map<string, AnswerStamp>()

// 到期时间短格式「M/D HH:MM」（与 reminders 屏 formatDueAt 同式）——建提醒回执文案用。
export function formatDueShort(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// conversation null → 新空会话（首次 sendMessage lazy-create，id=uuid）。
export function ensureConversation(c: Conversation | null): Conversation {
  return c ?? { id: crypto.randomUUID(), messages: [], updatedAt: new Date().toISOString() }
}

export function appendMessage(c: Conversation, m: ChatMessage): Conversation {
  return { ...c, messages: [...c.messages, m], updatedAt: m.createdAt }
}

// Finding 5 兜底（2026-09-29 rc9）：历史注入 prompt 带 [YYYY-MM-DD] 前缀，模型可能模仿该格式
// 把回答正文以 [日期] 开头（prompt 规则引导之外的第二道防线）。只 strip 开头一处——
// 正文中间的合法日期引用（如「[2026-09-29] 那天…」非开头）不动。
export function stripLeadingDatePrefix(text: string): string {
  return text.replace(/^\s*\[\d{4}-\d{2}-\d{2}\]\s*/, '')
}

// saveMemory 在队列中依次读取候选并写入，避免并发判重时覆盖其他任务的修改。
// store 在续接队列前捕获错误，单次保存失败不影响后续任务。
let memoryQueue: Promise<unknown> = Promise.resolve()

export function getMemoryQueue(): Promise<unknown> {
  return memoryQueue
}

export function setMemoryQueue(next: Promise<unknown>): void {
  memoryQueue = next
}

// 重载后流已中断，保留已有片段并标记为可恢复的中断消息。
export function stripStreamingFlags(conv: Conversation): Conversation {
  if (!conv.messages.some((m) => m.streaming)) return conv
  return { ...conv, messages: conv.messages.map((m) => (m.streaming ? { ...m, streaming: false, interrupted: 'reload' as const } : m)) }
}

// 取最近 N 条完整对话，跳过失败、中断、流式占位、操作回执和空消息。
// 每条附本地日期以解析跨天指代。当前问题由调用方另行追加。
export function chatHistory(conv: Conversation | null, limit: number, entries: Entry[] = []): { role: 'user' | 'assistant'; content: string; date?: string }[] {
  if (!conv) return []
  return conv.messages
    .filter((m) => !m.error && !m.interrupted && !m.streaming && !m.kind && m.content.trim())
    .slice(-limit)
    .map((m) => ({ role: m.role, content: historyText(m, entries).slice(0, 2400), date: dateKey(m.createdAt) }))
}

// 读取设置、生成问句向量和读取向量表共用这段等待时间，后台回填独立执行。
const SEMANTIC_TIMEOUT_MS = 2_000

// 语义召回只在指定范围内补充命中，由 mergeCites 合并排序。
// 查询超时、取消或向量不可用时保留原关键词结果。
export async function withSemanticArm(
  question: string,
  cites: ChatCite[],
  entries: Entry[],
  aiByEntry: Record<string, EntryAi>,
  allowed: Entry[] = entries,
  keywords: string[] = [],
  signal?: AbortSignal,
): Promise<ChatCite[]> {
  const embed = di.llm.embed
  if (!embed || signal?.aborted) return cites
  const revision = getOwnerRevision()
  const controller = new AbortController()
  const current = () => !controller.signal.aborted && revision === getOwnerRevision()
  // 超时只取消语义查询。即使适配器忽略 signal，也要结束等待，丢弃晚到的结果。
  const abort = () => controller.abort()
  const cancelled = new Promise<null>(resolve => {
    controller.signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  const wait = <T>(task: Promise<T>) => Promise.race([task, cancelled])
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, SEMANTIC_TIMEOUT_MS)
  try {
    // 与适配器从同一份设置读取模型名。问句缓存按账号版本和模型隔离。
    const settings = await wait(di.storage.getSettings().catch(() => null))
    if (!current()) return cites
    const model = settings?.embeddingModel ?? DEFAULT_EMBEDDING_MODEL
    const namespace = revision + ':' + model
    let qv = queryVectorCache.get(namespace, question)
    if (!qv) {
      const vecs = await wait(embed.call(di.llm, [question], controller.signal).catch(() => null))
      if (!current() || !vecs?.[0]?.length) return cites
      qv = vecs[0]
      queryVectorCache.set(namespace, question, qv)
    }
    const allRows = await wait(listEmbeddings())
    if (!allRows || !current()) return cites
    // GC 只按全量条目判断孤立行，不能误删超出本次检索范围的向量。
    const entryById = new Map(entries.map((e) => [e.id, e]))
    if (allRows.some(row => !entryById.has(row.entryId))) {
      void deleteStaleEmbeddings(new Set(entryById.keys())).catch((e) => console.warn('[store] stale embedding GC failed', e))
    }
    // 排序与回填共用同一份校验结果。即使超出本轮回填上限，旧向量也不能参与排序。
    const fresh = allRows.filter(row => {
      const entry = entryById.get(row.entryId)
      if (!entry || entry.deletedAt || row.model !== model) return false
      const text = buildEmbeddingText(entry, aiByEntry[entry.id])
      return text.trim().length > 0 && row.textHash === textHash(text)
    })
    void backfillEmbeddings(fresh, entries, aiByEntry, model)
    const eligible = new Set(allowed.map(e => e.id))
    const sem = semanticArm(qv, fresh.filter(row => eligible.has(row.entryId)))
    if (sem.length === 0) return cites
    const mergedIds = mergeCites(cites.map((c) => c.id), sem)
    const citeById = new Map(cites.map((c) => [c.id, c]))
    const merged: ChatCite[] = []
    for (const id of mergedIds) {
      const hit = citeById.get(id)
      if (hit) {
        merged.push(hit)
        continue
      }
      // 语义臂新命中：复用 localRecall 同一压缩逻辑造 ChatCite（形状与关键词臂一致）。
      const e = entryById.get(id)
      if (e) merged.push(toCite(e, aiByEntry[e.id], keywords, question))
    }
    return merged
  } catch (e) {
    console.warn('[store] semantic arm failed, fallback to keyword recall', e)
    return cites
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

// 按本轮模型后台补齐缺失或过期的向量，每轮最多处理 20 条 ready 记录。
async function backfillEmbeddings(
  fresh: EntryEmbedding[],
  entries: Entry[],
  aiByEntry: Record<string, EntryAi>,
  model: string,
): Promise<void> {
  const revision = getOwnerRevision()
  const embed = di.llm.embed
  if (!embed) return
  try {
    const freshIds = new Set(fresh.map(row => row.entryId))
    const targets: { entry: Entry; text: string; hash: string }[] = []
    for (const entry of entries) {
      if (entry.status !== 'ready' || entry.deletedAt || freshIds.has(entry.id)) continue
      const text = buildEmbeddingText(entry, aiByEntry[entry.id])
      if (!text.trim()) continue
      targets.push({ entry, text, hash: textHash(text) })
      if (targets.length >= 20) break
    }
    if (targets.length === 0) return
    const vecs = await embed.call(di.llm, targets.map((x) => x.text)).catch(() => null)
    if (!vecs) return
    const now = new Date().toISOString()
    for (let i = 0; i < targets.length; i++) {
      if (revision !== getOwnerRevision()) return
      const v = vecs[i]
      if (!v || v.length === 0) continue
      await saveEmbedding({
        entryId: targets[i].entry.id,
        ownerId: getCurrentOwner(),
        vector: v,
        model,
        textHash: targets[i].hash,
        updatedAt: now,
      })
    }
  } catch (e) {
    console.warn('[store] embedding backfill failed', e)
  }
}

// 增量嵌（spec §1）：processEntry classify 成功后 fire-and-forget 嵌该条目。
// embed 缺席/失败静默——绝不影响条目处理主流程。
export async function embedEntryNow(entry: Entry, ai: EntryAi): Promise<void> {
  const revision = getOwnerRevision()
  const embed = di.llm.embed
  if (!embed) return
  try {
    const text = buildEmbeddingText(entry, ai)
    if (!text.trim()) return
    // model 与适配器同源（accept-pb 修 1）：读 Dexie settings，不用 uiStore 内存态。
    const settings = await di.storage.getSettings().catch(() => null)
    const model = settings?.embeddingModel ?? DEFAULT_EMBEDDING_MODEL
    if (revision !== getOwnerRevision()) return
    const vecs = await embed.call(di.llm, [text]).catch(() => null)
    if (revision !== getOwnerRevision()) return
    const v = vecs?.[0]
    if (!v || v.length === 0) return
    await saveEmbedding({
      entryId: entry.id,
      ownerId: getCurrentOwner(),
      vector: v,
      model,
      textHash: textHash(text),
      updatedAt: new Date().toISOString(),
    })
  } catch (e) {
    console.warn('[store] embedEntry failed', e)
  }
}

// ── P-B 滚动对话摘要（2026-10-03 spec §2）────────────────────────────────
// 回答结束后异步更新摘要。未压缩消息超过 10 条时，保留最近 6 条，压缩此前的有效对话。
export async function maybeRollSummary(conv: Conversation): Promise<void> {
  const revision = getOwnerRevision()
  if (typeof di.llm.summarizeConversation !== 'function') return
  try {
    const total = conv.messages.length
    if (total <= 10) return
    const end = total - CHAT_HISTORY_WINDOW
    const entries = useUiStore.getState().entries
    // Only the prefix enters this request. A hidden note in that prefix
    // invalidates its summary, not the rest of the conversation forever.
    const prefix = conv.messages.slice(0, end)
    const floor = noteContextStart(prefix, entries)
    const prior = conv.summarizedCount ?? 0
    const reusable = (conv.summaryStart ?? 0) >= floor && prior >= floor && prior <= total
    const start = reusable ? prior : floor
    if (total - start <= 10) return
    const chunk = prefix
      .slice(start)
      .filter((m) => !m.error && !m.interrupted && !m.streaming && !m.kind && m.content.trim())
      .map((m) => ({ role: m.role, content: historyText(m, entries).slice(0, 2400), date: dateKey(m.createdAt) }))
    if (chunk.length === 0) return
    const summary = await di.llm.summarizeConversation(reusable ? conv.rollingSummary ?? null : null, chunk)
    if (!summary || !chatExists(conv.id, revision) || noteContextStart(prefix, useUiStore.getState().entries) !== floor) return
    // 摘要生成期间可能有新消息、重试或删除。读取最新会话，仅更新仍存在的会话的摘要。
    const cur = useUiStore.getState().conversation
    const base = cur?.id === conv.id ? cur : await di.storage.getConversation(conv.id)
    if (!base || !chatExists(conv.id, revision) || ((base.summarizedCount ?? 0) >= end && (base.summarizedCount ?? 0) <= base.messages.length)) return
    const next: Conversation = { ...base, rollingSummary: summary, ...(floor || base.summaryStart ? { summaryStart: floor } : {}), summarizedCount: Math.min(end, base.messages.length) }
    if (cur?.id === conv.id) useUiStore.setState({ conversation: next })
    await di.storage.saveConversation(next, { updateOnly: true, messageIds: [] })
  } catch (e) {
    console.warn('[store] rolling summary failed', e)
  }
}
