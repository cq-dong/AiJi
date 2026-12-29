import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Draft, Entry } from '@/domain/types'
import type { SyncChange } from '@/domain/sync'
import { db } from '@/data/db'
import { dexieStorage as storage } from '@/adapters/dexieStorage'
import { setCurrentOwner } from '../currentOwner'
import { flush, pull, stopSync } from '../syncEngine'
import { setCaptureMediaReader } from '../syncMediaCleanup'

const http = vi.hoisted(() => ({
  pushChanges: vi.fn(), pullChanges: vi.fn(), uploadMedia: vi.fn(), downloadMedia: vi.fn(), getSyncStatus: vi.fn(),
}))
vi.mock('@/adapters/syncHttp', () => http)
vi.mock('@/app/di', () => ({ di: { get storage() { return storage } } }))
vi.mock('@/data/seed', () => ({
  seedEntries: [], seedEntryAi: [], seedCategories: [], seedTags: [], seedAggregates: [], seedReminders: [],
}))

const time = '2026-01-01T00:00:00.000Z'
const ref = 'voice.opus'
const poster = ref + '.poster'
const part = { type: 'audio' as const, ref, durationSec: 3 }
const draft: Draft = { id: 'd', parts: [part, part], createdAt: time, updatedAt: time, ownerId: 'one' }
const entry: Entry = { ...draft, id: 'e', status: 'ready' }
const removed = (kind: SyncChange['kind'], id: string, seq: number): SyncChange =>
  ({ seq, kind, id, updatedAt: time, deletedAt: time })
const page = (changes: SyncChange[], hasMore = false) => ({
  changes, hasMore, cursor: changes.at(-1)?.seq ?? 0,
})
const files = new Map<string, Blob>()
const unlink = vi.fn(async (name: string) => {
  if (!files.delete(name)) throw new DOMException('not found', 'NotFoundError')
})
const cleanupKey = 'mediaCleanup:one:' + ref

beforeEach(async () => {
  vi.clearAllMocks()
  stopSync()
  db.close()
  await Dexie.delete('aiji')
  await db.open()
  setCurrentOwner('one')
  files.clear()
  Object.defineProperty(navigator, 'storage', { configurable: true, value: {
    getDirectory: async () => ({
      getFileHandle: async (name: string) => ({
        createWritable: async () => ({
          write: async (blob: Blob) => files.set(name, blob), close: async () => {},
        }),
        getFile: async () => files.get(name),
      }),
      removeEntry: unlink,
    }),
  } })
  await storage.saveMedia(ref, new Blob(['original']))
  await storage.saveMedia(poster, new Blob(['preview']))
  http.pushChanges.mockImplementation(async (changes: SyncChange[]) => ({ applied: changes.length, rejected: [] }))
  http.pullChanges.mockResolvedValue(page([]))
  http.uploadMedia.mockResolvedValue(undefined)
  http.downloadMedia.mockResolvedValue(null)
})

afterEach(() => {
  setCaptureMediaReader(() => [])
  delete (navigator as { storage?: unknown }).storage
  stopSync()
})

async function addLocalFiles() {
  const previous = new Map(files)
  setCurrentOwner('local')
  await storage.saveMedia(ref, new Blob(['local original']))
  await storage.saveMedia(poster, new Blob(['local preview']))
  return previous
}

