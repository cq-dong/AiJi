import { useMemo, useState } from 'react'
import { t } from '@/app/i18n'
import type { Entry, EntryAi } from '@/domain/types'
import { modality, previewText } from '../search/helpers'

export function notesCount(count: number) {
  return count === 1 ? t('library.oneNote') : t('library.notesCount', { count })
}

function clip(text: string, length: number) {
  if (text.length <= length) return text
  const chars = Array.from(text.slice(0, length * 2))
  return chars.length <= length ? text : chars.slice(0, length).join('') + '…'
}

export function noteCopy(entry: Entry, ai?: EntryAi, query = '') {
  const title = entry.title?.trim() || ai?.titleSuggestion?.trim()
  const preview = previewText(entry, ai, query).trim()
  return {
    title: title && clip(title, 96),
    body: preview !== title ? clip(preview, 160) : '',
    label: clip(title || preview || modality(entry), 48),
  }
}

// Resolve against the whole collection, never just the current search page.
// Once a note becomes unavailable, restoring it must not reselect it.
export function useNoteSelection(entries: Entry[], limit = Infinity, initialIds?: readonly string[]) {
  const byId = useMemo(() => new Map(entries.map(e => [e.id, e])), [entries])
  const [ids, setIds] = useState(() => [...new Set(initialIds)].filter(id => byId.has(id)))
  const selected = ids.flatMap(id => byId.get(id) ?? [])
  if (selected.length !== ids.length) setIds(selected.map(e => e.id))
  const toggle = (id: string) => setIds(current => {
    if (current.includes(id)) return current.filter(value => value !== id)
    return current.length < limit && byId.has(id) ? [...current, id] : current
  })
  return { ids, selected, setIds, toggle, limit }
}
