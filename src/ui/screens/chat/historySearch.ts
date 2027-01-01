import { noteContextStart } from '@/app/contentRevision'
import { FOCUS_LIMIT, focusAnalysis } from '@/app/focusChat'
import { foldWidth } from '@/domain/mediaEvidence'
import { rewriteCitations } from '@/domain/replyCitations'
import type { ChatMessage, Conversation, Entry, EntryAi } from '@/domain/types'
import { shellEn, shellZh } from './chatShellStrings'
import { focusEn, focusZh } from './focusStrings'

type HitKind = 'question' | 'answer' | 'note'
type Passage = { kind: HitKind; text: string; folded: string }
type HistoryRow = {
  id: string
  title: string
  updatedAt: string
  count: number
  focusCount: number
  focusMissing: boolean
  passages: Passage[]
}

const presets = new Set([focusZh, focusEn].flatMap(dict =>
  Object.entries(dict).filter(([key]) => key.endsWith('Q')).map(([, value]) => String(value))))
const suggestedQuestions = [shellZh, shellEn].map(dict => dict['chat.shell.note'].split('{title}'))

function genericQuestion(text: string) {
  return !text || presets.has(text) ||
    /^(?:请|帮我|请帮我)?(?:总结|整理|概括|对比|分析|梳理|回顾)(?:一下|下)?(?:这(?:几|些|一|两|\d+)?[条篇份]?)?(?:笔记|记录|内容|重点|要点|待办)?[。！?？]*$/.test(text) ||
    /^(?:please )?(?:summari[sz]e|compare|outline|review)(?: (?:these|the|this|my))?(?: notes?)?[.!?]*$/i.test(text)
}

// rewriteCitations silently removes missing references. Check those first so
// removing the marker cannot make an answer about a deleted note searchable.
function collectLegacyIds(body: string, linked: Set<string>) {
  for (const id of body.match(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi) ?? []) linked.add(id)
  for (const [, id] of body.matchAll(/[<[]((?:note|entry)[_-][\w-]+)[>\]]/gi)) linked.add(id)
  for (const [, prefix, list] of body.matchAll(/[（(]\s*(同见|参见|见|see(?: also)?\b)[:：]?\s*([^()（）\n]+)[）)]/gi)) {
    if (/^see/i.test(prefix) && /^(?:[a-z ]+|[a-z]+ \d+)$/i.test(list)) continue
    for (const id of list.match(/[\w-]+/g) ?? []) {
      if (id.toLowerCase() !== 'and') linked.add(id)
    }
  }
}

