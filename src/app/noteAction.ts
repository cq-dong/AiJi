import { linkedTo } from '@/domain/reminders'
import { clearEntryPeriods } from '@/adapters/summaryCache'
import { nextAnalysis } from './contentRevision'
import type { Aggregate, Category, ChatMessage, Conversation, Entry, EntryAi } from '@/domain/types'
import { scopeRange } from '@/domain/dateRange'
import { getCurrentOwner, getOwnerRevision } from './currentOwner'
import { chatExists, chatInProgress, replaceReply } from './chatSession'
import { chatAnswerCache } from './chatHelpers'
import { clearScheduledTimeout, scheduleReminders } from './reminderScheduler'
import { di } from './di'
import { t } from './i18n'
import { categoryFor, exactLocation } from './noteProposal'
import type { UiState } from './store'

type Action = NonNullable<ChatMessage['action']>
type Candidate = Action['candidates'][number]
type Selection = { entryId: string; text?: string; categoryLabel?: string; categorySlug?: string }
type Write = { entry: Entry; ai?: EntryAi; category?: Category; removedCategory?: string; action: Action; receipt: string; stale: Aggregate[] }
const requests = new Map<string, Promise<void>>()

function sameVersion(c: Candidate | NonNullable<Action['undo']>, e: Entry, ai?: EntryAi) {
  // Old cards did not capture revisions. Require a new proposal before writing.
  return !!c.updatedAt && c.updatedAt === e.updatedAt &&
    c.aiVersion === (ai?.version ?? 0) && c.analysisId === ai?.id
}

function editedText(entry: Entry, action: Action, text: string, undo: boolean) {
  const append = action.op === 'appendText'
  const parts = [...entry.parts]
  if (append && !undo) {
    parts.push({ type: 'text', mediaType: 'text', content: text })
    return { parts, partIndex: parts.length - 1 }
  }
  const original = undo ? action.text : action.oldText
  if (!original?.trim()) return
  const position = undo ? action.undo : exactLocation(entry, original)
  if (position?.partIndex === undefined) return
  const { partIndex, offset = 0 } = position
  const part = parts[partIndex]
  if (part?.type !== 'text' || part.content.slice(offset, offset + original.length) !== original) return
  if (append) {
    if (partIndex !== parts.length - 1 || part.content !== original) return
    parts.pop()
  } else {
    const replacement = undo ? action.oldText : text
    if (!replacement || replacement === original) return
    parts[partIndex] = { ...part, content: part.content.slice(0, offset) + replacement + part.content.slice(offset + original.length) }
  }
  return { parts, partIndex, offset }
}