describe('draft collection using Dexie, simulated OPFS and sync API', () => {
  it('retains an offline original and retries the discard after reopening, then removes bytes, poster and jobs', async () => {
    const savedNames = [...files.keys()]
    await storage.saveDraft(draft)
    await flush()
    expect(http.uploadMedia).toHaveBeenCalledOnce()
    expect((await db.syncMedia.get(ref))?.ownerId).toBe('one')
    await storage.deleteDraft('d')
    await storage.deleteDraft('d')
    expect((await db.syncOutbox.toArray()).map(row => row.kind)).toEqual(['draft'])
    http.pushChanges.mockRejectedValueOnce(new Error('offline'))
    await expect(flush()).rejects.toThrow('offline')
    db.close()
    await db.open()
    expect((await storage.getMedia(ref))?.size).toBe(8)
    await flush()
    expect(http.pushChanges.mock.calls.at(-1)?.[0]).toMatchObject([
      { kind: 'draft', id: 'd', payload: { deleteMode: 'discard', expectedUpdatedAt: time } },
    ])
    expect(unlink).not.toHaveBeenCalled()
    await db.syncState.put({ key: 'mediaDownload:one:' + ref, value: ref })
    http.pullChanges.mockResolvedValueOnce(page([removed('draft', 'd', 1), removed('media', ref, 2)]))
    await pull()
    expect(files.size).toBe(0)
    expect(unlink.mock.calls.flat()).toEqual(savedNames)
    expect(await db.syncMedia.get(ref)).toBeUndefined()
    expect(await db.syncState.get(cleanupKey)).toBeUndefined()
    expect(await db.syncState.get('mediaDownload:one:' + ref)).toBeUndefined()
    expect(await db.syncState.get('mediaUpload:one:' + ref)).toBeUndefined()
  })

  it.each(['entry', 'trash', 'draft', 'other account', 'legacy', 'capture'])('preserves a shared %s source', async kind => {
    await db.ownedDrafts.put(draft)
    if (kind === 'entry' || kind === 'trash') await db.entries.put({ ...entry, deletedAt: kind === 'trash' ? time : undefined })
    if (kind === 'draft') await db.ownedDrafts.put({ ...draft, id: 'other' })
    if (kind === 'other account') {
      await db.ownedDrafts.put({ ...draft, ownerId: 'two' })
      await db.syncMedia.put({ ref, ownerId: 'two', uploadedAt: time })
      await db.syncState.put({ key: 'mediaDownload:two:' + ref, value: ref })
    }
    if (kind === 'legacy') await db.drafts.put({ ...draft, ownerId: undefined })
    if (kind === 'capture') setCaptureMediaReader(() => [part])
    http.pullChanges.mockResolvedValueOnce(page([removed('draft', 'd', 1), removed('media', ref, 2)]))
    await pull()
    expect(await db.ownedDrafts.get(['one', 'd'])).toBeUndefined()
    expect(unlink).not.toHaveBeenCalled()
    if (kind === 'other account') {
      expect((await db.syncMedia.get(ref))?.ownerId).toBe('two')
      expect(await db.syncState.get('mediaDownload:two:' + ref)).toBeDefined()
    }
  })

  it('protects a promotion on a later page, even after a crash between pages', async () => {
    await db.ownedDrafts.put(draft)
    http.pullChanges.mockResolvedValueOnce(page([removed('draft', 'd', 1)], true))
      .mockRejectedValueOnce(new Error('disconnected'))
    await expect(pull()).rejects.toThrow('disconnected')
    db.close()
    await db.open()
    http.pullChanges.mockResolvedValueOnce(page([{ kind: 'entry', id: 'e', seq: 2, updatedAt: time, payload: { entry, ai: null } }]))
    await pull()
    expect(unlink).not.toHaveBeenCalled()
    expect(await db.entries.get('e')).toBeDefined()
    expect(await db.syncState.get(cleanupKey)).toBeUndefined()
  })

  it('repairs a tombstoned media ref after an offline promotion is published, without deleting the original', async () => {
    await db.ownedDrafts.put(draft)
    await db.syncMedia.put({ ref, ownerId: 'one', uploadedAt: time })
    await storage.saveEntry(entry)
    await storage.deleteDraft('d')
    await storage.saveEntry({ ...entry, title: 'editing the promoted record' })
    http.pullChanges.mockResolvedValueOnce(page([removed('media', ref, 2)]))
    await pull()
    expect(await db.syncState.get(cleanupKey)).toBeDefined()
    expect(unlink).not.toHaveBeenCalled()
    await flush()
    expect(http.pushChanges.mock.calls[0][0].map((r: SyncChange) => r.kind)).toEqual(['entry', 'draft'])
    expect(http.uploadMedia).toHaveBeenCalledOnce()
    await pull()
    expect(unlink).not.toHaveBeenCalled()
    expect(await db.syncMedia.get(ref)).toMatchObject({ ownerId: 'one' })
  })

  it('requeues a repair even if a stale upload marker skipped the first PUT', async () => {
    await db.ownedDrafts.put(draft)
    await db.syncMedia.put({ ref, ownerId: 'one', uploadedAt: time })
    await storage.saveEntry(entry)
    await storage.deleteDraft('d')
    await flush()
    expect(http.uploadMedia).not.toHaveBeenCalled()
    http.pullChanges.mockResolvedValueOnce(page([removed('draft', 'd', 1), removed('media', ref, 2)]))
    await pull()
    await flush()
    expect(http.uploadMedia).toHaveBeenCalledOnce()
    expect(unlink).not.toHaveBeenCalled()
  })

  it('leaves a failed unlink retryable and rechecks live references before retrying', async () => {
    await db.ownedDrafts.put(draft)
    unlink.mockRejectedValueOnce(new Error('busy'))
    http.pullChanges.mockResolvedValueOnce(page([removed('draft', 'd', 1)]))
    await pull()
    expect(await db.syncState.get(cleanupKey)).toBeDefined()
    await db.entries.put(entry)
    await pull()
    expect(files.size).toBe(2)
    expect(await db.syncState.get(cleanupKey)).toBeUndefined()
  })

  it('avoids a stale acknowledgement if the only source is deleted during PUT', async () => {
    await storage.saveDraft(draft)
    http.uploadMedia.mockImplementationOnce(async () => storage.deleteDraft('d'))
    await flush()
    expect(await db.syncMedia.get(ref)).toBeUndefined()
    await flush()
    http.pullChanges.mockResolvedValueOnce(page([removed('draft', 'd', 1), removed('media', ref, 2)]))
    await pull()
    expect(files.size).toBe(0)
    expect(http.uploadMedia).toHaveBeenCalledOnce()
  })

  it('keeps a newer draft on local confirmation and on a rejected remote delete', async () => {
    await db.ownedDrafts.put(draft)
    await expect(storage.deleteDraft('d', 'stale')).rejects.toThrow('Draft changed')
    await storage.deleteDraft('d', time)
    const newer = { ...draft, updatedAt: '2026-12-02' }
    http.pushChanges.mockResolvedValueOnce({ applied: 0, rejected: [{ kind: 'draft', id: 'd' }] })
    http.pullChanges.mockResolvedValueOnce(page([{ kind: 'draft', id: 'd', seq: 12, updatedAt: newer.updatedAt, payload: newer }]))
    await flush()
    await pull()
    expect(await db.ownedDrafts.get(['one', 'd'])).toEqual(newer)
    expect(unlink).not.toHaveBeenCalled()
  })

  it('collects local-only files immediately after the last reference, including a retry after reopen', async () => {
    const previous = await addLocalFiles()
    await storage.saveDraft(draft)
    await storage.saveEntry(entry)
    await storage.deleteDraft('d')
    expect(files.size).toBe(previous.size + 2)
    unlink.mockRejectedValueOnce(new Error('temporarily busy'))
    await storage.deleteEntry('e')
    db.close()
    await db.open()
    await storage.purgeExpired()
    expect(files).toEqual(previous)
    expect(await db.syncOutbox.count()).toBe(0)
  })
})

