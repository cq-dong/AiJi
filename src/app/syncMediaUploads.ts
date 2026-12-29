import { db } from '@/data/db'
import { dexieStorage } from '@/adapters/dexieStorage'
import { uploadMedia } from '@/adapters/syncHttp'
import { SessionExpiredError, StorageFullError } from '@/ports'
import type { EntryPart } from '@/domain/types'
import { conflictKey, mediaUploadPrefix } from './syncMediaCleanup'
export { mediaUploadPrefix }

export interface MediaUploadScope {
  owner: string
  signal?: AbortSignal
  isActive: () => boolean
}

interface MediaSource {
  kind: 'entry' | 'draft'
  id: string
}

interface MediaUploadJob {
  ref: string
  sources: MediaSource[]
  queuedAt: string
  lastAttemptAt?: string
  storageFull?: boolean
}

function jobKey(owner: string, ref: string): string {
  return mediaUploadPrefix(owner) + ref
}

/** Jobs contain references only. Blob data stays in OPFS and survives reloads. */
export async function queueMediaUploads(scope: MediaUploadScope, source: MediaSource, parts: EntryPart[]): Promise<void> {
  await db.transaction('rw', db.syncState, db.syncMedia, async () => {
    for (const part of parts) {
      if (!scope.isActive()) return
      if (part.type === 'text') continue
      const tracked = await db.syncMedia.get(part.ref)
      if (tracked?.ownerId === scope.owner) continue
      const key = jobKey(scope.owner, part.ref)
      const existing = (await db.syncState.get(key))?.value as MediaUploadJob | undefined
      const sources = existing?.sources ?? []
      if (!sources.some((s) => s.kind === source.kind && s.id === source.id)) sources.push(source)
      await db.syncState.put({ key, value: {
        ...existing, ref: part.ref, sources,
        queuedAt: existing?.queuedAt ?? new Date().toISOString(),
      } satisfies MediaUploadJob })
    }
  })
}

async function hasLiveSource(owner: string, job: MediaUploadJob): Promise<boolean> {
  const tombstone = await db.syncOutbox.where('[ownerId+kind+id]').equals([owner, 'media', job.ref]).first()
  if (tombstone?.tombstone) return false
  for (const source of job.sources) {
    const item = source.kind === 'entry' ? await db.entries.get(source.id) : await db.ownedDrafts.get([owner, source.id])
    if (!item || item.ownerId !== owner) continue
    if (item.parts.some((part) => part.type !== 'text' && part.ref === job.ref)) return true
  }
  return false
}

export async function hasPendingRecording(owner: string, source: MediaSource, refs: string[]): Promise<boolean> {
  if (!refs.length) return false
  const jobs = await db.syncState.bulkGet(refs.map(ref => jobKey(owner, ref)))
  return jobs.some(row => (row?.value as MediaUploadJob | undefined)?.sources.some(
    item => item.kind === source.kind && item.id === source.id,
  ))
}

/** attempted prevents repeated failures within one metadata flush. */
export async function retryMediaUploads(scope: MediaUploadScope, attempted: Set<string>, limit = 20): Promise<void> {
  const rows = await db.syncState.where('key').startsWith(mediaUploadPrefix(scope.owner)).toArray()
  const pending = rows.filter(({ key }) => !attempted.has(key))
    .sort((a, b) => {
      const left = a.value as MediaUploadJob
      const right = b.value as MediaUploadJob
      return (left.lastAttemptAt ?? '').localeCompare(right.lastAttemptAt ?? '')
        || left.queuedAt.localeCompare(right.queuedAt)
    })
    .slice(0, limit)
  for (const { key } of pending) {
    if (!scope.isActive()) return
    attempted.add(key)
    const job = await db.transaction('rw', [db.syncState, db.entries, db.ownedDrafts, db.syncOutbox], async () => {
      const latest = (await db.syncState.get(key))?.value as MediaUploadJob | undefined
      if (!latest || !scope.isActive()) return
      // A duplicate push after a lost acknowledgement looks like a conflict
      // until pull reads the winning metadata. Pause the job, don't drop it.
      for (const source of latest.sources) {
        if (await db.syncState.get(conflictKey(scope.owner, source.kind, source.id))) return
      }
      if (!await hasLiveSource(scope.owner, latest)) {
        await db.syncState.delete(key)
        return
      }
      await db.syncState.put({ key, value: { ...latest, lastAttemptAt: new Date().toISOString() } })
      return latest
    })
    if (!job) continue
    const blob = await dexieStorage.getMedia(job.ref)
    if (!scope.isActive()) return
    if (!blob) continue // Kept pending: a restored file can be uploaded on a later round.
    try {
      await uploadMedia(job.ref, blob, scope.signal)
      if (!scope.isActive()) return
      await db.transaction('rw', [db.syncState, db.syncMedia, db.entries, db.ownedDrafts, db.syncOutbox], async () => {
        const latest = (await db.syncState.get(key))?.value as MediaUploadJob | undefined
        if (!scope.isActive() || !latest || latest.queuedAt !== job.queuedAt) return
        if (await hasLiveSource(scope.owner, latest)) {
          await db.syncMedia.put({ ref: job.ref, ownerId: scope.owner, uploadedAt: new Date().toISOString() })
        }
        await db.syncState.delete(key)
      })
    } catch (error) {
      if (!scope.isActive()) return
      if (error instanceof SessionExpiredError || (error instanceof Error && error.name === 'AbortError')) throw error
      await db.transaction('rw', db.syncState, async () => {
        const latest = await db.syncState.get(key)
        if (latest && scope.isActive() && (latest.value as MediaUploadJob).queuedAt === job.queuedAt) {
          await db.syncState.put({ key, value: {
            ...(latest.value as MediaUploadJob), storageFull: error instanceof StorageFullError,
          } satisfies MediaUploadJob })
        }
      })
    }
  }
}

export async function mediaUploadStatus(owner: string): Promise<{ count: number; storageFull: boolean }> {
  const jobs = await db.syncState.where('key').startsWith(mediaUploadPrefix(owner)).toArray()
  return { count: jobs.length, storageFull: jobs.some(({ value }) => (value as MediaUploadJob).storageFull) }
}
