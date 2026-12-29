import type { ChatMessage, ChatSource, Entry, EntryAi } from '@/domain/types'
import { entryTexts, liveMediaExcerpt } from '@/domain/mediaEvidence'
import { getCurrentOwner } from '@/app/currentOwner'
import { sourcePreview, toCite } from './helpers'

// Keep the wire markers out of Markdown, including the unfinished tail of a stream.
// Inline references and the structured response describe the same set of notes.
export function cleanReplyText(text: string, ids: ReadonlySet<string>, found?: (id: string) => void) {
  return text
    .replace(/<(think|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/[ \t　]?[（(]\s*(?:同见\s*|参见\s*|见\s*|see(?: also)?\s+)([\w\-,，、<>\x60*[\]\s]+)([）)]|$)/gi,
      (marker, list: string, end: string) => {
        const refs = list.replace(/[<>\x60*[\]]/g, '').split(/[、,，]/).map(id => id.trim())
        if (refs.some(id => /\s/.test(id))) return marker
        if (end && found) refs.filter(Boolean).forEach(found)
        return ''
      })
    .replace(/\[([\w-]+)\](?!\()|\x60([\w-]+)\x60/g, (marker, bracket, code) => ids.has(bracket || code) ? '' : marker)
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, id => {
      if (!ids.has(id)) return id
      found?.(id)
      return ''
    })
    .trimEnd()
}

export function answerContent(msg: ChatMessage) {
  const ids = new Set(msg.sources?.map(source => source.id))
  for (const id of msg.citedEntryIds ?? []) ids.add(id)
  const recalled = new Set(msg.trace?.recalled?.map(item => item.id))
  const legacy = !msg.sources && !msg.citedEntryIds && !msg.trace?.recalled
  const markdown = msg.error ? '' : cleanReplyText(msg.content, ids, id => {
    if (legacy || recalled.has(id)) ids.add(id)
  })
  return { markdown, ids, matched: recalled.size }
}

export interface NoteSource extends ChatSource {
  title: string
  date: string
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
    .filter(e => ids.has(e.id) && !e.deletedAt && (!e.ownerId || e.ownerId === owner))
    .map(e => [e.id, e]))
  const notes: NoteSource[] = []
  for (const id of ids) {
    const entry = found.get(id)
    if (!entry) continue
    const title = entry.title?.trim() || ai[id]?.titleSuggestion?.trim() || ''
    const note = { id, title, date: entry.createdAt }
    const source = sources?.find(s => s.id === id)
    const blocks = entryTexts(entry, ai[id])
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
      const recovered = keywords.length || !original ? toCite(entry, ai[id], keywords).mediaExcerpt : undefined
      const hit = direct.length === 1 ? { media: direct[0].media, text: hint! } : recovered
      if (hit?.media) {
        notes.push({ ...note, media: hit.media, excerpt: sourcePreview(hit.text, keywords) })
        continue
      }
    }
    const excerpt = hint?.trim() && original.includes(hint) ? hint
      : original.trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, '')
    notes.push({ ...note, title: title || ai[id]?.summary?.trim() || '', excerpt })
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
  copy.querySelectorAll('aside, svg').forEach(node => node.remove())
  copy.querySelectorAll('input').forEach(box => box.replaceWith(box.checked ? '☑' : '☐'))
  copy.querySelectorAll('br').forEach(node => node.replaceWith('\n'))
  copy.querySelectorAll('td, th').forEach(cell => cell.append('\t'))
  copy.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr,pre,blockquote').forEach(node => node.append('\n'))
  return (copy.textContent ?? '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
