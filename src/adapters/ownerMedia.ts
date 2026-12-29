import Dexie from 'dexie'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { notifyMediaChanged } from '@/app/mediaChanges'
import { mediaRefs } from '@/app/syncMediaCleanup'
import { db } from '@/data/db'
import { posterRefOf } from '@/domain/mediaRef'
import type { EntryPart } from '@/domain/types'

// null is reserved for legacy drafts awaiting explicit recovery. No account
// (including "local") can read that partition through the media port.
const prefix = (owner: string | null) => `opfs:${JSON.stringify(owner)}:`
const keyOf = (owner: string | null, ref: string) => prefix(owner) + ref
const indexed = 'opfs:indexed:v1'
const recoveredPrefix = 'partitionV11:recoveredDraft:'
export const legacyDraftKey = (id: string | number) => recoveredPrefix + JSON.stringify(id)
const physicalPrefix = 'aiji-blob-'
const pair = (ref: string) => [ref, posterRefOf(ref)]
type WithParts = { parts: EntryPart[]; ownerId?: string }

// Snapshot old ownership once, before an edit, removal or adoption can erase
// conflicting evidence. Never fall back to an arbitrary raw ref on a miss.
export async function indexLegacyMedia(): Promise<void> {
  if (await db.syncState.get(indexed)) return
  await db.transaction('rw', [db.entries, db.ownedDrafts, db.drafts, db.syncMedia, db.syncState], async () => {
    if (await db.syncState.get(indexed)) return
    const claims = new Map<string, string | null | undefined>()
    function claim(ref: string, owner: string | null | undefined, evidenceOnly = false) {
      if (!ref || typeof ref !== 'string' || ref.startsWith(physicalPrefix)) return
      for (const name of pair(ref)) {
        if (!claims.has(name)) {
          if (!evidenceOnly) claims.set(name, owner)
        } else if (claims.get(name) !== owner) claims.set(name, undefined)
      }
    }
    function record(row: WithParts, fallback?: string | null) {
      if (!Array.isArray(row.parts)) return
      const owner = typeof row.ownerId === 'string' && row.ownerId.trim() ? row.ownerId : fallback
      for (const part of row.parts) if (part && part.type !== 'text') claim(part.ref, owner)
    }
    await db.entries.each(row => record(row))
    // A recovery marker alone is insufficient if the recovered draft was deleted.
    const recovered = new Map((await db.syncState.where('key').startsWith(recoveredPrefix).toArray())
      .map(row => [row.key, row.value]))
    const recoveredIds = new Set(recovered.values())
    const restored = new Map<unknown, WithParts | undefined>()
    await db.ownedDrafts.each(row => {
      record(row)
      if (recoveredIds.has(row.id)) restored.set(row.id, restored.has(row.id) ? undefined : row)
    })
    await db.drafts.each(row => {
      const key = legacyDraftKey(row.id)
      if (row.ownerId || !recovered.has(key)) return record(row, null)
      const copy = restored.get(recovered.get(key))
      const kept = new Set(copy?.parts?.map(part => part.type !== 'text' && part.ref))
      if (Array.isArray(row.parts)) for (const part of row.parts) {
        if (part && part.type !== 'text') claim(part.ref, kept.has(part.ref) ? copy?.ownerId : undefined)
      }
    })
    // Sync markers may contradict ownership, but cannot establish it alone.
    await db.syncMedia.each(row => claim(row.ref, row.ownerId, true))
    for (const start of ['mediaUpload:', 'mediaCleanup:']) {
      await db.syncState.where('key').startsWith(start).each(({ key, value }) => {
        const ref = (value as { ref?: string })?.ref
        if (ref && key.endsWith(':' + ref)) claim(ref, key.slice(start.length, -ref.length - 1), true)
      })
    }
    const rows = []
    for (const [ref, owner] of claims) {
      if (owner !== undefined) rows.push({ key: keyOf(owner, ref), value: ref })
    }
    await db.syncState.bulkPut([...rows, { key: indexed, value: true }])
  })
}

// A pull can remove the only evidence of a collision before the first media
// read. Snapshot existing installations before sync can mutate their rows.
db.on('ready', async () => {
  if (await db.syncState.get(indexed)) return
  if (await db.entries.count() || await db.ownedDrafts.count() || await db.drafts.count()) await indexLegacyMedia()
}, true)

async function fileName(key: string) {
  const value = (await db.syncState.get(key))?.value
  return typeof value === 'string' ? value : undefined
}

async function directory() {
  const root = await navigator.storage?.getDirectory?.()
  if (!root) throw new Error('Local media storage is unavailable')
  return root
}

async function unlink(name: string) {
  try {
    const root = await directory()
    await root.removeEntry(name)
  } catch (error) {
    if ((error as { name?: string })?.name !== 'NotFoundError') throw error
  }
}

