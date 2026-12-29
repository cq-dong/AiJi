import { contextForNotes } from './contentRevision'
import type { ChatCite, ChatMessage, ChatQuery, ChatTrace, Conversation } from '@/domain/types'
import type { UiState } from './store'
import { di } from './di'
import { t } from './i18n'
import { getCurrentLang } from './currentLang'
import { getOwnerRevision } from './currentOwner'
import {
  CHAT_HISTORY_WINDOW, appendMessage, chatAnswerCache, chatHistory, ensureConversation, maybeRollSummary,
  stripLeadingDatePrefix,
} from './chatHelpers'
import { beginChat, changeChatView, chatExists, chatInProgress, discardChat, endChat, replaceReply, replayTarget } from './chatSession'
import { actionReply, hasReminderTime, needsContext, recallForTurn, resolveNoteLookup, sourceExcerpts, toolsForTurn } from './chatEvidence'
import { extractPartialAnswer } from '@/adapters/sseStream'
import { cleanReplyText } from '@/ui/screens/chat/bubbleContent'

type Get = () => UiState
type SetUi = (patch: Partial<UiState>) => void
type Replay = { id: string; mode: 'retry' | 'continue' }

function readableError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause)
  if (/401|403|BYOK|api.?key|not.?network|未配置|未登录/i.test(message)) return t('chat.flow.config')
  if (/429|quota|额度|配额/i.test(message)) return t('chat.flow.quota')
  if (/timeout|network|fetch|超时|网络/i.test(message)) return t('chat.flow.network')
  return t('chat.flow.retry')
}

function joinContinuation(prefix: string, delta: string) {
  if (!prefix || delta.startsWith(prefix)) return delta
  for (let i = Math.min(prefix.length, delta.length, 400); i >= 4; i--) {
    if (prefix.endsWith(delta.slice(0, i))) return prefix + delta.slice(i)
  }
  return prefix + delta
}

function suggested(query: ChatQuery, provided: string[] | undefined, question: string, hasSources: boolean) {
  if (query.mode === 'conversation') return undefined
  // Buttons become a user message. Reject suggestions written in the assistant's voice.
  const questions = provided?.filter(s => s.trim() && s.trim() !== question && !hasReminderTime(s) &&
    !/帮我记|记住|补充到|补进|修改|更新记录|添加|写入|提醒我|预约|安排在|我们约|remember (that|to)|remind me|edit (my|the)|book (it|the)/i.test(s) &&
    !/需要我|我帮你|你希望|你想|你还|你有没有|你打算|你觉得|你愿意|能帮你|would you|do you|shall I|want me to/i.test(s)).slice(0, 2)
  if (questions?.length) return questions
  if (!hasSources || (query.mode === 'lookup' && !query.followUp)) return undefined
  const next = query.mode === 'review' || query.mode === 'progress'
    ? [t('chat.flow.followReview'), t('chat.flow.followTimeline')]
    : [t('chat.flow.followEvidence'), t('chat.flow.followNext')]
  return next.filter(q => q !== question)
}

// Memory extraction never delays the reply or writes on behalf of a different account.
async function remember(get: Get, set: SetUi, conv: Conversation, user: ChatMessage, revision: number) {
  const valid = () => chatExists(conv.id, revision)
  const explicit = /记住|记一下|以后.*记|别忘了|给我记|\bremember\b/i.test(user.content)
  if (!valid() || (!explicit && get().settings.autoMemory === false)) return
  const known = get().memories.filter(m => m.enabled && !m.archivedAt).map(m => m.content).slice(0, 50)
  const content = await di.llm.extractMemory(user.content, known)
  if (!content || !valid()) return
  const previous = new Set(get().memories.map(m => m.id))
  await get().saveMemory(content, {
    sourceConversationId: conv.id,
    sourceConversationTitle: conv.messages.find(m => m.role === 'user')?.content.slice(0, 48) || t('chat.title'),
    sourceMessageId: user.id,
  })
  if (!valid()) return
  const memory = get().memories.find(m => m.sourceMessageId === user.id && !previous.has(m.id))
    ?? get().memories.find(m => m.sourceMessageId === user.id && m.content === content)
  const current = get().conversation
  if (!memory || current?.id !== conv.id) return
  const updated = appendMessage(current, {
    id: crypto.randomUUID(), role: 'assistant', createdAt: new Date().toISOString(),
    kind: 'memoryConfirm', memoryId: memory.id,
    content: t(explicit ? 'chat.memoryConfirm' : 'chat.memoryAutoConfirm', { content }),
  })
  set({ conversation: updated })
  const run = chatInProgress(conv.id)
  if (run) run.snapshot = updated
  await di.storage.saveConversation(updated, { updateOnly: true, messageIds: [updated.messages.at(-1)!.id] })
  if (valid()) await get().refreshChatList()
}

