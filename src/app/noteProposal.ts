import { getCurrentOwner } from './currentOwner'
import { noteReference } from '@/domain/noteReference'
import type { ChatMessage, ChatQuery, Conversation, Entry, Category } from '@/domain/types'
import { filterByScope, localRecall, resolveActionCategory, toCite } from '@/ui/screens/chat/helpers'
import type { UiState } from './store'
import { t } from './i18n'

type Action = NonNullable<ChatMessage['action']>
type Proposal = Pick<ChatMessage, 'content' | 'kind' | 'action' | 'trace'>

export function exactLocation(entry: Entry, phrase: string) {
  if (!phrase.trim()) return
  let result: { partIndex: number; offset: number } | undefined
  for (const [partIndex, part] of entry.parts.entries()) {
    if (part.type !== 'text') continue
    const offset = part.content.indexOf(phrase)
    if (offset < 0) continue
    if (result || part.content.indexOf(phrase, offset + 1) !== -1) return
    result = { partIndex, offset }
  }
  return result
}

// Only a recent, displayed source may supply an implicit target. Never trust an ID
// invented by a model or substitute a different note when a source has disappeared.
function referencedIds(previous: Conversation | undefined, hint: string, entries: Entry[]): string[] | undefined {
  const reference = noteReference(hint)
  if (reference === undefined) return
  const prior = previous?.messages.findLast(m => !m.actionReceiptFor && m.kind !== 'memoryConfirm')
  if (!prior || prior.role !== 'assistant' || prior.error || prior.interrupted || prior.streaming) return []
  const card = prior.action
  const candidates = card?.status === 'done' && card.appliedEntryId ? [card.appliedEntryId]
    : card?.status === 'ambiguous' || card?.status === 'pending' ? card.candidates.map(c => c.entryId)
      : [...prior.sources?.map(s => s.id) ?? [], ...prior.citedEntryIds ?? []]
  const visible = new Set(entries.filter(e => !e.privateAt && !e.deletedAt &&
    (!e.ownerId || e.ownerId === getCurrentOwner())).map(e => e.id))
  const recalled = prior.trace?.recalled
  const ids = [...new Set(candidates)].filter(id => visible.has(id) &&
    (card || !recalled || recalled.some(c => c.id === id)))
  if (reference === 'all') return ids
  const index = reference === 'last' ? ids.length : reference
  return ids[index - 1] ? [ids[index - 1]] : []
}

export function categoryFor(action: {categoryLabel?: string; categorySlug?: string}, categories: Category[]) {
  const label = action.categoryLabel?.trim()
  const norm = (v: string) => v.trim().toLowerCase()
  const literal = label ? categories.filter(c => norm(c.label) === norm(label)) : []
  const options = literal.length ? literal : label
    ? categories.filter(c => c.aliases.some(alias => norm(alias) === norm(label))) : []
  if (options.length > 1) return { slug: '', label: label!, isNew: false }
  if (options.length === 1) return { slug: options[0].slug, label: options[0].label, isNew: false }
  const match = resolveActionCategory(label ? { categoryLabel: label } : action, categories)
  if (!match.isNew) return match
  let slug = match.slug
  for (let n = 2; categories.some(c => c.slug === slug); n++) slug = match.slug + '-' + n
  return { ...match, slug }
}

