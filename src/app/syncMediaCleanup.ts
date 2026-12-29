import Dexie from 'dexie'
import { db } from '@/data/db'
import { posterRefOf } from '@/domain/mediaRef'
import type { EntryPart } from '@/domain/types'
import type { StoragePort } from '@/ports'
import { getCurrentOwner, getOwnerRevision } from './currentOwner'

export const cleanupPrefix = (owner: string) => `mediaCleanup:${owner}:`
export const mediaUploadPrefix = (owner: string) => `mediaUpload:${owner}:`
export const mediaRetryPrefix = (owner: string) => `mediaDownload:${owner}:`
export const conflictKey = (owner: string, kind: string, id: string) => `syncConflict:${owner}:${kind}:${id}`

// A resumed recording may still be in the editor, including a suspended
// editor belonging to a different account. Avoid importing the UI store.
let captures: () => EntryPart[] = () => []
export function setCaptureMediaReader(read: () => EntryPart[]): void {
  captures = read
}

export function mediaRefs(parts: EntryPart[]): Set<string> {
  return new Set(parts.flatMap(p => p.type === 'text' ? [] : [p.ref]))
}

// This runs in the metadata transaction. A crash, partial pull, or failed
// OPFS unlink leaves a durable candidate, never an instruction to unlink.
export async function stageMediaCleanup(owner: string, refs: Iterable<string>, cloudDeleted = false): Promise<void> {
  for (const ref of refs) {
    const key = cleanupPrefix(owner) + ref
    if (cloudDeleted || !await db.syncState.get(key)) await db.syncState.put({ key, value: { ref, cloudDeleted } })
  }
}

type Source = { kind: 'entry' | 'draft'; id: string }
type Repair = (source: Source, parts: EntryPart[]) => Promise<void>

/** Run for network accounts only after all pull pages have committed. */
export async function collectUnusedMedia(
  owner: string, storage: Pick<StoragePort, 'deleteMedia'>, repair?: Repair, active = () => true,
): Promise<void> {
  const revision = getOwnerRevision()
  const valid = () => active() && owner === getCurrentOwner() && revision === getOwnerRevision()
  const prefix = cleanupPrefix(owner)
  if (!valid() || !await db.syncState.where('key').startsWith(prefix).count()) return
  await db.transaction('rw', [db.entries, db.ownedDrafts, db.drafts, db.syncOutbox, db.syncState, db.syncMedia], async () => {
    if (!valid() || (owner !== 'local' && await db.syncOutbox.where('ownerId').equals(owner).count())) return
    const jobs = await db.syncState.where('key').startsWith(prefix).toArray()
    const protectedFiles = new Set<string>()
    const own = new Map<string, { source: Source; part: EntryPart }>()
    // OPFS filenames are global, including legacy drafts awaiting recovery.
    // Scan once per batch, with the write lock held through the short unlinks.
    const protect = (parts: EntryPart[], source?: Source) => {
      if (!Array.isArray(parts)) return
      for (const part of parts) {
        if (!part || part.type === 'text' || !part.ref) continue
        protectedFiles.add(part.ref)
        protectedFiles.add(posterRefOf(part.ref))
        if (source) own.set(part.ref, { source, part })
      }
    }
    await db.entries.each(e => protect(e.parts, e.ownerId === owner ? { kind: 'entry', id: e.id } : undefined))
    await db.ownedDrafts.each(d => protect(d.parts, d.ownerId === owner ? { kind: 'draft', id: d.id } : undefined))
    await db.drafts.each(d => protect(d.parts))
    await db.syncState.where('key').startsWith('mediaUpload:').each(({ key, value }) => {
      const ref = (value as { ref?: string })?.ref
      if (ref && !key.startsWith(mediaUploadPrefix(owner))) protectedFiles.add(ref)
    })
    for (const { key, value } of jobs) {
      if (!valid()) return
      const { ref, cloudDeleted } = value as { ref: string; cloudDeleted: boolean }
      const track = await db.syncMedia.get(ref)
      const live = own.get(ref)
      if (live) {
        // A different device discarded the draft before this device's new
        // reference arrived. Restore from the surviving local source.
        if (cloudDeleted && repair) await repair(live.source, [live.part])
        await db.syncState.delete(key)
        continue
      }
      if (track?.ownerId === owner) await db.syncMedia.delete(ref)
      await db.syncState.bulkDelete([mediaUploadPrefix(owner) + ref, mediaRetryPrefix(owner) + ref])
      if (protectedFiles.has(ref) || (track && track.ownerId !== owner)) {
        await db.syncState.delete(key)
        continue
      }
      const poster = posterRefOf(ref)
      const activeRefs = mediaRefs(captures())
      if (!valid() || activeRefs.has(ref) || activeRefs.has(poster)) continue
      try {
        await Dexie.waitFor(storage.deleteMedia(ref))
        if (!valid()) return
        if (!protectedFiles.has(poster)) await Dexie.waitFor(storage.deleteMedia(poster))
        await db.syncState.delete(key)
      } catch {
        // Keep the candidate. NotFound is handled idempotently by storage.
      }
    }
  })
}