async function writeNote(a: Action, c: Candidate, choice: Selection | 'undo', entry: Entry, ai?: EntryAi): Promise<Write | undefined> {
  const undo = choice === 'undo'
  const op = a.op ?? 'changeCategory'
  const db = di.storage
  const expected = undo ? a.undo : c
  if (!expected || !sameVersion(expected, entry, ai) || entry.deletedAt !== (undo ? a.undo?.deletedAt : undefined)) return
  if (!undo && ((c.createdAt && c.createdAt !== entry.createdAt) ||
      c.fromCategory !== (ai?.category ?? '') || c.title !== entry.title)) return
  if (entry.status === 'processing') throw new Error(t('chat.edit.busy'))
  const now = new Date(Math.max(Date.now(), (Date.parse(entry.updatedAt) || 0) + 1)).toISOString()
  const next = { ...entry, updatedAt: now }
  const card: Action = { ...a, status: undo ? 'undone' : 'done', appliedEntryId: entry.id, undo: undefined }
  let receipt: string
  let category: Category | undefined
  let analysis = ai
  let removedCategory: string | undefined
  let position: { partIndex?: number; offset?: number } = {}
  if (op === 'changeCategory') {
    const categories = await db.listCategories()
    const picked = !undo && choice.categoryLabel !== undefined ? choice.categoryLabel.trim() : undefined
    const explicit = !undo && choice.categorySlug ? categories.find(cat => cat.slug === choice.categorySlug) : undefined
    if (!undo && choice.categorySlug && (!explicit || explicit.label !== picked)) return
    const selected = explicit ? { slug: explicit.slug, label: explicit.label, isNew: false }
      : picked !== undefined ? categoryFor({ categoryLabel: picked }, categories)
      : { slug: a.toCategorySlug, label: a.toCategoryLabel, isNew: !!a.isNewCategory }
    const slug = undo ? c.fromCategory : selected.slug
    const target = categories.find(cat => cat.slug === slug)
    if (!undo) {
      if (!slug || !selected.label.trim() || selected.label.length > 60 || slug === ai?.category) throw new Error(t('chat.edit.noChange'))
      if (selected.isNew) {
        if (target || categories.some(cat => cat.label.toLowerCase() === selected.label.toLowerCase())) return
        category = { slug, label: selected.label, aliases: [], usageCount: 0, createdAt: now }
        await db.saveCategory(category)
      } else if (!target || target.label !== selected.label) return
      Object.assign(card, { toCategorySlug: slug, toCategoryLabel: selected.label, isNewCategory: selected.isNew })
    } else if ((slug && !target && c.fromCategoryLabel !== slug) || ai?.category !== a.toCategorySlug) return
    if (undo && !c.analysisId && ai?.modelUsed === 'manual') {
      await db.removeManualAnalysis(entry.id, ai.id)
      analysis = undefined
      delete next.aiId
    } else analysis = ai ? { ...ai, category: slug, version: ai.version + 1, createdAt: now }
      : { id: crypto.randomUUID(), entryId: entry.id, version: 1, category: slug, tags: [], facets: {}, createdAt: now, modelUsed: 'manual' }
    if (analysis) analysis.manualFields = undo ? a.undo?.priorManualFields
      : [...new Set([...(ai?.manualFields ?? []), 'category' as const])]
    receipt = t('chat.action.doneReceipt', { label: c.label, category: selected.label })
  } else if (op === 'deleteEntry') {
    if (undo) await db.recoverEntry(entry.id)
    else await db.trashEntry(entry.id)
    next.deletedAt = undo ? undefined : now
    receipt = t('chat.action.delete.done', { label: c.label })
  } else if (op === 'renameEntry' || op === 'appendText' || op === 'replaceText') {
    const raw = undo ? a.text : choice.text ?? a.text
    const text = op === 'renameEntry' ? raw?.trim() : raw
    if (!text?.trim() || text.length > (op === 'renameEntry' ? 60 : 4000)) throw new Error(t('chat.edit.unsafe'))
    card.text = text
    if (op === 'renameEntry') {
      if (undo && entry.title !== text) return
      if (!undo && entry.title === text) throw new Error(t('chat.edit.noChange'))
      next.title = undo ? c.title : text
      receipt = t('chat.edit.changedTitle', { label: c.label, text })
    } else {
      const changed = editedText(entry, a, text, undo)
      if (!changed) return
      next.parts = changed.parts
      position = { partIndex: changed.partIndex, offset: changed.offset }
      // Preserve previous analysis as a separate revision for undo. A new text version
      // must not feed the old summary or reminder into search or subsequent questions.
      if (ai) {
        const original = undo && c.analysisId ? await db.getAnalysisVersion(entry.id, c.analysisId) : undefined
        analysis = original ? { ...original, id: crypto.randomUUID(), version: ai.version + 1, createdAt: now }
          : nextAnalysis(ai, false, now)
      }
      receipt = t(op === 'appendText' ? 'chat.edit.appended' : 'chat.edit.replaced', { label: c.label })
    }
  } else return
  if (analysis && analysis !== ai) {
    await db.saveEntryAi(analysis)
    next.aiId = analysis.id
  }
  await db.saveEntry(next)
  await db.invalidateEmbedding(entry.id)
  if (undo && a.undo?.createdCategoryAt && op === 'changeCategory' &&
      await db.removeUnusedCategory(a.toCategorySlug, a.toCategoryLabel, a.undo.createdCategoryAt)) {
    removedCategory = a.toCategorySlug
  }
  if (undo) receipt = t('chat.edit.undone', { label: c.label })
  else card.undo = { updatedAt: now, aiVersion: analysis?.version ?? 0, analysisId: analysis?.id, deletedAt: next.deletedAt, createdCategoryAt: category?.createdAt, priorManualFields: ai?.manualFields, ...position }
  const stale: Aggregate[] = []
  for (const scope of ['day', 'week', 'month'] as const) {
    const agg = await db.getAggregate(scope, scopeRange(scope, new Date(entry.createdAt)))
    if (!agg || stale.some(x => x.id === agg.id)) continue
    const patch = { ...agg, stale: true, summary: '', highlights: [] }
    await db.saveAggregate(patch)
    stale.push(patch)
  }
  return { entry: next, ai: analysis, action: card, category, removedCategory, stale, receipt }
}

type View = () => UiState
type Update = (fn: (state: UiState) => Partial<UiState>) => void

