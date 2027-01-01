import type { Entry } from '@/domain/types'
import { projectChanges, type ProjectChange } from '@/domain/library'
import { getOwnerRevision } from './currentOwner'
import { restoreLegacyEdits } from './contentRevision'
import { di } from './di'
import { visibleNote } from './focusChat'

type Change = ProjectChange | { type: 'star'; id: string; on: boolean }

export async function changeLibrary(change: Change, apply: (updates: Map<string, Entry>) => void) {
  const revision = getOwnerRevision()
  const updated = await di.storage.noteTransaction(async () => {
    const updates = new Map<string, Entry>()
    const save = async (e: Entry, patch: Pick<Entry, 'projects' | 'favoriteAt'>) => {
      const updatedAt = new Date(Math.max(Date.now(), Date.parse(e.updatedAt) + 1)).toISOString()
      const next = { ...e, ...patch, updatedAt }
      // Older hand-edited AI rows relied on their date relative to Entry.updatedAt.
      // Make this explicit before advancing that clock for library sync.
      const prior = await di.storage.getEntryAi(e.id)
      if (prior) {
        const restored = restoreLegacyEdits(prior, e)
        if (restored !== prior) await di.storage.saveEntryAi(restored)
      }
      await di.storage.saveEntry(next, { libraryOnly: true })
      updates.set(e.id, next)
    }
    if (change.type === 'star') {
      const entry = await di.storage.getEntry(change.id)
      if (!entry || !visibleNote(entry)) throw new Error('Note unavailable')
      if (Boolean(entry.favoriteAt) !== change.on) {
        await save(entry, { favoriteAt: change.on ? new Date().toISOString() : undefined })
      }
    } else {
      const entries = (await di.storage.listEntries()).filter(visibleNote)
      const edits = projectChanges(entries, change)
      for (const entry of entries) {
        const projects = edits.get(entry.id)
        if (projects) await save(entry, { projects: projects.length ? projects : undefined })
      }
    }
    return updates
  })
  if (revision === getOwnerRevision() && updated.size) apply(updated)
}

// A curation action bumps updatedAt for sync, but does not invalidate an
// in-flight analysis. All content, privacy and processing fields must match.
export function sameAnalyzedEntry(a: Entry, b: Entry) {
  const omit = ({ favoriteAt: _f, projects: _p, updatedAt: _t, ...rest }: Entry) => rest
  return JSON.stringify(omit(a)) === JSON.stringify(omit(b))
}
