import { currentAnswer } from '@/domain/chatTasks'
import { rewriteCitations } from '@/domain/replyCitations'
import { getCurrentOwner } from './currentOwner'
import type { ChatCite, ChatMessage, Entry } from '@/domain/types'

// Database keys are a local concern. Give long opaque keys a small, turn-local
// name, and resolve against this exact request, never a later retrieval order.
export function citationScope(cites: ChatCite[]) {
  const taken = new Set(cites.map(c => c.id))
  const ids = new Map<string, string>()
  let n = 0
  const wire = cites.map(c => {
    if (c.id.length <= 12 && !/^aji_ref\d+$/i.test(c.id)) return c
    let alias: string
    do { alias = 'aji_ref' + ++n } while (taken.has(alias))
    ids.set(alias, c.id)
    return { ...c, id: alias }
  })
  const valid = new Set(wire.map(c => c.id))
  function restore(text: string, partial = false) {
    if (!ids.size) return text
    // Delay the last token: aji_ref1 may still turn into aji_ref10.
    if (partial) text = text.replace(/\baji(?:_(?:r(?:e(?:f\d*)?)?)?)?$/i, '')
    // Match only citation positions. Never turn code, example keys, URL
    // segments or incomplete aliases into raw local identifiers.
    return rewriteCitations(text, valid, keys => {
      const verified = keys.map(key => ids.get(key) ?? key)
      return '（见 ' + verified.join('、') + '）'
    }, partial)
  }
  return {
    wire, restore,
    resolve: (id: string) => ids.get(id.toLowerCase()) ?? id,
  }
}

// Do not teach the next turn to copy an old wire token or an internal UUID.
// Retain the human title for reference resolution, without injecting excerpts.
export function historyText(m: ChatMessage, entries: Entry[]) {
  if (m.role !== 'assistant') return m.content
  const known = new Set([...(m.trace?.recalled?.map(c => c.id) ?? []),
    ...(m.citedEntryIds ?? []), ...(m.sources?.map(s => s.id) ?? [])])
  // A trace label may be an old body excerpt or a no-longer-visible title.
  return rewriteCitations(currentAnswer(m), known, refs => refs.flatMap(id => {
    const live = entries.find(e => e.id === id && !e.privateAt && !e.deletedAt &&
      (!e.ownerId || e.ownerId === getCurrentOwner()))
    return live?.title?.trim() && live.title !== id ? ['《' + live.title.trim() + '》'] : []
  }).join('、'))
}
