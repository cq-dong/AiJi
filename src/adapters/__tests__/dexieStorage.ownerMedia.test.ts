import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db } from '@/data/db'
import { setCurrentOwner } from '@/app/currentOwner'
import { collectUnusedMedia, stageMediaCleanup } from '@/app/syncMediaCleanup'
import type { Entry } from '@/domain/types'
import { dexieStorage as storage } from '../dexieStorage'

const ref = 'same.jpg'
const poster = ref + '.poster'
const time = '2026-01-01T00:00:00Z'
const part = { type: 'video' as const, ref, durationSec: 0, mime: 'image/jpeg' }
const entry = (ownerId: string, id = ownerId): Entry =>
  ({ id, ownerId, status: 'ready', parts: [part], createdAt: time, updatedAt: time })
const a = new Blob(['A'])
const b = new Blob(['B'])
const files = new Map<string, Blob>()
const read = vi.fn(async (name: string) => files.get(name))
const close = vi.fn(async () => {})
const remove = vi.fn(async (name: string) => {
  if (!files.delete(name)) throw new DOMException('Missing', 'NotFoundError')
})

beforeEach(async () => {
  db.close()
  await Dexie.delete('aiji')
  await db.open()
  files.clear()
  setCurrentOwner('A')
  Object.defineProperty(navigator, 'storage', { configurable: true, value: {
    getDirectory: async () => ({
      getFileHandle: async (name: string, options?: { create?: boolean }) => {
        if (!options?.create && !files.has(name)) throw new DOMException('Missing', 'NotFoundError')
        return {
          getFile: () => read(name),
          createWritable: async () => ({
            write: async (blob: Blob) => files.set(name, blob), close, abort: async () => {},
          }),
        }
      },
      removeEntry: remove,
    }),
  } })
})
afterEach(() => {
  setCurrentOwner('local')
  vi.restoreAllMocks()
  vi.clearAllMocks()
  delete (navigator as { storage?: unknown }).storage
})

it('isolates both files across switches, reopening, physical-name probes and cleanup', async () => {
  await storage.saveMedia(ref, a)
  await storage.saveMedia(poster, b)
  const names = [...files.keys()]
  setCurrentOwner('B')
  expect(await storage.getMedia(ref)).toBeUndefined()
  expect(await storage.getMedia(poster)).toBeUndefined()
  expect(await storage.getMedia(names[0])).toBeUndefined()
  await storage.deleteMedia(ref)
  expect(remove).not.toHaveBeenCalled()
  await storage.saveMedia(ref, b)
  await storage.saveMedia(poster, a)
  db.close()
  await db.open()
  expect(await storage.getMedia(ref)).toBe(b)
  await stageMediaCleanup('B', [ref])
  await collectUnusedMedia('B', storage)
  expect(await storage.getMedia(ref)).toBeUndefined()
  expect([...files.keys()]).toEqual(names)
  setCurrentOwner('A')
  expect(await storage.getMedia(ref)).toBe(a)
  expect(await storage.getMedia(poster)).toBe(b)
})

it('keeps a unique legacy file and poster with their recorded owner even when another account reads first', async () => {
  files.set(ref, a).set(poster, b)
  await db.entries.put(entry('A'))
  setCurrentOwner('B')
  expect(await storage.getMedia(ref)).toBeUndefined()
  await storage.deleteMedia(poster)
  await storage.saveMedia(ref, b)
  setCurrentOwner('A')
  expect(await storage.getMedia(ref)).toBe(a)
  expect(await storage.getMedia(poster)).toBe(b)
  await storage.removeAccountData('A')
  expect(await storage.getMedia(ref)).toBeUndefined()
  setCurrentOwner('B')
  expect(await storage.getMedia(ref)).toBe(b)
  expect(files.size).toBe(1)
})

it.each(['other owner', 'unowned draft', 'foreign track', 'foreign upload', 'orphan'])(
  'never grants ambiguous raw bytes to the last remaining account (%s)', async kind => {
    files.set(ref, a).set(poster, b)
    if (kind !== 'orphan') await db.entries.put(entry('A'))
    if (kind === 'other owner') await db.ownedDrafts.put(entry('B'))
    if (kind === 'unowned draft') await db.drafts.put({ ...entry('B'), ownerId: undefined })
    if (kind === 'foreign track') await db.syncMedia.put({ ref, ownerId: 'B', uploadedAt: time })
    if (kind === 'foreign upload') await db.syncState.put({ key: 'mediaUpload:B:' + ref, value: { ref } })
    await storage.removeAccountData('B')
    if (kind === 'orphan') await storage.saveEntry(entry('A'))
    expect(await storage.getMedia(ref)).toBeUndefined()
    expect(await storage.getMedia(poster)).toBeUndefined()
    await storage.deleteMedia(ref)
    await storage.saveMedia(ref, b)
    expect(await storage.getMedia(ref)).toBe(b)
    expect(files.get(ref)).toBe(a)
    expect(files.get(poster)).toBe(b)
  },
)