it.each(['rejected edit', 'pending upload'])('preserves a %s as a separate draft when a remote deletion wins', async scenario => {
  await storage.saveDraft(draft)
  if (scenario === 'rejected edit') {
    http.pushChanges.mockResolvedValueOnce({ applied: 0, rejected: [{ kind: 'draft', id: 'd' }] })
  } else {
    http.uploadMedia.mockRejectedValueOnce(new Error('offline'))
  }
  await flush()
  http.pullChanges.mockResolvedValueOnce(page([removed('draft', 'd', 1), removed('media', ref, 2)]))
  await pull()
  const copies = await db.ownedDrafts.toArray()
  expect(copies).toHaveLength(1)
  expect(copies[0].id).not.toBe('d')
  expect(copies[0].parts).toEqual(draft.parts)
  expect(files.size).toBe(2)
  await flush()
  expect(http.pushChanges.mock.calls.at(-1)?.[0][0].id).toEqual(copies[0].id)
  expect(await db.syncMedia.get(ref)).toMatchObject({ ownerId: 'one' })
})

it('keeps the upload job after a lost metadata acknowledgement without duplicating the draft', async () => {
  await storage.saveDraft(draft)
  http.pushChanges.mockRejectedValueOnce(new Error('ack lost'))
    .mockResolvedValueOnce({ applied: 0, rejected: [{ kind: 'draft', id: 'd' }] })
  await expect(flush()).rejects.toThrow('ack lost')
  await flush()
  expect(http.uploadMedia).not.toHaveBeenCalled()
  http.pullChanges.mockResolvedValueOnce(page([{ seq: 1, kind: 'draft', id: 'd', updatedAt: time, payload: draft }]))
  await pull()
  await flush()
  expect(await db.ownedDrafts.toArray()).toEqual([draft])
  expect(http.uploadMedia).toHaveBeenCalledOnce()
})

