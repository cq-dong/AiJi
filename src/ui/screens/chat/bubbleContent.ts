import { meetingHeading } from '@/domain/meeting'
import type { ChatMessage, ChatSource, Entry, EntryAi } from '@/domain/types'
import { detailPath, entryTexts, liveMediaExcerpt } from '@/domain/mediaEvidence'
import { getCurrentOwner } from '@/app/currentOwner'
import { sourcePreview, toCite } from './helpers'
import { currentAnswer } from '@/domain/chatTasks'
import { rewriteCitations } from '@/domain/replyCitations'

// Keep the wire markers out of Markdown, including the unfinished tail of a stream.
// Inline references and the structured response describe the same set of notes.
export function cleanReplyText(text: string, ids: ReadonlySet<string>, found?: (id: string) => void) {
  return rewriteCitations(text, ids, refs => {
    if (found) refs.forEach(found)
    return ''
  })
}

export function answerContent(msg: ChatMessage, entries: Entry[] = []) {
  const recalled = new Set(msg.trace?.recalled?.map(item => item.id))
  const ids = new Set([...(msg.sources?.map(s => s.id) ?? []), ...(msg.citedEntryIds ?? [])]
    .filter(id => !msg.trace?.recalled || recalled.has(id)))
  const legacy = !msg.sources && !msg.citedEntryIds && !msg.trace?.recalled && !msg.replyToMessageId
  const allowed = legacy ? new Set(entries.map(e => e.id)) : msg.trace?.recalled ? recalled : ids
  const citations = new Map<number, string[]>()
  const markdown = msg.error ? '' : rewriteCitations(currentAnswer(msg), allowed, (refs, offset) => {
    for (const id of refs) ids.add(id)
    // Only the exact source positions created here are internal links. No
    // model-supplied URL, label or HTML can grant access to another entry.
    citations.set(offset, refs)
    return '[]()'
  }, !!msg.streaming || !!msg.interrupted)
  return { markdown, ids, citations, matched: recalled.size }
}

export interface NoteSource extends ChatSource {
  title: string
  date: string
  stale?: boolean
}

export function noteDestination({ id, media, excerpt, stale }: NoteSource) {
  return { to: detailPath(id, media), state: !media && !stale && excerpt ? { highlight: excerpt } : undefined }
}

function excerptTitle(text: string, id: string) {
  const line = text.split(/\r?\n/).map(s => s.trim().replace(/^#{1,6}\s+/, ''))
    .find(s => s !== id && /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(s))
  if (!line) return ''
  const chars = Array.from(line)
  return chars.length > 32 ? chars.slice(0, 32).join('') + '…' : line
}

export function citationTitle(note: NoteSource) {
  return note.title || excerptTitle(note.excerpt, note.id)
}

export function noteSources(
  ids: ReadonlySet<string>,
  sources: ChatMessage['sources'],
  entries: Entry[],
  ai: Record<string, EntryAi>,
  keywords: string[] = [],
): NoteSource[] {
  if (!ids.size) return []
  const owner = getCurrentOwner()
  const found = new Map(entries
    .filter(e => ids.has(e.id) && !e.privateAt && !e.deletedAt && (!e.ownerId || e.ownerId === owner))
    .map(e => [e.id, e]))
  const notes: NoteSource[] = []
  for (const id of ids) {
    const entry = found.get(id)
    if (!entry) continue
    const analysis = ai[id]?.entryId === id && (!entry.aiId || ai[id].id === entry.aiId) ? ai[id] : undefined
    const title = [entry.title, analysis?.titleSuggestion, meetingHeading(entry.parts)].map(s => s?.trim())
      .find(s => s && s !== id && !/^(?:无标题|未命名|untitled)$/i.test(s)) ?? ''
    const note = { id, title, date: entry.createdAt }
    const source = sources?.find(s => s.id === id)
    const blocks = entryTexts(entry, analysis)
    if (source?.media) {
      const hit = liveMediaExcerpt(blocks, source)
      // A removed/edited photo must not turn into an unrelated body quotation.
      notes.push(hit ? { ...note, media: hit.media, excerpt: hit.text } : { ...note, excerpt: '' })
      continue
    }
    const original = blocks.filter(b => !b.media || b.media.kind === 'transcript').map(b => b.text).join('\n')
    const hint = source?.excerpt
    // Older replies stored only a body preview, even when the hit was visual.
    // Recover from the original search terms, never from generated answer text.
    if (blocks.some(b => b.media)) {
      const direct = hint?.trim() && !original.includes(hint)
        ? blocks.filter(b => b.media && b.text.includes(hint)) : []
      const recovered = keywords.length || !original ? toCite(entry, analysis, keywords).mediaExcerpt : undefined
      const hit = direct.length === 1 ? { media: direct[0].media, text: hint! } : recovered
      if (hit?.media) {
        notes.push({ ...note, media: hit.media, excerpt: sourcePreview(hit.text, keywords) })
        continue
      }
    }
    const stale = !!hint?.trim() && !original.includes(hint)
    const excerpt = hint?.trim() && !stale ? hint
      : keywords.length ? sourcePreview(original, keywords) : original.trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, '')
    notes.push({ ...note, title: title || excerptTitle(analysis?.summary ?? '', id), excerpt, ...(stale ? { stale } : {}) })
  }
  return notes
}

export function webUrl(raw: string): string | undefined {
  if (!/^https?:\/\/[^\s/\\]/i.test(raw) || /[\s\\]/.test(raw)) return
  try {
    const url = new URL(raw)
    if (!url.username && !url.password) return url.href
  } catch {
    return
  }
}

export function webLinks(sources: ChatMessage['webSources']) {
  const links = new Map<string, string>()
  for (const source of sources ?? []) {
    const url = webUrl(source.url)
    if (url && !links.has(url)) links.set(url, source.title.trim() || new URL(url).hostname)
  }
  return links
}

// Serialize the already sanitized, rendered body on demand. innerText depends
// on layout and loses table/list boundaries in WebViews with hidden ancestors.
export function answerText(body: HTMLElement): string {
  const copy = body.cloneNode(true) as HTMLElement
  copy.querySelectorAll('aside, svg, .reply-task-reminder').forEach(node => node.remove())
  copy.querySelectorAll('input').forEach(box => box.replaceWith(box.checked ? '☑' : '☐'))
  copy.querySelectorAll('br').forEach(node => node.replaceWith('\n'))
  copy.querySelectorAll('td, th').forEach(cell => cell.append('\t'))
  copy.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr,pre,blockquote').forEach(node => node.append('\n'))
  return (copy.textContent ?? '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
