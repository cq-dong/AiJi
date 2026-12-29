import { unitsOf } from './quoteLayout'
import type { Entry } from '@/domain/types'

export const MAX_LENGTH = 160

// A quote is an excerpt, never a concatenation of unrelated parts. Only a
// user-supplied title can substitute for missing text/transcription.
export function excerpts(entry: Pick<Entry, 'parts' | 'title'>): string[] {
  const choices: string[] = []
  const segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'sentence' }) : null
  for (const part of entry.parts) {
    const raw = part.type === 'text' ? part.content : part.transcript
    if (!raw) continue
    for (const line of raw.split(/[\r\n]+/)) {
      if (!line.trim()) continue
      const sentences = segmenter
        ? Array.from(segmenter.segment(line), item => item.segment)
        : line.match(/[^。！？!?]+[。！？!?]*|[。！？!?]+/gu) ?? []
      for (const sentence of sentences) {
        const text = sentence.trim()
        if (!text) continue
        // Keep every character of long monologues available in the picker.
        if (text.length <= MAX_LENGTH) { choices.push(text); continue }
        const chars = unitsOf(text)
        for (let i = 0; i < chars.length; i += MAX_LENGTH) {
          const excerpt = text.slice(chars[i].index, chars[i + MAX_LENGTH]?.index).trim()
          if (excerpt) choices.push(excerpt)
        }
      }
    }
  }
  if (!choices.length && entry.title?.trim()) {
    return excerpts({ parts: [{ type: 'text', content: entry.title }] })
  }
  return choices
}

export function dateLine(iso: string) {
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('  /  ')
}
