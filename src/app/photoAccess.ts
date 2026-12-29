import { getCurrentOwner, getOwnerRevision } from './currentOwner'
import { db } from '@/data/db'
import { useSyncStore } from './syncStore'
import { invalidateMediaUrl } from './mediaCache'
import { mediaRevision } from './mediaChanges'
import { di } from './di'

export async function hasCloudPhoto(ref: string) {
  const owner = getCurrentOwner()
  if (owner === 'local') return false
  const [tracked, download] = await Promise.all([
    db.syncMedia.get(ref), db.syncState.get('mediaDownload:' + owner + ':' + ref),
  ])
  return tracked?.ownerId === owner || !!download
}

// A user-initiated retry may request a known remote original, only while this
// account has sync enabled. Recheck the revision after each asynchronous hop.
export async function retryPhoto(ref: string) {
  const revision = getOwnerRevision()
  const key = mediaRevision(ref)
  const current = () => revision === getOwnerRevision() && key === mediaRevision(ref)
  try {
    if (!useSyncStore.getState().running || !await hasCloudPhoto(ref) || !current()) return
    const { downloadMedia } = await import('@/adapters/syncHttp')
    if (!current() || !useSyncStore.getState().running) return
    const blob = await downloadMedia(ref)
    if (!blob?.size || !current() || !useSyncStore.getState().running) return
    await di.storage.saveMedia(ref, blob)
  } finally {
    if (current()) invalidateMediaUrl(ref)
  }
}
