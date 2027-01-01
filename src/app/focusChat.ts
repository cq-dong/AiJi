import type { ChatCite, Entry, EntryAi } from '@/domain/types'
import { entryTexts } from '@/domain/mediaEvidence'
import { getCurrentLang } from './currentLang'
import { getCurrentOwner } from './currentOwner'
import { toCite } from '@/ui/screens/chat/helpers'

export const FOCUS_LIMIT = 8

export function visibleNote(entry: Entry) {
  return !entry.privateAt && !entry.deletedAt && (!entry.ownerId || entry.ownerId === getCurrentOwner())
}

// A missing source invalidates the request. Never silently widen a selection,
// even after switching accounts, receiving a sync event, or reopening history.
export function focusedEntries(ids: string[], entries: Entry[]): Entry[] | null {
  const wanted = new Set(ids)
  if (!wanted.size || wanted.size > FOCUS_LIMIT || wanted.size !== ids.length) return null
  const notes = new Map(entries.filter(e => wanted.has(e.id) && visibleNote(e)).map(e => [e.id, e]))
  return notes.size === ids.length ? ids.map(id => notes.get(id)!) : null
}

export function focusAnalysis(entry: Entry, ai: Record<string, EntryAi>) {
  const row = ai[entry.id]
  if (row?.entryId === entry.id && (!entry.aiId || row.id === entry.aiId)) return row
}

// A recording title alone cannot stand in for the speaker's words.
export function missingFocusText(notes: Entry[], ai: Record<string, EntryAi>) {
  return notes.some(e => e.parts.some(p => p.type !== 'text') && !entryTexts(e, focusAnalysis(e, ai)).length)
}

// Bound the prompt on a device with long recordings. Include opening, the
// strongest matching passage and the end (often decisions / corrections).
function passages(text: string, budget: number, match: string): string {
  if (text.length <= budget) return text
  const third = Math.floor(budget / 3)
  const at = match ? text.indexOf(match) : -1
  const middle = Math.max(third, Math.min(text.length - 2 * third,
    at < 0 ? Math.floor((text.length - third) / 2) : at - Math.floor((third - match.length) / 2)))
  const slice = (a: number, b: number) => text.slice(a,b).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '')
  return [slice(0, third), slice(middle, middle + third), slice(text.length - third, text.length)].join('\n[…]\n')
}

// Keep whole speaker turns. For very long recordings sample across the
// discussion, preserving search hits and the final corrections in time order.
function meetingPassages(text: string, budget: number, terms: string[]) {
  if (text.length <= budget) return text
  const lines = text.split('\n')
  const keep = new Set<number>()
  let left = budget - 12
  const take = (i: number) => {
    if (keep.has(i) || lines[i] === undefined || left < lines[i].length + 8) return
    keep.add(i)
    left -= lines[i].length + 8
  }
  for (let i = 0; i < 3; i++) { take(i); take(lines.length - 1 - i) }
  const ranked = lines.map((line, i) => ({ i, score: terms.filter(t => line.includes(t)).length }))
    .filter(row => row.score).sort((a,b) => b.score - a.score)
  for (const row of ranked) {
    if (left < budget / 2) break
    take(row.i)
    take(row.i - 1)
    take(row.i + 1)
  }
  for (let step = 2; step < lines.length * 2 && left > 8; step *= 2) {
    for (let n = 1; n < step; n += 2) take(Math.floor(lines.length * n / step))
  }
  if (!keep.size) return passages(text, budget, '')
  let previous = -1
  const output = [...keep].sort((a,b) => a-b).map(i => {
    const prefix = previous + 1 === i ? '' : '[…]\n'
    previous = i
    return prefix + lines[i]
  })
  if (previous < lines.length - 1) output.push('[…]')
  return output.join('\n')
}

function keywords(question: string) {
  const terms = question.slice(0, 500).match(/[\p{Script=Han}]{2,}|[\p{L}\d-]{3,}/gu) ?? []
  const words = terms.flatMap(s => {
    if (s.length <= 3 || !/\p{Script=Han}/u.test(s)) return [s]
    return [s, ...Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2))]
  })
  return [...new Set(words)].filter(w => !/^(?:帮我|哪些|什么|这条|记录|整理|一下|如何|是否|我们|笔记)$/.test(w)).slice(0, 32)
}

export function focusEvidence(notes: Entry[], ai: Record<string, EntryAi>, question: string) {
  const terms = keywords(question)
  const budget = Math.min(12_000, Math.floor(24_000 / notes.length))
  const cites: ChatCite[] = []
  const anchors: ChatCite[] = []
  for (const entry of notes) {
    const analysis = focusAnalysis(entry, ai)
    const match = toCite(entry, analysis, terms, question)
    const blocks = entryTexts(entry, analysis)
    const hasMeeting = entry.parts.some(p => p.type === 'audio' && p.meeting?.turns?.length)
    let clip = 0
    const body = hasMeeting ? entry.parts.map(p => {
      if (p.type === 'text') return p.content
      if (p.type !== 'audio' || !p.meeting?.turns?.length) return p.transcript
      const label = getCurrentLang() === 'zh' ? '录音 ' : 'Recording '
      return label + (++clip) + '\n' + p.transcript
    }).filter(Boolean).join('\n\n') :
      blocks.filter(b => !b.media || b.media.kind === 'transcript').map(b => b.text).join('\n\n')
    // Captions and AI observations stay in their own labelled fields. Do not
    // send a location, unrelated tags, a file name or raw audio/photo data.
    const textExcerpt = hasMeeting
      ? meetingPassages(body, Math.floor(48_000 / notes.length), terms)
      : passages(body, budget, match.textExcerpt)
    const captions = blocks.filter(b => b.media?.kind === 'caption').map(b => b.text)
    cites.push({ ...match, textExcerpt, tags: [], categorySlug: '', place: undefined, captions,
      summary: undefined, captionOrdinal: undefined })
    anchors.push(match)
  }
  return { terms, cites, anchors }
}
