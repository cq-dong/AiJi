import type { ChatMessage, Conversation, Entry, EntryAi, EntryPart } from '@/domain/types'
import { isPhotoPart } from '@/domain/mediaRef'

export function revisionOf(parts: EntryPart[]) {
  return JSON.stringify(parts.map(p => p.type === 'text' ? p.content
    : [p.type, p.ref, p.transcript || '', p.type === 'video' ? p.caption || '' : '']))
}

function visualIds(parts: EntryPart[]) {
  return parts.flatMap(p => p.type === 'video' ? [[p.ref, isPhotoPart(p), p.caption || '', p.transcript || '']] : [])
}

export function differentMedia(before: Entry, after: Entry) {
  return JSON.stringify(visualIds(before.parts)) !== JSON.stringify(visualIds(after.parts))
}

// Older manual edits overwrote the same AI row after the note had been
// processed. Old classify jobs wrote the note after creating their AI row.
export function restoreLegacyEdits(ai: EntryAi, entry: Entry) {
  if (ai.manualFields || ai.version <= 1 || Date.parse(ai.createdAt) <= Date.parse(entry.updatedAt)) return ai
  const legacy: EntryAi = { ...ai, manualFields: ['titleSuggestion','summary','tags','category'] }
  return legacy
}

export function trackManualFields(ai: EntryAi, patch: Partial<EntryAi>): EntryAi['manualFields'] {
  const fields = new Set(ai.manualFields)
  for (const key of ['summary', 'titleSuggestion', 'tags', 'category'] as const) {
    if (key in patch && JSON.stringify(patch[key]) !== JSON.stringify(ai[key])) fields.add(key)
  }
  return [...fields]
}

// Invalidate machine-derived fields immediately, including when offline. Keep
// explicit user edits and curation. Image descriptions describe an entire group.
export function nextAnalysis(ai: EntryAi, mediaChanged: boolean, now: string): EntryAi {
  const edited = (field: NonNullable<EntryAi['manualFields']>[number]) =>
    ai.modelUsed === 'manual' || ai.manualFields?.includes(field)
  return {
    id: crypto.randomUUID(), entryId: ai.entryId, version: ai.version + 1,
    category: ai.category, createdAt: now, modelUsed: ai.modelUsed, manualFields: ai.manualFields,
    titleSuggestion: edited('titleSuggestion') ? ai.titleSuggestion : undefined,
    summary: edited('summary') ? ai.summary : undefined,
    tags: !mediaChanged || edited('tags') ? ai.tags : [],
    facets: {}, mediaDescription: mediaChanged ? undefined : ai.mediaDescription,
  }
}

// Also used after a reclassification so it cannot silently undo manual edits.
export function keepCurated(ai: EntryAi, prior?: EntryAi): EntryAi {
  if (!prior?.manualFields?.length) return { ...ai, manualFields: [] }
  const copy = { ...ai, manualFields: prior.manualFields }
  for (const key of prior.manualFields) {
    if (key === 'tags') copy.tags = prior.tags
    else if (key === 'category') copy.category = prior.category
    else if (key === 'titleSuggestion' || key === 'summary') copy[key] = prior[key]
  }
  return copy
}

// History is a user-visible record. Keep it on disk, but do not forward an
// answer containing withdrawn evidence or its derived dialogue summary.
export function noteContextStart(messages: ChatMessage[], entries: Entry[]) {
  const visible = new Map(entries.filter(e => !e.deletedAt && !e.privateAt).map(e => [e.id, e]))
  let skip = 0
  let cutoff = 0
  for (const [index, m] of messages.entries()) {
    if (m.role !== 'assistant') continue
    const time = Date.parse(m.createdAt)
    for (const id of [...m.citedEntryIds ?? [], ...m.sources?.map(s => s.id) ?? [], ...m.trace?.recalled?.map(c => c.id) ?? []]) {
      const entry = visible.get(id)
      if (!entry) {
        // A deleted/private note can no longer supply titles or excerpts to
        // history. Use message order even when two replies share a timestamp.
        skip = index + 1
        continue
      }
      const changed = entry.mediaChangedAt && Date.parse(entry.mediaChangedAt)
      if (changed && time <= changed) cutoff = Math.max(cutoff, changed)
    }
  }
  if (cutoff) {
    for (let i = skip; i < messages.length; i++) {
      if (Date.parse(messages[i].createdAt) <= cutoff) skip = i + 1
    }
  }
  return skip
}

export function contextForNotes(history: Conversation, entries: Entry[]) {
  const start = noteContextStart(history.messages, entries)
  if (!start) return history
  // A later summary built entirely after the withdrawal remains usable.
  const keep = (history.summaryStart ?? 0) >= start
  return { ...history, messages: history.messages.slice(start),
    rollingSummary: keep ? history.rollingSummary : undefined,
    summarizedCount: keep ? history.summarizedCount : 0 }
}