export async function sendChatTurn(get: Get, set: SetUi, raw: string, replay?: Replay): Promise<void> {
  const text = raw.trim()
  if (!text) return
  const initial = get()
  const base = ensureConversation(initial.conversation)
  if (!chatExists(base.id, getOwnerRevision())) return
  const target = replay && replayTarget(base, replay.id)
  if (replay && !target) return
  const running = chatInProgress(base.id)
  if (running) {
    if (replay) return
    running.stop()
  }
  changeChatView()
  const before = get().conversation ?? base
  const previous = target ? { ...before, messages: target.history } : before
  const history = contextForNotes(previous, initial.entries, target?.target)
  const now = new Date().toISOString()
  const user: ChatMessage = target?.question ?? { id: crypto.randomUUID(), role: 'user', content: text, createdAt: now }
  const replyId = target?.target.id ?? crypto.randomUUID()
  const prefix = history === previous && replay?.mode === 'continue' ? target?.target.content ?? '' : ''
  const run = beginChat(target ? before : appendMessage(before, user))
  const { signal } = run.controller
  const valid = () => chatExists(base.id, run.revision) && chatInProgress(base.id) === run
  const visible = () => get().conversation?.id === base.id
  const latest = () => visible() ? get().conversation! : run.snapshot
  const phase = (value: UiState['chatLoading']) => {
    run.phase = value
    if (valid() && visible()) set({ chatLoading: value })
  }
  const save = (snapshot: Conversation, changed = replyId) => {
    if (!valid()) return
    const create = !initial.conversation && changed === user.id
    void di.storage.saveConversation(snapshot, create ? undefined : { updateOnly: true, messageIds: [changed] }).then(() => {
      if (chatExists(base.id, run.revision)) return get().refreshChatList()
    }).catch(error => {
      if (error?.name === 'NotFoundError' && chatExists(base.id, run.revision)) {
        discardChat(base.id)
        if (visible()) set({ conversation: null, chatLoading: 'idle' })
        void get().refreshChatList()
      } else if (chatExists(base.id, run.revision)) console.warn('[chat] conversation persistence failed')
    })
  }
  let trace: ChatTrace | undefined
  let accumulated = ''
  let streaming = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let replyTime = now
  const partial = () => joinContinuation(prefix, extractPartialAnswer(accumulated))
  const finish = (fields: Partial<ChatMessage> & { content: string }) => {
    if (!valid()) return
    clearTimeout(timer)
    const message: ChatMessage = {
      id: replyId, replyToMessageId: user.id, role: 'assistant', createdAt: replyTime, ...(streaming ? { streaming: false } : {}),
      ...(trace ? { trace } : {}), ...fields,
    }
    const snapshot = replaceReply(latest(), message)
    run.snapshot = snapshot
    save(snapshot)
    endChat(run)
    if (visible()) set({ conversation: snapshot, chatLoading: 'idle' })
    return message
  }
  run.stop = () => {
    if (!valid()) return
    finish({ content: partial(), interrupted: 'stopped', streaming: false, retryable: true })
    run.controller.abort()
  }
  set({ conversation: run.snapshot, chatLoading: 'intent' })
  if (!target) save(run.snapshot, user.id)
  if (!initial.online) {
    finish({ content: t('chat.errOffline'), error: true })
    return
  }

  // Only debounce an immediate, verbatim duplicate of this same completed turn.
  // Immutable store snapshots cover edits to older entries, tags, memories and settings.
  const last = before.messages.at(-1)
  const cached = last && chatAnswerCache.get(last.id)
  if (!replay && cached && cached.conversation === before && cached.question === text &&
      cached.revision === run.revision && cached.entries === initial.entries && cached.ai === initial.aiByEntry &&
      cached.memories === initial.memories && cached.settings === initial.settings && cached.tags === initial.tags &&
      cached.categories === initial.categories && Date.now() - cached.at < 30_000) {
    finish({ content: last.content, citedEntryIds: last.citedEntryIds, sources: last.sources, followUps: last.followUps })
    void maybeRollSummary(run.snapshot)
    return
  }

  const expire = () => {
    if (!valid()) return
    const content = partial()
    finish(content ? { content, interrupted: 'network' } : { content: t('chat.flow.network'), error: true })
    run.controller.abort()
  }
  let timeout = setTimeout(expire, 25_000)
  signal.addEventListener('abort', () => { clearTimeout(timer); clearTimeout(timeout) }, { once: true })
  try {
    const prior = chatHistory(history, CHAT_HISTORY_WINDOW)
    const intent = await di.llm.parseChatIntent(text, now,
      initial.categories.map(({ slug, label }) => ({ slug, label })),
      { history: prior, summary: history.rollingSummary, signal })
    if (!valid()) return
    clearTimeout(timeout)
    timeout = setTimeout(expire, 120_000)
    const query = resolveNoteLookup(intent, text, initial, history)
    if (query.clarification) {
      finish({ content: query.clarification, retryable: false })
      return
    }
    if (query.kind === 'action' && !query.action) {
      finish({ content: t('chat.flow.actionDetail'), retryable: false })
      return
    }
    if (query.kind === 'action' && query.action) {
      finish({ ...actionReply(query, get(), text, history), retryable: false })
      return
    }
    const tool = query.kind === 'weather' || query.kind === 'search'
    phase(query.kind === 'weather' ? 'weather' : query.kind === 'search' ? 'search' : 'recall')
    let cites: ChatCite[] = []
    if (!tool) cites = await recallForTurn(query, text, initial, history, signal)
    if (!valid()) return
    const { extra, webSources } = await toolsForTurn(query, text, signal)
    if (!valid()) return
    const withdrawn = () => {
      const state = get()
      if (state.entries === initial.entries) return false
      const changed = cites.some(c => {
        const original = initial.entries.find(e => e.id === c.id)
        const current = state.entries.find(e => e.id === c.id)
        return original && (!current || original.mediaChangedAt !== current.mediaChangedAt)
      })
      if (!changed && contextForNotes(history, state.entries) === history) return false
      trace = undefined
      accumulated = ''
      finish({ content: t('chat.edit.sourceChanged'), retryable: true, error: true })
      run.controller.abort()
      return true
    }
    if (withdrawn()) return
    trace = {
      intent: {
        keywords: query.keywords ?? [], scope: query.scope, categorySlugs: query.categorySlugs,
        kind: query.kind, timeIntent: query.timeIntent, city: query.city,
      },
      recalled: cites.map(c => ({ id: c.id, label: c.title || initial.aiByEntry[c.id]?.titleSuggestion ||
        c.summary || c.textExcerpt.slice(0, 36) || t('chat.entryFallback') })),
    }
    const personal = query.mode === 'lookup' || query.mode === 'progress' || query.mode === 'review'
    const casual = query.mode === 'conversation' || query.mode === 'analysis' || /聊聊|商量|累了|你好|\bhello\b/i.test(text)
    const contextual = prior.length > 0 && (query.followUp || needsContext(text))
    if (!tool && !cites.length && !casual && !contextual && (personal || !query.timeIntent)) {
      finish({ content: t('chat.errNoCites'), citedEntryIds: [], retryable: false })
      return
    }
    const en = getCurrentLang() === 'en'
    const extraSystem = [
      history.rollingSummary ? t('chat.rollingSummary', { summary: history.rollingSummary.slice(0, 1600) }) : '',
      extra,
      query.mode ? 'Response mode = ' + query.mode : '',
      query.followUp && query.standalone ? 'Resolved question = ' + query.standalone : '',
      prefix ? (en ? 'Continue this incomplete answer. Return ONLY the missing suffix, without repeating: ' :
        '接续这段未完成的回答。answer 只写缺少的后半段，不重复已有文字：') + JSON.stringify(prefix.slice(-2400)) : '',
    ].filter(Boolean).join('\n')
    phase('answer')
    streaming = true
    replyTime = new Date().toISOString()
    run.snapshot = replaceReply(latest(), {
      id: replyId, replyToMessageId: user.id, role: 'assistant', content: prefix, streaming: true, createdAt: replyTime, trace,
    })
    if (visible()) set({ conversation: run.snapshot })
    save(run.snapshot)
    const answer = await di.llm.answerChat({ question: text, cites, conversation: prior, compactStream: true,
      extraSystem: extraSystem || undefined, signal }, event => {
      if (!valid() || event.type !== 'content' || withdrawn()) return
      accumulated += event.delta
      if (!timer) timer = setTimeout(() => {
        timer = undefined
        if (!valid()) return
        const content = partial()
        if (visible()) get().updateChatMessage(replyId, { content })
        run.snapshot = visible() ? get().conversation! : replaceReply(run.snapshot,
          { id: replyId, replyToMessageId: user.id, role: 'assistant', content, streaming: true, createdAt: replyTime, trace })
      }, 80)
    })
    if (!valid() || withdrawn()) return
    const body = stripLeadingDatePrefix(answer.answer)
    if (!body.trim()) throw new Error('Empty reply')
    const validIds = new Set(cites.map(c => c.id))
    const content = joinContinuation(prefix, body)
    const cited = new Set([...answer.citedEntryIds, ...(prefix ? target?.target.citedEntryIds ?? [] : [])])
    // Keep the same anchor for validated inline-only markers as for JSON citations.
    cleanReplyText(content, validIds, id => cited.add(id))
    const ids = [...cited].filter(id => validIds.has(id))
    const priorKeywords = history.messages.findLast(m => m.role === 'assistant' && !m.kind)?.trace?.intent?.keywords ?? []
    const cues = contextual ? [...query.keywords, ...priorKeywords] : query.keywords
    const msg = finish({
      content, citedEntryIds: ids, sources: sourceExcerpts(cites, ids, cues), webSources,
      ...(answer.incomplete ? { interrupted: 'network' as const } : { followUps: suggested(query, answer.followUps, text, !!ids.length) }),
    })
    if (!msg || answer.incomplete) return
    if (!tool && !replay && !query.timeIntent && !query.scope && !query.followUp && !needsContext(text) && !casual) {
      chatAnswerCache.clear()
      chatAnswerCache.set(msg.id, {
        at: Date.now(), revision: run.revision, conversation: run.snapshot, question: text,
        entries: initial.entries, ai: initial.aiByEntry, memories: initial.memories, settings: initial.settings,
        tags: initial.tags, categories: initial.categories,
      })
    }
    void maybeRollSummary(run.snapshot)
    if (!replay) void remember(get, set, run.snapshot, user, run.revision)
      .catch(() => console.warn('[chat] optional memory extraction unavailable'))
  } catch (error) {
    if (!valid()) return
    const content = partial()
    if (content) finish({ content, interrupted: 'network', citedEntryIds: [] })
    else finish({ content: readableError(error), error: true, retryable: true })
  } finally {
    clearTimeout(timer)
    clearTimeout(timeout)
  }
}