// Search only the readable text. Keep Markdown link labels, never destinations,
// hidden reasoning, tool payloads, historical trace labels or source excerpts.
function readable(raw: string, known: ReadonlySet<string>, linked?: Set<string>) {
  const body = raw
    .replace(/<(think|thinking|reasoning|analysis|script|style|tool_call)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/!\[[^\]\n]*\]\([^\n)]*\)/g, ' ')
    .replace(/\[([^\]\n]+)\]\([^\n)]*\)/g, '$1')
    .replace(/(?:https?:\/\/|data:|www\.)[^\s<>]+/gi, ' ')
    .replace(/aji_ref\d+/gi, '')
  if (linked) collectLegacyIds(body, linked)
  return rewriteCitations(body, known, ids => {
    for (const id of ids) linked?.add(id)
    return ''
  })
    .replace(/<[^>\n]*>|^\s{0,3}(?:#{1,6}|>|[-+*])\s+|^`{3,}\w*/gm, ' ')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/\s+/g, ' ').trim()
}

function answerText(message: ChatMessage, focus: string[], known: ReadonlySet<string>,
  visible: Map<string, Entry>, titles: Set<string>) {
  const { sources, citedEntryIds, trace } = message
  const recalled = trace?.recalled
  if ((sources != null && !Array.isArray(sources)) || (citedEntryIds != null && !Array.isArray(citedEntryIds)) ||
      (recalled != null && !Array.isArray(recalled))) return ''
  const linked = new Set([...focus, ...citedEntryIds ?? [], ...sources?.map(s => s?.id) ?? []])
  let raw = message.content
  // A few old providers stored the JSON envelope as content. Reject incomplete
  // packets rather than exposing their fields or losing the associated IDs.
  if (/^\s*(?:```(?:json)?\s*)?\{/.test(raw)) {
    try {
      const packet = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''))
      if (typeof packet.answer !== 'string' || !Array.isArray(packet.citedEntryIds ?? [])) return ''
      for (const id of packet.citedEntryIds ?? []) linked.add(id)
      raw = packet.answer
    } catch { return '' }
  }
  if (/^\s*(?:data:|\[DONE\]|(?:LLM|AUTH|API)_\w+)|\b(?:citedEntryIds|followUps|reasoning_content)["']?\s*[:：]/i.test(raw)) return ''
  const text = readable(raw, known, linked)
  // A single withdrawn source hides this entire answer. Old replies may
  // have only a retrieval trace. Never use a stale label from that trace.
  const ids = new Set([...linked, ...recalled?.map(c => c?.id) ?? []])
  if (ids.size) {
    const notes = Array.from(ids).flatMap(id => visible.get(id) ?? [])
    const evidence = { ...message, citedEntryIds: [...ids], sources: undefined, trace: undefined }
    if (noteContextStart([evidence], notes)) return ''
  }
  const related = !sources && !citedEntryIds && !linked.size ? ids : linked
  for (const id of related) titles.add(id)
  return text
}

// This index lives only while the sheet is open. Rebuild on account, note,
// analysis or history changes, never on individual keystrokes.
export function historyIndex(chats: Conversation[], entries: Entry[], ai: Record<string, EntryAi>, owner: string) {
  const visible = new Map(entries.filter(e => (e.ownerId ?? 'local') === owner && !e.privateAt && !e.deletedAt)
    .map(e => [e.id, e]))
  const known = new Set(entries.map(e => e.id))
  const liveTitles = new Map<string, string>()
  function titleOf(id: string) {
    const note = visible.get(id)
    if (!note) return ''
    const cached = liveTitles.get(id)
    if (cached !== undefined) return cached
    const candidates = [note.title, focusAnalysis(note, ai)?.titleSuggestion]
    for (const title of candidates) {
      if (typeof title !== 'string' || title.trim() === id) continue
      const clean = readable(title, known)
      if (!clean || /^(?:未命名|无标题|untitled)$/i.test(clean)) continue
      liveTitles.set(id, clean)
      return clean
    }
    return ''
  }

  // The welcome prompt can contain a copied title or even the start of a
  // note body. Keep that quotation only if a public title still confirms it.
  let suggestions: Set<string> | undefined
  function questionText(raw: string) {
    const text = readable(raw, known)
    const template = suggestedQuestions.find(([start, end]) => text.startsWith(start) && text.endsWith(end))
    if (!template) return text
    const quoted = text.slice(template[0].length, -template[1].length)
    if (!suggestions) {
      suggestions = new Set()
      for (const id of visible.keys()) {
        const title = titleOf(id)
        if (!title) continue
        suggestions.add(title)
        // Match the 20-character preview produced by the welcome screen.
        const chars = Array.from(title)
        if (chars.length > 20) suggestions.add(chars.slice(0, 20).join('') + '…')
      }
    }
    return suggestions.has(quoted) ? text : ''
  }

  const rows: HistoryRow[] = []
  for (const chat of chats) {
    if ((chat.ownerId ?? 'local') !== owner || !Array.isArray(chat.messages) || !chat.messages.length) continue
    const focus = Array.isArray(chat.focusEntryIds) ? chat.focusEntryIds : []
    const titles = new Set(focus)
    const focusMissing = chat.focusEntryIds !== undefined && (!focus.length || focus.length > FOCUS_LIMIT ||
      focus.length !== titles.size || focus.some(id => !visible.has(id)))
    const passages: Passage[] = []
    function add(kind: HitKind, text: string) {
      if (text) passages.push({ kind, text, folded: foldWidth(text) })
    }
    let first = ''
    for (const m of chat.messages) {
      if (!m || typeof m.content !== 'string' || m.error || m.trace?.error || m.streaming || m.interrupted ||
          m.kind || m.action || m.actionReceiptFor) continue
      if (m.role === 'user') {
        const text = questionText(m.content)
        first ||= text
        add('question', text)
      } else if (m.role === 'assistant' && !focusMissing) {
        add('answer', answerText(m, focus, known, visible, titles))
      }
    }
    let focusTitle = ''
    for (const id of titles) {
      const title = titleOf(id)
      if (focus.includes(id)) focusTitle ||= title
      add('note', title)
    }
    rows.push({
      id: chat.id, updatedAt: chat.updatedAt, count: chat.messages.length, passages,
      title: focusTitle && genericQuestion(first) ? focusTitle : first,
      focusCount: focus.length, focusMissing,
    })
  }
  return rows
}

export type HistoryHit = { kind: HitKind; before: string; match: string; after: string }

export function searchHistory(index: HistoryRow[], query: string) {
  const needle = foldWidth(query.trim().replace(/\s+/g, ' '))
  const pattern = needle && new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  const results: { row: HistoryRow; hit?: HistoryHit }[] = []
  for (const row of index) {
    if (!pattern) {
      results.push({ row })
      continue
    }
    // One result per conversation. Prefer the most recent matching passage.
    for (let i = row.passages.length - 1; i >= 0; i--) {
      const { kind, text, folded } = row.passages[i]
      const found = pattern.exec(folded)
      if (!found) continue
      const start = found.index
      const end = start + found[0].length
      const before = text.slice(Math.max(0, start - 12), start).replace(/^[\uDC00-\uDFFF]/, '')
      const after = text.slice(end, end + 34).replace(/[\uD800-\uDBFF]$/, '')
      results.push({ row, hit: {
        kind, match: text.slice(start, end),
        before: (start > before.length ? '…' : '') + before,
        after: after + (end + after.length < text.length ? '…' : ''),
      } })
      break
    }
  }
  return results
}