export function noteProposal(q: ChatQuery, state: UiState, question: string, previous?: Conversation): Proposal {
  const act = q.action!
  const op = act.op ?? 'changeCategory'
  const hint = act.entryHint.trim()
  const { entries, aiByEntry, tags, categories } = state
  const body = op === 'renameEntry' ? act.text?.trim() : act.text
  const editing = op === 'renameEntry' || op === 'appendText' || op === 'replaceText'
  if ((!editing && op !== 'changeCategory' && op !== 'deleteEntry') ||
      /(?:不要|别再|先别|别删|请别|不用|不想|取消|如何|怎么(?:才能|删除|改|操作)|能否教我|举例|假设|如果|do not|don['’]t|how (?:do|can) i|what if)/i.test(question.split(/[“「『"]/)[0]) ||
      /^[「『“"][\s\S]*[”」』"]\s*[？?。]?$/.test(question)) return { content: t('chat.edit.unsafe') }
  if (op === 'deleteEntry' &&
      (!/删|移[到入].*回收站|放[到进].*回收站|扔.*回收站|\b(?:delete|trash|remove)\b/i.test(question) ||
       /(?:一段|一行|一句|某段|图片|照片|附件|录音|视频|标签|标题|分类|段落)(?:给我|给|都|全部)?删|(?:笔记|记录|条目)(?:里|中)的?.{1,40}删|删.{0,16}(?:一段|一行|一句|某段|图片|照片|附件|录音|视频|标签|标题|分类|段落)|\b(?:delete|remove) (?:a |the )?(?:line|paragraph|image|photo|tag|title)\b/i.test(question))) {
    return { content: t('chat.edit.unsafe') }
  }
  if (editing && (!body?.trim() || !question.includes(body) ||
      (op === 'replaceText' && act.oldText && !question.includes(act.oldText)))) {
    return { content: t('chat.edit.unsafe') }
  }
  if (op === 'replaceText' && !act.oldText?.trim()) return { content: t('chat.edit.exact') }
  if (op === 'changeCategory' && !act.categoryLabel?.trim() && !categories.some(c => c.slug === act.categorySlug))
    return { content: t('chat.edit.missingCategory') }
  const cat = op === 'changeCategory' ? categoryFor(act, categories) : null
  if (noteReference(hint) !== undefined && body?.includes(hint) &&
      !question.replace(body, '').includes(hint)) return { content: t('chat.edit.which') }
  const ids = referencedIds(previous, hint, entries)
  const terms = (q.keywords ?? []).filter(k => k && k !== body && k !== act.categoryLabel && k !== act.categorySlug &&
    (hint.includes(k) || question.includes(k)))
  const keywords = [...new Set([...terms, hint].filter(Boolean))]
  const query: ChatQuery = { ...q, kind: 'action', keywords, categorySlugs: undefined }
  const matches = ids === undefined
    ? localRecall(query, entries, aiByEntry, tags)
    : ids.flatMap(id => {
        const e = entries.find(item => item.id === id && !item.deletedAt)
        if (!e || (q.scope && !filterByScope(query, [e], aiByEntry).length)) return []
        return [toCite(e, aiByEntry[id], act.oldText ? [act.oldText] : [])]
      })
  if (ids && !matches.length) return { content: t('chat.edit.which') }
  const eligible = op === 'replaceText' ? matches.filter(c => {
    const entry = entries.find(e => e.id === c.id)
    return !!entry && !!exactLocation(entry, act.oldText!)
  }) : matches
  if (matches.length && !eligible.length) return { content: t('chat.edit.exact') }
  const candidates: Action['candidates'] = eligible.slice(0, 5).map(c => {
    const entry = entries.find(e => e.id === c.id)
    const ai = aiByEntry[c.id]
    return {
      entryId: c.id, label: entry?.title || c.title || ai?.titleSuggestion || ai?.summary || c.textExcerpt.slice(0, 36) || t('chat.entryFallback'),
      title: entry?.title, fromCategory: ai?.category || '',
      fromCategoryLabel: categories.find(cat => cat.slug === ai?.category)?.label || ai?.category || t('chat.edit.uncategorized'),
      createdAt: entry?.createdAt ?? c.createdAt, updatedAt: entry?.updatedAt,
      aiVersion: ai?.version ?? 0, analysisId: ai?.id,
      excerpt: entry && op === 'replaceText'
        ? toCite(entry, ai, [act.oldText!]).textExcerpt : c.textExcerpt.slice(0, 180),
    }
  })
  const trace = { intent: { keywords: q.keywords, kind: 'action' as const, scope: q.scope, actionHint: hint, timeIntent: q.timeIntent },
    recalled: candidates.map(c => ({ id: c.entryId, label: c.label })) }
  if (!candidates.length) return { trace, content: t(op === 'deleteEntry' ? 'chat.action.delete.notFound' : 'chat.action.notFound', { hint }) }
  return { content: '', kind: 'actionConfirm', trace, action: {
    ...(op === 'changeCategory' ? {} : { op }),
    ...(editing ? { text: body } : {}), ...(op === 'replaceText' ? { oldText: act.oldText } : {}),
    entryHint: hint, candidates, status: candidates.length === 1 ? 'pending' : 'ambiguous',
    toCategorySlug: cat?.slug ?? '', toCategoryLabel: cat?.label ?? '', ...(cat ? { isNewCategory: cat.isNew } : {}),
  } }
}