// No network operation runs in this transaction. A failed receipt rolls back the
// entry, analysis, category and outbox as well. React updates only after commit.
async function commitNote(get: View, set: Update, conv: Conversation, msg: ChatMessage, choice: Selection | 'undo' | 'cancel', revision: number) {
  const alive = () => chatExists(conv.id, revision)
  const check = () => { if (!alive()) throw new DOMException('Chat unavailable', 'AbortError') }
  const db = di.storage
  const result = await db.noteTransaction(async () => {
    check()
    const stored = await db.getConversation(conv.id)
    check()
    const current = stored?.messages.find(m => m.id === msg.id)
    if (!stored || !current?.action || current.kind !== 'actionConfirm') throw new Error(t('chat.actionCard.stale'))
    const a = current.action
    if (JSON.stringify(a) !== JSON.stringify(msg.action)) {
      // A second tab may already have completed this exact card. Do not replay it.
      return { card: current, receipt: undefined, write: undefined }
    }
    let action: Action = a
    let write: Write | undefined
    let content: string | undefined
    if (choice === 'cancel') {
      action = { ...a, status: 'cancelled' }
      content = t('chat.action.cancelled')
    } else {
      const id = choice === 'undo' ? a.appliedEntryId : choice.entryId
      const candidate = a.candidates.find(c => c.entryId === id)
      if (!candidate || !id) return
      const entry = await db.getEntry(id)
      check()
      if (!entry || entry.privateAt || (entry.deletedAt && choice !== 'undo')) action = { ...a, status: 'notFound', undo: undefined }
      else {
        const ai = await db.getEntryAi(id)
        check()
        write = await writeNote(a, candidate, choice, entry, ai)
        action = write?.action ?? { ...a, status: 'stale', undo: undefined, appliedEntryId: id }
        content = write?.receipt
      }
    }
    check()
    const card = { ...current, action }
    const receipt: ChatMessage | undefined = content ? {
      id: crypto.randomUUID(), role: 'assistant', content, createdAt: new Date().toISOString(), actionReceiptFor: msg.id, retryable: false,
    } : undefined
    const base = get().conversation?.id === conv.id ? get().conversation! : stored
    await db.saveConversation(merge(base, card, receipt), { updateOnly: true, messageIds: receipt ? [card.id, receipt.id] : [card.id] })
    check()
    return { card, receipt, write }
  })
  if (!result || getOwnerRevision() !== revision) return
  const { card, receipt, write } = result
  const linked = write && card.action?.op === 'deleteEntry'
    ? get().reminders.filter(r => linkedTo(r, write.entry.id)) : []
  const restored = write && card.action?.op === 'deleteEntry' && !write.entry.deletedAt
    ? await di.storage.listReminders() : undefined
  if (getOwnerRevision() !== revision) return
  const active = chatInProgress(conv.id)
  if (active) active.snapshot = merge(active.snapshot, card, receipt)
  set(s => {
    const patch: Partial<UiState> = {}
    if (alive() && s.conversation?.id === conv.id) patch.conversation = merge(s.conversation, card, receipt)
    if (write) {
      const { entry, ai, category, stale } = write
      const other = s.entries.filter(item => item.id !== entry.id)
      patch.entries = entry.deletedAt ? other : [...other, entry].sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      if (card.action?.op === 'deleteEntry') {
        if (restored) patch.reminders = restored
        if (entry.deletedAt && linked.length) {
          patch.reminders = s.reminders.filter(r => !linkedTo(r, entry.id))
          if (linked.some(r => r.id === s.firingReminder?.reminderId)) patch.firingReminder = null
        }
        const rest = s.trashed.filter(e => e.id !== entry.id)
        patch.trashed = entry.deletedAt ? [entry, ...rest] : rest
      }
      if (ai) patch.aiByEntry = { ...s.aiByEntry, [entry.id]: ai }
      else if (s.aiByEntry[entry.id]) {
        patch.aiByEntry = { ...s.aiByEntry }
        delete patch.aiByEntry[entry.id]
      }
      if (write.removedCategory) patch.categories = s.categories.filter(c => c.slug !== write.removedCategory)
      if (category) patch.categories = [...s.categories.filter(c => c.slug !== category.slug), category]
      patch.aggregates = s.aggregates.map(ag => stale.find(a => a.id === ag.id) ?? ag)
      if (s.pendingReminder?.entryId === entry.id) patch.pendingReminder = null
    }
    return patch
  })
  if (write) {
    chatAnswerCache.clear()
    clearEntryPeriods(write.entry.createdAt)
    if (write.entry.deletedAt) {
      for (const r of linked) clearScheduledTimeout(r.id)
    } else if (card.action?.op === 'deleteEntry') scheduleReminders()
  }
  await get().refreshChatList()
}

function merge(base: Conversation, card: ChatMessage, receipt?: ChatMessage) {
  const replaced = replaceReply(base, card)
  const merged = receipt ? replaceReply(replaced, receipt) : replaced
  return { ...merged, updatedAt: new Date().toISOString() }
}

export function resolveNoteAction(get: View, set: Update, conv: Conversation, msg: ChatMessage, choice: Selection | 'undo' | 'cancel') {
  const a = msg.action!
  if (choice === 'undo' ? a.status !== 'done' || !a.undo : a.status !== 'pending' && a.status !== 'ambiguous') return
  const revision = getOwnerRevision()
  if (conv.ownerId && conv.ownerId !== getCurrentOwner()) return
  const key = JSON.stringify([revision, conv.id, msg.id])
  const pending = requests.get(key)
  if (pending) return pending
  const task = commitNote(get, set, conv, msg, choice, revision).finally(() => requests.delete(key))
  requests.set(key, task)
  return task
}