it('collects an orphan only after editing away the last reference from a local promoted entry', async () => {
  const previous = await addLocalFiles()
  await storage.saveDraft(draft)
  await storage.saveEntry(entry)
  await storage.deleteDraft('d')
  expect(unlink).not.toHaveBeenCalled()
  await storage.noteTransaction(() => storage.saveEntry({ ...entry, parts: [{ type: 'text', content: 'kept' }] }))
  expect(files).toEqual(previous)
})

it('never uploads the first account’s bytes for a second account’s same-name draft', async () => {
  const original = await storage.getMedia(ref)
  setCurrentOwner('two')
  await storage.saveDraft({ ...draft, ownerId: 'two' })
  await flush()
  expect(http.uploadMedia).not.toHaveBeenCalled()
  expect(await db.syncState.get('mediaUpload:two:' + ref)).toBeDefined()
  const replacement = new Blob(['second account'])
  await storage.saveMedia(ref, replacement)
  await flush()
  expect(http.uploadMedia).toHaveBeenCalledOnce()
  expect(http.uploadMedia.mock.calls[0][1]).toBe(replacement)
  setCurrentOwner('one')
  expect(await storage.getMedia(ref)).toBe(original)
})

it('downloads a missing namesake without replacing the first account’s bytes', async () => {
  const original = await storage.getMedia(ref)
  setCurrentOwner('two')
  const replacement = new Blob(['download for two'])
  http.downloadMedia.mockResolvedValueOnce(replacement)
  http.pullChanges.mockResolvedValueOnce(page([{ kind: 'draft', id: 'd', seq: 1, updatedAt: time, payload: draft }]))
  await pull()
  expect(http.downloadMedia).toHaveBeenCalledOnce()
  expect(await storage.getMedia(ref)).toBe(replacement)
  expect(await storage.getMedia(poster)).toBeUndefined()
  setCurrentOwner('one')
  expect(await storage.getMedia(ref)).toBe(original)
})

it('drops a legacy draft tombstone locally, rewinds the cursor and retrieves the newer draft', async () => {
  await db.syncState.put({ key: 'lastPullSeq:one', value: 100 })
  await db.syncOutbox.add({ ownerId: 'one', kind: 'draft', id: 'd', updatedAt: '2099-01-01', tombstone: true })
  await flush()
  expect(http.pushChanges).not.toHaveBeenCalled()
  expect(await db.syncOutbox.count()).toBe(0)
  http.pullChanges.mockResolvedValueOnce(page([{ seq: 9, kind: 'draft', id: 'd', updatedAt: time, payload: draft }]))
  await pull()
  expect(http.pullChanges.mock.calls[0][0]).toBe(0)
  expect(await db.ownedDrafts.get(['one', 'd'])).toEqual(draft)
  expect((await storage.getMedia(ref))?.size).toBe(8)
})

