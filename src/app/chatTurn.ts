import { sameAnalyzedEntry } from './libraryActions'
import { focusedEntries, focusEvidence, missingFocusText } from './focusChat'
import { citationScope, historyText } from './chatReferences'
import { contextForNotes, noteContextStart } from './contentRevision'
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
import { extractPartialAnswer, visibleReply } from '@/adapters/sseStream'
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
  const focus = base.focusEntryIds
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
  const history = contextForNotes(previous, initial.entries)
  const now = new Date().toISOString()
  const user: ChatMessage = target?.question ?? { id: crypto.randomUUID(), role: 'user', content: text, createdAt: now }
  const replyId = target?.target.id ?? crypto.randomUUID()
  const prefix = target && replay?.mode === 'continue' && !noteContextStart([target.target], initial.entries)
    ? target.target.content : ''
  const run = beginChat(target ? before : appendMessage(before, user))
  const { signal } = run.controller
  const valid = () => chatExists(base.id, run.revision) && chatInProgress(base.id) === run
  const visible = () => get().conversation?.id === base.id
  const latest = () => visible() ? get().conversation! : run.snapshot
  const phase = (value: UiState['chatLoading']) => {
    run.phase = value
    if (valid() && visible()) set({ chatLoading: value })
  }
  const save = (snapshot: Conversation, changed = replyId, checkpoint = false) => {
    if (!valid()) return
    const create = (!initial.conversation || (!base.messages.length && focus !== undefined)) && changed === user.id
    void di.storage.saveConversation(snapshot, create ? undefined : { updateOnly: true, messageIds: [changed] }).then(() => {
      if (!checkpoint && chatExists(base.id, run.revision)) return get().refreshChatList()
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
  let scope = citationScope([])
  const partial = () => joinContinuation(prefix, scope.restore(extractPartialAnswer(accumulated), true))
  // Checkpoint only the readable reply, never reasoning, a partial JSON envelope
  // or the user's unsent text. Terminal writes always supersede the last draft.
  let checkpointTimer: ReturnType<typeof setTimeout> | undefined
  let checkpointText = prefix
  let withdrawn: () => boolean = () => false
  function checkpoint() {
    clearTimeout(checkpointTimer)
    checkpointTimer = undefined
    if (!valid() || !streaming || withdrawn()) return
    const content = partial()
    if (!content || content === checkpointText) return
    checkpointText = content
    const message = latest().messages.find(m => m.id === replyId)
    if (message?.streaming) save(replaceReply(latest(), { ...message, content }), replyId, true)
  }
  function onVisibility() {
    if (document.hidden) checkpoint()
  }
  function cleanup() {
    clearTimeout(checkpointTimer)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
  }
  const finish = (fields: Partial<ChatMessage> & { content: string }) => {
    if (!valid()) return
    clearTimeout(timer)
    cleanup()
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
    if (!valid() || withdrawn()) return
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
    if (!valid() || withdrawn()) return
    const content = partial()
    finish(content ? { content, interrupted: 'network' } : { content: t('chat.flow.network'), error: true })
    run.controller.abort()
  }
  let timeout = setTimeout(expire, 25_000)
  signal.addEventListener('abort', () => { cleanup(); clearTimeout(timer); clearTimeout(timeout) }, { once: true })
  try {
    const prior = chatHistory(history, CHAT_HISTORY_WINDOW, initial.entries)
    const selected = focus !== undefined ? focusedEntries(focus, initial.entries) : null
    if (focus !== undefined && !selected) {
      finish({ content: t('chat.edit.sourceChanged'), error: true, retryable: false })
      return
    }
    if (selected && missingFocusText(selected, initial.aiByEntry)) {
      finish({ content: t('focus.noText'), retryable: false })
      return
    }
    const evidence = selected ? focusEvidence(selected, initial.aiByEntry, text) : null
    // No intent classification or retrieval call is needed for a fixed reading list.
    const intent: ChatQuery = evidence ? {
      mode: 'analysis', kind: 'recall', keywords: evidence.terms, scope: null, followUp: !!prior.length,
    } : await di.llm.parseChatIntent(text, now,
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
      finish({ ...actionReply(query, get(), text, previous), retryable: false })
      return
    }
    const tool = query.kind === 'weather' || query.kind === 'search'
    phase(query.kind === 'weather' ? 'weather' : query.kind === 'search' ? 'search' : 'recall')
    let cites: ChatCite[] = []
    if (evidence) cites = evidence.cites
    else if (!tool) cites = await recallForTurn(query, text, initial, history, signal)
    if (!valid()) return
    const { extra, webSources } = await toolsForTurn(query, text, signal)
    if (!valid()) return
    withdrawn = () => {
      const state = get()
      if (state.entries === initial.entries && (!focus || initial.aiByEntry === state.aiByEntry)) return false
      const changed = cites.some(c => {
        const original = initial.entries.find(e => e.id === c.id)
        const current = state.entries.find(e => e.id === c.id)
        return original && (!current || original.mediaChangedAt !== current.mediaChangedAt ||
          (focus && (current.privateAt || current.deletedAt ||
            (current.updatedAt !== original.updatedAt && !sameAnalyzedEntry(original, current)) ||
            initial.aiByEntry[c.id]?.id !== state.aiByEntry[c.id]?.id)))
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
      evidence ? t('focus.instructions') : extra,
      selected?.some(e => e.parts.some(p => p.type === 'audio' && p.meeting?.turns?.length))
        ? t('focus.meetingRules') : '',
      query.mode ? 'Response mode = ' + query.mode : '',
      query.followUp && query.standalone ? 'Resolved question = ' + query.standalone : '',
      prefix ? (en ? 'Continue this incomplete answer. Return ONLY the missing suffix, without repeating: ' :
        '接续这段未完成的回答。answer 只写缺少的后半段，不重复已有文字：') + JSON.stringify((target ? historyText(target.target, initial.entries) : prefix).slice(-2400)) : '',
    ].filter(Boolean).join('\n')
    phase('answer')
    streaming = true
    replyTime = new Date().toISOString()
    run.snapshot = replaceReply(latest(), {
      id: replyId, replyToMessageId: user.id, role: 'assistant', content: prefix, streaming: true, createdAt: replyTime, trace,
    })
    if (visible()) set({ conversation: run.snapshot })
    save(run.snapshot)
    scope = citationScope(cites)
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    const answer = await di.llm.answerChat({ question: text, cites: scope.wire, conversation: prior, compactStream: true,
      ...(evidence ? { selectedOnly: true } : {}),
      extraSystem: extraSystem || undefined, signal }, event => {
      if (!valid() || event.type !== 'content' || withdrawn()) return
      accumulated += event.delta
      if (!checkpointTimer) checkpointTimer = setTimeout(checkpoint, 1500)
      if (!timer) timer = setTimeout(() => {
        timer = undefined
        if (!valid() || withdrawn()) return
        const content = partial()
        if (visible()) get().updateChatMessage(replyId, { content })
        run.snapshot = visible() ? get().conversation! : replaceReply(run.snapshot,
          { id: replyId, replyToMessageId: user.id, role: 'assistant', content, streaming: true, createdAt: replyTime, trace })
      }, 80)
    })
    if (!valid() || withdrawn()) return
    const body = stripLeadingDatePrefix(scope.restore(visibleReply(answer.answer)))
    if (!body.trim()) throw new Error('Empty reply')
    const validIds = new Set(cites.map(c => c.id))
    const content = joinContinuation(prefix, body)
    const cited = new Set([...answer.citedEntryIds.map(scope.resolve), ...(prefix ? target?.target.citedEntryIds ?? [] : [])])
    // Keep the same anchor for validated inline-only markers as for JSON citations.
    cleanReplyText(content, validIds, id => cited.add(id))
    const ids = [...cited].filter(id => validIds.has(id))
    const priorKeywords = history.messages.findLast(m => m.role === 'assistant' && !m.kind)?.trace?.intent?.keywords ?? []
    const cues = contextual ? [...query.keywords, ...priorKeywords] : query.keywords
    const msg = finish({
      content, citedEntryIds: ids, sources: sourceExcerpts(evidence?.anchors ?? cites, ids, cues), webSources,
      ...(answer.incomplete ? { interrupted: 'network' as const } : { followUps: suggested(query, answer.followUps?.filter(s => !/aji_ref\d+/i.test(s)), text, !!ids.length) }),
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
    if (!replay && !focus) void remember(get, set, run.snapshot, user, run.revision)
      .catch(() => console.warn('[chat] optional memory extraction unavailable'))
  } catch (error) {
    if (!valid() || withdrawn()) return
    const content = partial()
    if (content) finish({ content, interrupted: 'network', citedEntryIds: [] })
    else finish({ content: readableError(error), error: true, retryable: true })
  } finally {
    cleanup()
    clearTimeout(timer)
    clearTimeout(timeout)
  }
}
