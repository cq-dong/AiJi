import { unitsOf } from './quoteLayout'
import type { Entry } from '@/domain/types'

// This is a convenient selection size for an unpunctuated transcript, never
// a limit on the card or the editable text.
export const MAX_LENGTH = 160
export interface Fragment { text: string; before: string }
type Source = Pick<Entry, 'parts' | 'title'>

export function fragments(entry: Source): Fragment[] {
  const pieces: Fragment[] = []
  const segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'sentence' }) : null
  const body = entry.parts.map(p => (p.type === 'text' ? p.content : p.transcript)?.trim())
    .filter(Boolean).join('\n\n') || entry.title?.trim() || ''
  let end = 0
  function add(raw: string, offset: number) {
    const text = raw.trim()
    if (!text) return
    const start = offset + raw.indexOf(text)
    pieces.push({ text, before: body.slice(end, start) })
    end = start + text.length
  }
  for (const [line, offset] of Array.from(body.matchAll(/[^\r\n]+/g), m => [m[0], m.index] as const)) {
    const sentences = segmenter ? segmenter.segment(line)
      : Array.from(line.matchAll(/[^。！？!?]+[。！？!?]*|[。！？!?]+/gu), m => ({ segment: m[0], index: m.index }))
    for (const { segment, index } of sentences) {
      if (segment.length <= MAX_LENGTH) { add(segment, offset + index); continue }
      const chars = unitsOf(segment)
      for (let i = 0; i < chars.length; i += MAX_LENGTH) {
        add(segment.slice(chars[i].index, chars[i + MAX_LENGTH]?.index), offset + index + chars[i].index)
      }
    }
  }
  return pieces
}

export function excerpts(entry: Source) {
  return fragments(entry).map(f => f.text)
}

// Index, not text, identifies a sentence. Duplicates and repeated refrains
// can be selected independently. A gap between excerpts starts a new line.
export function joinSelected(pieces: Fragment[], selected?: ReadonlySet<number>): string {
  let result = ''
  let last = -1
  pieces.forEach(({ text, before }, i) => {
    if (selected && !selected.has(i)) return
    if (result) result += i === last + 1 ? before : '\n'
    result += text
    last = i
  })
  return result
}

export function dateLine(iso: string) {
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('  /  ')
}