it.each(['trash', 'restore'])('retains the %s base through a chat-style second save and forks rejected local media', async action => {
  const initial = { ...entry, deletedAt: action === 'restore' ? time : undefined }
  await db.entries.put(initial)
  const changed = action === 'trash' ? await storage.trashEntry('e') : await storage.recoverEntry('e')
  await storage.saveEntry({ ...changed!, title: 'offline edit' })
  http.pushChanges.mockResolvedValueOnce({ applied: 0, rejected: [{ kind: 'entry', id: 'e' }] })
  await flush()
  expect(http.pushChanges.mock.calls[0][0][0].payload.baseUpdatedAt).toBe(time)
  expect(http.uploadMedia).not.toHaveBeenCalled()
  const remote = { ...entry, title: 'remote', updatedAt: '2026-02-01', parts: [{ ...part, ref: 'remote.opus' }] }
  http.downloadMedia.mockResolvedValueOnce(new Blob(['new voice']))
  http.pullChanges.mockResolvedValueOnce(page([{ seq: 10, kind: 'entry', id: 'e', updatedAt: remote.updatedAt,
    payload: { entry: remote, ai: null } }]))
  await pull()
  expect(await db.entries.get('e')).toEqual(remote)
  expect(await db.ownedDrafts.toArray()).toMatchObject([{ title: 'offline edit', parts: entry.parts }])
  expect(await storage.getMedia('remote.opus')).toBeDefined()
  expect(await storage.getMedia(ref)).toBeDefined()
})

it('forks a resumed V1 after pull replaces it with V2, preserving both originals and directing later edits to the fork', async () => {
  const { useUiStore: ui } = await import('../store')
  ui.setState(ui.getInitialState(), true)
  await db.ownedDrafts.put(draft)
  await ui.getState().loadDraft('d')
  const latest = { ...draft, updatedAt: '2026-02-01', parts: [{ ...part, ref: 'second.opus' }] }
  http.downloadMedia.mockResolvedValueOnce(new Blob(['new voice']))
  http.pullChanges.mockResolvedValueOnce(page([{ seq: 23, kind: 'draft', id: 'd', updatedAt: latest.updatedAt, payload: latest }]))
  await pull()
  ui.setState({ drafts: [latest] })
  await expect(ui.getState().deleteDraft('d')).rejects.toThrow('Draft changed')
  ui.getState().addPart({ type: 'text', content: 'from V1' })
  expect(await ui.getState().saveDraft()).toBe(true)
  const id = ui.getState().capture.resumedDraftId!
  expect(id).not.toBe('d')
  expect(ui.getState().drafts.map(row => row.id)).toEqual([id, 'd'])
  expect(await db.ownedDrafts.get(['one', 'd'])).toEqual(latest)
  expect((await db.syncOutbox.toArray()).map(row => row.id)).toEqual([id])
  expect((await db.ownedDrafts.get(['one', id]))?.parts).toEqual([...draft.parts, { type: 'text', content: 'from V1' }])
  expect(await ui.getState().saveDraft()).toBe(true)
  expect(ui.getState().capture.resumedDraftId).toBe(id)
  expect(await db.ownedDrafts.count()).toBe(2)
  await flush()
  await pull()
  expect(await storage.getMedia('second.opus')).toBeDefined()
  expect(await storage.getMedia(ref)).toBeDefined()
  expect(unlink).not.toHaveBeenCalled()
})

it('uses the acknowledged trash version when chat undo was queued in flight', async () => {
  await db.entries.put(entry)
  const trash = await storage.trashEntry(entry.id)
  await storage.saveEntry(trash!)
  http.pushChanges.mockImplementationOnce(async () => {
    const restored = await storage.recoverEntry(entry.id)
    await storage.saveEntry(restored!)
    return { applied: 1, rejected: [] }
  })
  await flush()
  expect(http.pushChanges.mock.calls.map(call => call[0][0].payload.baseUpdatedAt))
    .toEqual([entry.updatedAt, trash!.updatedAt])
  expect(http.pushChanges.mock.calls[1][0][0].payload.entry.deletedAt).toBeUndefined()
})