export async function getMedia(ref: string): Promise<Blob | undefined> {
  const key = keyOf(getCurrentOwner(), ref)
  const revision = getOwnerRevision()
  try {
    const [ready, mapping] = await db.syncState.bulkGet([indexed, key])
    if (!ready) await indexLegacyMedia()
    let name = ready ? mapping?.value : await fileName(key)
    // Legacy fallback: pre-partition media files were saved under their raw `ref`
    // name in OPFS root. If the mapping table was not populated or lost during an
    // upgrade/adoption, allow reading the raw file only when it exists and the
    // current owner actually owns a non-deleted entry referencing this `ref`.
    if ((typeof name !== 'string' || !name) && !ref.includes('/') && !ref.startsWith(physicalPrefix)) {
      const owner = getCurrentOwner()
      const ownsRef = await db.entries.where('ownerId').equals(owner)
        .filter((e) => !e.deletedAt && e.parts.some((p) => p.type !== 'text' && p.ref === ref)).count()
      if (ownsRef > 0) name = ref
    }
    if (typeof name !== 'string' || !name) return
    const root = await directory()
    const handle = await root.getFileHandle(name)
    const file = await handle.getFile()
    if (!file.size || await fileName(key) !== name || revision !== getOwnerRevision()) return
    return file
  } catch {
    return undefined
  }
}

export async function saveMedia(ref: string, blob: Blob): Promise<void> {
  const owner = getCurrentOwner()
  const revision = getOwnerRevision()
  const key = keyOf(owner, ref)
  await indexLegacyMedia()
  const root = await directory()
  // Publish only after close. Large writes never hold an IndexedDB transaction.
  const name = physicalPrefix + crypto.randomUUID() + (ref.match(/\.[a-z0-9]{1,10}$/i)?.[0] ?? '')
  const handle = await root.getFileHandle(name, { create: true })
  let previous: string | undefined
  try {
    const stream = await handle.createWritable()
    try {
      await stream.write(blob)
      await stream.close()
    } catch (error) {
      await stream.abort().catch(() => {})
      throw error
    }
    await db.transaction('rw', db.syncState, async () => {
      previous = await fileName(key)
      if (revision !== getOwnerRevision()) throw new DOMException('Account changed', 'AbortError')
      await db.syncState.put({ key, value: name })
    })
  } catch (error) {
    await unlink(name).catch(() => {})
    throw error
  }
  notifyMediaChanged(owner, ref)
  if (previous) await unlink(previous).catch(() => {})
}

export async function deleteMedia(ref: string): Promise<void> {
  const owner = getCurrentOwner()
  const key = keyOf(owner, ref)
  const outer = Dexie.currentTransaction
  const remove = async () => {
    const name = await fileName(key)
    if (!name) return
    // collectUnusedMedia already holds the reference-check lock and waits for
    // OPFS. Keep the mapping on I/O failure so the same candidate can retry.
    if (outer) await unlink(name)
    else await Dexie.waitFor(unlink(name))
    await (outer?.table('syncState') ?? db.syncState).delete(key)
    notifyMediaChanged(owner, ref)
  }
  if (outer) return remove()
  await indexLegacyMedia()
  await db.transaction('rw', db.syncState, remove)
}

// Called inside the same transaction as the owning rows and their outbox.
// Move only referenced files, never an unrelated in-progress capture.
export async function transferMedia(from: string | null, to: string, rows: WithParts[]) {
  const refs = mediaRefs(rows.flatMap(row => row.parts))
  const renamed = new Map<string, string>()
  const occupied = new Set<string>()
  if (refs.size) {
    const reserve = (row: WithParts) => {
      for (const ref of mediaRefs(row.parts)) for (const name of pair(ref)) occupied.add(name)
    }
    await db.entries.where('ownerId').equals(to).each(reserve)
    await db.ownedDrafts.where('ownerId').equals(to).each(reserve)
  }
  for (const ref of refs) {
    const names = pair(ref)
    const existing = await db.syncState.bulkGet(names.map(name => keyOf(to, name)))
    const collision = names.some(name => occupied.has(name)) || existing.some(Boolean) ||
      (await db.syncMedia.get(ref))?.ownerId === to
    const target = collision ? crypto.randomUUID() : ref
    if (collision) renamed.set(ref, target)
    for (const [i, name] of names.entries()) {
      const key = keyOf(from, name)
      const value = await fileName(key)
      if (!value) continue
      const moved = pair(target)[i]
      await db.syncState.add({ key: keyOf(to, moved), value })
      await db.syncState.delete(key)
      Dexie.currentTransaction!.on('complete', () => {
        if (from !== null) notifyMediaChanged(from, name)
        notifyMediaChanged(to, moved)
      })
    }
  }
  return (parts: EntryPart[]) => parts.map(part => part.type !== 'text' && renamed.has(part.ref)
    ? { ...part, ref: renamed.get(part.ref)! } : part)
}

export async function detachAccountMedia(owner: string) {
  const rows = await db.syncState.where('key').startsWith(prefix(owner)).toArray()
  await db.syncState.bulkDelete(rows.map(row => row.key))
  return async () => {
    for (const { key, value } of rows) {
      notifyMediaChanged(owner, key.slice(prefix(owner).length))
      if (typeof value === 'string') await unlink(value).catch(() => {})
    }
  }
}