it('allows explicit local draft recovery before adoption, never auto-adopts unknown media', async () => {
  files.set(ref, a).set(poster, b)
  await db.table('drafts').put({ ...entry('unknown'), ownerId: undefined, id: 7 })
  await storage.adoptLocal('A')
  expect(await storage.getMedia(ref)).toBeUndefined()
  setCurrentOwner('local')
  expect(await storage.getMedia(ref)).toBeUndefined()
  expect(await storage.recoverLegacyDrafts()).toBe(1)
  expect(await storage.getMedia(ref)).toBe(a)
  await storage.adoptLocal('B')
  expect(await storage.getMedia(ref)).toBeUndefined()
  setCurrentOwner('B')
  expect(await storage.getMedia(ref)).toBe(a)
  expect(await storage.getMedia(poster)).toBe(b)
  expect(await storage.getDraft((await db.ownedDrafts.toArray())[0].id)).toBeDefined()
})

it('atomically moves shared local media and poster without replacing the target account’s copy', async () => {
  await storage.saveMedia(ref, a)
  await storage.saveEntry(entry('A'))
  setCurrentOwner('local')
  await storage.saveMedia(ref, b)
  await storage.saveMedia(poster, a)
  await storage.saveEntry(entry('local'))
  await storage.saveDraft(entry('local', 'd'))
  const fail = () => { throw new Error('outbox failed') }
  db.syncOutbox.hook('creating', fail)
  try { await expect(storage.adoptLocal('A')).rejects.toThrow('outbox failed') }
  finally { db.syncOutbox.hook('creating').unsubscribe(fail) }
  expect(await storage.getMedia(ref)).toBe(b)
  await storage.adoptLocal('A')
  expect(await storage.getMedia(ref)).toBeUndefined()
  setCurrentOwner('A')
  const moved = (await db.entries.get('local'))!.parts[0]
  if (moved.type === 'text') throw new Error('expected image')
  expect(moved.ref).not.toBe(ref)
  expect((await storage.getDraft('d'))?.parts).toEqual([moved])
  expect(await storage.getMedia(moved.ref)).toBe(b)
  expect(await storage.getMedia(moved.ref + '.poster')).toBe(a)
  expect(await storage.getMedia(ref)).toBe(a)
})

it('drops a pending read across A → B → A and preserves the previous file on failed overwrite', async () => {
  await storage.saveMedia(ref, a)
  read.mockImplementationOnce(async () => {
    setCurrentOwner('B')
    setCurrentOwner('A')
    return a
  })
  expect(await storage.getMedia(ref)).toBeUndefined()
  close.mockRejectedValueOnce(new Error('full'))
  await expect(storage.saveMedia(ref, b)).rejects.toThrow('full')
  expect(await storage.getMedia(ref)).toBe(a)
  expect(files.size).toBe(1)
})

it('uses keyed reads for legacy hits and misses after the first migration, even after reopening', async () => {
  files.set(ref, a)
  await db.ownedDrafts.put(entry('A'))
  expect(await storage.getMedia(ref)).toBe(a)
  db.close()
  await db.open()
  const scan = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  const all = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  expect(await storage.getMedia(ref)).toBe(a)
  setCurrentOwner('B')
  expect(await storage.getMedia('missing')).toBeUndefined()
  expect(scan).not.toHaveBeenCalled()
  expect(all).not.toHaveBeenCalled()
})

it('freezes legacy collisions before sync can remove the conflicting row on startup', async () => {
  files.set(ref, b)
  await db.entries.bulkPut([entry('A'), entry('B')])
  db.close()
  await db.open()
  await db.entries.delete('B')
  expect(await storage.getMedia(ref)).toBeUndefined()
  await storage.deleteMedia(ref)
  expect(files.get(ref)).toBe(b)
})

it('does not publish an in-flight write after an account switch', async () => {
  await storage.saveMedia(ref, a)
  close.mockImplementationOnce(async () => { setCurrentOwner('B') })
  await expect(storage.saveMedia(ref, b)).rejects.toMatchObject({ name: 'AbortError' })
  expect(await storage.getMedia(ref)).toBeUndefined()
  setCurrentOwner('A')
  expect(await storage.getMedia(ref)).toBe(a)
  expect(files.size).toBe(1)
})

it.each([true, false])('checks a pre-existing recovery marker against the surviving draft (present=%s)', async present => {
  files.set(ref, a)
  await db.table('drafts').put({ ...entry('unknown'), ownerId: undefined, id: 7 })
  await db.syncState.put({ key: 'partitionV11:recoveredDraft:7', value: 'restored' })
  if (present) await db.ownedDrafts.put(entry('A', 'restored'))
  else await db.entries.put(entry('A'))
  expect(await storage.getMedia(ref)).toBe(present ? a : undefined)
})
