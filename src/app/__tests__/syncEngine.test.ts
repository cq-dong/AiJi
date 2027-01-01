// 同步引擎：apply 远端变更（零回声）+ flush 组装（传媒体→push）+ tombstone 形。
// fake-indexeddb 跑真 Dexie；syncHttp/dexieStorage 媒体方法/accountSlots 全 mock。
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import type { Entry, EntryAi, Reminder } from '@/domain/types'
import type { SyncChange } from '@/domain/sync'

// ── mock syncHttp（5 函数全 mock）── 各测试按需覆盖 mockReturnValue。
const pushChangesMock = vi.fn()
const pullChangesMock = vi.fn()
const uploadMediaMock = vi.fn()
const downloadMediaMock = vi.fn()
const getSyncStatusMock = vi.fn()
vi.mock('@/adapters/syncHttp', () => ({
  pushChanges: (...a: unknown[]) => pushChangesMock(...a),
  pullChanges: (...a: unknown[]) => pullChangesMock(...a),
  uploadMedia: (...a: unknown[]) => uploadMediaMock(...a),
  downloadMedia: (...a: unknown[]) => downloadMediaMock(...a),
  getSyncStatus: (...a: unknown[]) => getSyncStatusMock(...a),
}))

// ── mock dexieStorage：仅 mock 3 个媒体方法（OPFS 在 jsdom 不可用）。
// db.* 读写走真 Dexie——引擎 apply 直写 db.*（零回声验证的关键）。
const getMediaMock = vi.fn()
const saveMediaMock = vi.fn()
const deleteMediaMock = vi.fn()
vi.mock('@/adapters/dexieStorage', () => ({
  dexieStorage: {
    getMedia: (...a: unknown[]) => getMediaMock(...a),
    saveMedia: (...a: unknown[]) => saveMediaMock(...a),
    deleteMedia: (...a: unknown[]) => deleteMediaMock(...a),
  },
}))

// ── mock accountSlots：storeRehydrate 槽（验证 pull 后刷 UI 被调）。
const storeRehydrateMock = vi.fn()
vi.mock('@/app/accountSlots', () => ({
  accountSlots: { storeRehydrate: (...a: unknown[]) => storeRehydrateMock(...a) },
}))

vi.mock('@/app/di', () => ({
  di: { storage: { getSettings: async () => ({ syncEnabled: true }) } },
}))

// seed mock 成空——ensureSeeded 在 DEV 下跑，空数组 no-op。
vi.mock('@/data/seed', () => ({
  seedEntries: [], seedEntryAi: [], seedCategories: [], seedTags: [],
  seedAggregates: [], seedReminders: [],
  seedSettings: {
    llmProvider: '', sttProvider: '', recordLocation: false, dailyReminder: false,
    theme: 'light', aggregateDetailLevel: 3, sttMode: 'stream', videoVisionEnabled: true,
    videoFrameIntervalSec: 10, vlmProvider: '', keySource: 'byok',
  },
}))

import { db } from '@/data/db'
import { flush, maybeStartSync, pull, stopSync, syncNow } from '@/app/syncEngine'
import { setCurrentOwner } from '@/app/currentOwner'
import { enqueue } from '@/app/syncOutbox'
import { useSyncStore } from '@/app/syncStore'
import { SessionExpiredError, StorageFullError } from '@/ports'
import { queueMediaUploads } from '@/app/syncMediaUploads'

function makeEntry(id: string, parts: Entry['parts'] = []): Entry {
  return {
    id, ownerId: 'u1',
    createdAt: '2026-08-08T00:00:00.000Z', updatedAt: '2026-08-08T00:00:00.000Z',
    parts, status: 'ready',
  }
}

beforeEach(async () => {
  db.close()
  await Dexie.delete('aiji')
  await db.open()
  stopSync()
  setCurrentOwner('u1')
  pushChangesMock.mockReset()
  pullChangesMock.mockReset()
  uploadMediaMock.mockReset()
  downloadMediaMock.mockReset()
  getSyncStatusMock.mockReset()
  getMediaMock.mockReset()
  saveMediaMock.mockReset()
  deleteMediaMock.mockReset()
  storeRehydrateMock.mockReset()
  // 默认返回 resolved Promise（引擎对媒体方法用 .catch/await，undefined 会炸）。
  getMediaMock.mockResolvedValue(undefined)
  saveMediaMock.mockResolvedValue(undefined)
  deleteMediaMock.mockResolvedValue(undefined)
})

afterEach(stopSync)

describe('syncEngine', () => {
  it('apply entry payload writes to db, no outbox echo', async () => {
    const entry = { ...makeEntry('e1', [{ type: 'text', content: 'hello' }]),
      favoriteAt: '2026-08-08T01:00:00.000Z', projects: ['纸页', '  Ａ组', 'a组'] }
    const change: SyncChange = {
      kind: 'entry', id: 'e1', seq: 1, updatedAt: '2026-08-08T01:00:00.000Z',
      payload: { entry, ai: null },
    }
    pullChangesMock.mockResolvedValueOnce({ changes: [change], cursor: 1, hasMore: false })

    await pull()

    const e = await db.entries.get('e1')
    expect(e).toBeTruthy()
    expect(e?.ownerId).toBe('u1') // 盖章为当前 owner
    expect(e?.parts[0]).toMatchObject({ type: 'text', content: 'hello' })
    expect(e).toMatchObject({ favoriteAt: entry.favoriteAt, projects: ['纸页', 'A组'] })
    // 关键断言：outbox 无回声（apply 走 db.* 直写，未触发 enqueue）
    expect(await db.syncOutbox.count()).toBe(0)
    // 有变更 → storeRehydrate 被调刷 UI
    expect(storeRehydrateMock).toHaveBeenCalled()
  })

  it('does not advance pull cursor past a change that failed to apply', async () => {
    const first: SyncChange = {
      kind: 'entry', id: 'e1', seq: 1, updatedAt: '2026-08-08T01:00:00.000Z',
      payload: { entry: makeEntry('e1'), ai: null },
    }
    const failed: SyncChange = {
      kind: 'entry', id: 'e2', seq: 2, updatedAt: '2026-08-08T02:00:00.000Z',
      payload: null,
    }
    const later: SyncChange = {
      kind: 'entry', id: 'e3', seq: 3, updatedAt: '2026-08-08T03:00:00.000Z',
      payload: { entry: makeEntry('e3'), ai: null },
    }
    pullChangesMock.mockResolvedValueOnce({ changes: [first, failed, later], cursor: 3, hasMore: false })

    await expect(pull()).rejects.toThrow()

    expect((await db.syncState.get('lastPullSeq:u1'))?.value).toBe(1)
    expect(await db.entries.get('e1')).toBeTruthy()
    expect(await db.entries.get('e2')).toBeUndefined()
    expect(await db.entries.get('e3')).toBeUndefined()

    pullChangesMock.mockResolvedValueOnce({ changes: [failed], cursor: 2, hasMore: false })
    await expect(pull()).rejects.toThrow()

    // 失败 change 在修复前仍可被重新拉取，不会因游标越过而丢失。
    expect(pullChangesMock.mock.calls[1][0]).toBe(1)
    expect((await db.syncState.get('lastPullSeq:u1'))?.value).toBe(1)
  })

  it('ignores an old pull response after switching accounts', async () => {
    const old = { kind: 'entry', id: 'old', seq: 1, payload: { entry: makeEntry('old'), ai: null } }
    pullChangesMock.mockImplementationOnce(async () => {
      setCurrentOwner('u2')
      stopSync()
      return { changes: [old], cursor: 1, hasMore: false }
    })
    await pull()
    expect(await db.entries.get('old')).toBeUndefined()
    expect(await db.syncState.count()).toBe(0)
    expect(storeRehydrateMock).not.toHaveBeenCalled()
  })

  it('keeps the last success timestamp on failure and clears the error after retry', async () => {
    const previous = '2026-08-08T01:00:00.000Z'
    await db.syncState.put({ key: 'migrated:u1', value: '1' })
    await db.entries.put(makeEntry('retry'))
    await enqueue('u1', 'entry', 'retry')
    useSyncStore.setState({ lastSyncAt: previous })
    pushChangesMock.mockRejectedValueOnce(new Error('server offline')).mockResolvedValueOnce({ applied: 1, rejected: [] })
    pullChangesMock.mockResolvedValue({ changes: [], cursor: 0, hasMore: false })
    getSyncStatusMock.mockResolvedValue({ usedBytes: 0, limitBytes: 100 })

    await maybeStartSync()
    await vi.waitFor(() => expect(useSyncStore.getState()).toMatchObject({
      syncing: false, pendingCount: 1, lastError: 'server offline', lastSyncAt: previous,
    }))
    expect(pullChangesMock).not.toHaveBeenCalled()
    syncNow()
    await vi.waitFor(() => expect(useSyncStore.getState()).toMatchObject({
      syncing: false, pendingCount: 0, lastError: null,
    }))
    expect(useSyncStore.getState().lastSyncAt).not.toBe(previous)
  })

  it('keeps the outbox when push fails and reports the failure to the caller', async () => {
    await db.entries.put(makeEntry('e1'))
    await enqueue('u1', 'entry', 'e1')
    pushChangesMock.mockRejectedValueOnce(new Error('network unavailable'))
    await expect(flush()).rejects.toThrow('network unavailable')
    expect(await db.syncOutbox.count()).toBe(1)
  })

  it('syncs later text if a media file is missing on the server', async () => {
    downloadMediaMock.mockResolvedValueOnce(null)
    pullChangesMock.mockResolvedValueOnce({ changes: [
      { kind: 'entry', id: 'photo', seq: 1, payload: { entry: makeEntry('photo', [{ type: 'video', ref: 'missing', durationSec: 0, mediaType: 'image' }]), ai: null } },
      { kind: 'entry', id: 'note', seq: 2, payload: { entry: makeEntry('note'), ai: null } },
    ], cursor: 2, hasMore: false })
    await pull()
    expect(await db.entries.get('note')).toBeTruthy()
    expect(await db.syncMedia.get('missing')).toBeUndefined()
    expect((await db.syncState.get('lastPullSeq:u1'))?.value).toBe(2)
  })

  it('syncs text and queues a media retry when local file storage fails', async () => {
    downloadMediaMock.mockResolvedValue(new Blob(['audio']))
    saveMediaMock.mockRejectedValueOnce(new Error('storage unavailable'))
    pullChangesMock.mockResolvedValueOnce({ changes: [
      { kind: 'entry', id: 'voice', seq: 1, payload: { entry: makeEntry('voice', [{ type: 'audio', ref: 'voice-ref', durationSec: 1 }]), ai: null } },
      { kind: 'entry', id: 'note', seq: 2, payload: { entry: makeEntry('note'), ai: null } },
    ], cursor: 2, hasMore: false })
    await pull()
    expect(await db.entries.get('voice')).toBeTruthy()
    expect(await db.entries.get('note')).toBeTruthy()
    expect((await db.syncState.get('lastPullSeq:u1'))?.value).toBe(2)
    expect(await db.syncMedia.get('voice-ref')).toBeUndefined()

    pullChangesMock.mockResolvedValueOnce({ changes: [], cursor: 2, hasMore: false })
    await pull()
    expect(saveMediaMock).toHaveBeenCalledTimes(2)
    expect(await db.syncMedia.get('voice-ref')).toBeTruthy()
  })

  it('does not acknowledge a transient media download failure', async () => {
    downloadMediaMock.mockRejectedValueOnce(new Error('network unavailable'))
    pullChangesMock.mockResolvedValueOnce({ changes: [
      { kind: 'entry', id: 'photo', seq: 1, payload: { entry: makeEntry('photo', [{ type: 'video', ref: 'retry', durationSec: 0, mediaType: 'image' }]), ai: null } },
    ], cursor: 1, hasMore: false })
    await expect(pull()).rejects.toThrow('network unavailable')
    expect(await db.syncState.get('lastPullSeq:u1')).toBeUndefined()
  })

  it('does not overwrite an edit queued while a pull was in flight', async () => {
    pullChangesMock.mockImplementationOnce(async () => {
      await db.entries.put(makeEntry('e1', [{ type: 'text', content: 'local edit' }]))
      await enqueue('u1', 'entry', 'e1')
      return { changes: [{ kind: 'entry', id: 'e1', seq: 1, payload: { entry: makeEntry('e1'), ai: null } }], cursor: 1, hasMore: false }
    })
    await pull()
    expect((await db.entries.get('e1'))?.parts).toEqual([{ type: 'text', content: 'local edit' }])
    expect(await db.syncState.get('lastPullSeq:u1')).toBeUndefined()
  })

  it('syncs undo of the first manual classification without touching other analyses', async () => {
    const entry = makeEntry('e1')
    await db.entries.put({ ...entry, aiId: 'a1' })
    const ai: EntryAi = { id: 'a1', entryId: 'e1', version: 1, category: 'idea', tags: [], facets: {},
      modelUsed: 'manual', createdAt: entry.createdAt }
    await db.entryAi.bulkPut([ai, { ...ai, id: 'a2', entryId: 'e2' }])
    const change: SyncChange = { kind: 'entry', id: 'e1', seq: 1, updatedAt: '2026-08-08T02:00:00.000Z',
      payload: { entry, ai: null } }
    pullChangesMock.mockResolvedValueOnce({ changes: [change], cursor: 1, hasMore: false })
    await pull()
    expect(await db.entryAi.get('a1')).toBeUndefined()
    expect(await db.entryAi.get('a2')).toBeDefined()
    expect(await db.syncOutbox.count()).toBe(0)
  })

  it('apply entry tombstone clears entries/entryAi, keeps reminders', async () => {
    // 预置：entry + entryAi + reminder（reminder 不应被 entry tombstone 触动）
    await db.entries.put(makeEntry('e1', [{ type: 'audio', ref: 'ref1', durationSec: 3 }]))
    const ai: EntryAi = {
      id: 'ai1', entryId: 'e1', version: 1, category: 'idea', tags: [], facets: {},
      modelUsed: 'm', createdAt: '2026-08-08T00:00:00.000Z',
    }
    await db.entryAi.put(ai)
    const rem: Reminder = {
      id: 'r1', entryId: 'e1', ownerId: 'u1', dueAt: '2026-08-09T00:00:00.000Z',
      label: 'x', status: 'pending', createdAt: '2026-08-08T00:00:00.000Z',
    }
    await db.reminders.put(rem)

    const change: SyncChange = {
      kind: 'entry', id: 'e1', seq: 1, updatedAt: '2026-08-08T02:00:00.000Z',
      deletedAt: '2026-08-08T02:00:00.000Z',
    }
    pullChangesMock.mockResolvedValueOnce({ changes: [change], cursor: 1, hasMore: false })

    await pull()

    expect(await db.entries.get('e1')).toBeUndefined()
    expect(await db.entryAi.where('entryId').equals('e1').count()).toBe(0)
    // reminder 应保留（其 tombstone 独立到达）
    expect(await db.reminders.get('r1')).toBeTruthy()
    // 媒体删除被调（ref1）
    expect(deleteMediaMock).toHaveBeenCalledWith('ref1')
  })

  it('media download: pull media change with no local blob → download + save + track', async () => {
    getMediaMock.mockResolvedValue(undefined) // 本地无 blob
    const blob = new Blob(['fake-bytes'], { type: 'image/jpeg' })
    downloadMediaMock.mockResolvedValue(blob)

    const change: SyncChange = {
      kind: 'media', id: 'refX', seq: 5, updatedAt: '2026-08-08T03:00:00.000Z',
      payload: { ref: 'refX', mime: 'image/jpeg', size: 9 },
    }
    pullChangesMock.mockResolvedValueOnce({ changes: [change], cursor: 5, hasMore: false })

    await pull()

    expect(downloadMediaMock).toHaveBeenCalledWith('refX', undefined)
    expect(saveMediaMock).toHaveBeenCalledWith('refX', blob)
    const track = await db.syncMedia.get('refX')
    expect(track).toBeTruthy() // track 记录已落
  })

  it('flush: metadata is acknowledged while the media upload is still pending', async () => {
    // entry 含 audio part ref 'refA'；本地有 blob → upload 应发生。
    const entry = makeEntry('e1', [{ type: 'audio', ref: 'refA', durationSec: 2 }])
    await db.entries.put(entry)
    // outbox 入队一行非 tombstone entry（模拟 saveEntry 的挂钩效果，但直接写 db 避开 notifyFn）。
    await db.syncOutbox.add({
      ownerId: 'u1', kind: 'entry', id: 'e1', updatedAt: '2026-08-08T01:00:00.000Z', tombstone: false,
    })
    const blob = new Blob(['audio-bytes'], { type: 'audio/webm' })
    getMediaMock.mockResolvedValue(blob)
    let finishUpload!: () => void
    uploadMediaMock.mockImplementation(() => new Promise<void>((resolve) => { finishUpload = resolve }))
    pushChangesMock.mockResolvedValue({ applied: 1, rejected: [] })

    const flushed = flush()
    await vi.waitFor(() => expect(uploadMediaMock).toHaveBeenCalledOnce())
    expect(await db.syncOutbox.count()).toBe(0)
    finishUpload()
    await flushed

    expect(pushChangesMock.mock.invocationCallOrder[0]).toBeLessThan(uploadMediaMock.mock.invocationCallOrder[0]!)
    expect(uploadMediaMock).toHaveBeenCalledTimes(1)
    expect(uploadMediaMock).toHaveBeenCalledWith('refA', blob, undefined)
    expect(pushChangesMock).toHaveBeenCalledTimes(1)
    // pushChanges 收到 EntryPayload 形 payload
    const pushed = pushChangesMock.mock.calls[0][0] as SyncChange[]
    expect(pushed).toHaveLength(1)
    expect(pushed[0].kind).toBe('entry')
    expect(pushed[0].id).toBe('e1')
    expect(pushed[0].payload).toMatchObject({ entry: { id: 'e1' }, ai: null })
    expect(pushed[0].deletedAt).toBeUndefined()
    // outbox 清空
    expect(await db.syncOutbox.count()).toBe(0)
  })

  it('pushes a newer edit made while the earlier request is in flight', async () => {
    const first = makeEntry('e1', [{ type: 'text', content: 'first' }])
    await db.entries.put(first)
    await enqueue('u1', 'entry', 'e1')
    const before = (await db.syncOutbox.toArray())[0]
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(before.updatedAt))
    pushChangesMock.mockImplementationOnce(async () => {
      await db.entries.put({ ...first, parts: [{ type: 'text', content: 'second' }] })
      await enqueue('u1', 'entry', 'e1')
      return { applied: 1, rejected: [] }
    }).mockResolvedValue({ applied: 1, rejected: [] })
    try {
      await flush()
    } finally {
      now.mockRestore()
    }
    expect(pushChangesMock).toHaveBeenCalledTimes(2)
    const second = pushChangesMock.mock.calls[1][0][0] as SyncChange
    expect(second.updatedAt > before.updatedAt).toBe(true)
    expect(second.payload).toMatchObject({ entry: { parts: [{ content: 'second' }] } })
    expect(await db.syncOutbox.count()).toBe(0)
  })

  it('drops old blind purge cascades without sending them and replays the cloud winner', async () => {
    await db.syncState.put({ key: 'lastPullSeq:u1', value: 9 })
    await enqueue('u1', 'entry', 'e1', { tombstone: true })
    await enqueue('u1', 'media', 'ref', { tombstone: true })
    await enqueue('u1', 'reminder', 'r1', { tombstone: true })
    await flush()
    expect(pushChangesMock).not.toHaveBeenCalled()
    expect(await db.syncState.get('lastPullSeq:u1')).toBeUndefined()
    expect(await db.syncOutbox.count()).toBe(0)
  })

  it('does not purge offline trash before pulling a restoration from another device', async () => {
    const entry = makeEntry('e1', [{ type: 'audio', ref: 'voice', durationSec: 5 }])
    await db.entries.put({ ...entry, deletedAt: '2020-01-01' })
    await db.syncState.put({ key: 'lastPullSeq:u1', value: 5 })
    getMediaMock.mockResolvedValue(new Blob(['original']))
    pullChangesMock.mockResolvedValueOnce({ changes: [
      { kind: 'entry', id: 'e1', seq: 7, payload: { entry, ai: null } },
    ], cursor: 7, hasMore: false })
    await pull()
    expect(await db.entries.get('e1')).toEqual(entry)
    expect(pushChangesMock).not.toHaveBeenCalled()
    expect(deleteMediaMock).not.toHaveBeenCalled()
  })

  it('only expires after a complete pull, keeps originals on timeout and waits for the actual tombstone', async () => {
    const entry = { ...makeEntry('e1', [{ type: 'audio', ref: 'voice', durationSec: 2 }]), deletedAt: '2020-01-01' }
    getMediaMock.mockResolvedValue(new Blob(['original']))
    pullChangesMock.mockResolvedValueOnce({ changes: [
      { kind: 'entry', id: 'e1', seq: 5, payload: { entry, ai: null } },
    ], cursor: 5, hasMore: true }).mockRejectedValueOnce(new Error('page failure'))
    await expect(pull()).rejects.toThrow('page failure')
    expect(pushChangesMock).not.toHaveBeenCalled()
    pullChangesMock.mockResolvedValue({ changes: [], cursor: 5, hasMore: false })
    pushChangesMock.mockRejectedValueOnce(new Error('no ack')).mockResolvedValue({ applied: 1, rejected: [] })
    await expect(pull()).rejects.toThrow('no ack')
    expect(pushChangesMock.mock.calls[0][0][0]).toMatchObject({ kind: 'entry', payload: {
      deleteMode: 'expire', seq: 5, trashedAt: entry.deletedAt, expectedUpdatedAt: entry.updatedAt,
    } })
    expect(pushChangesMock.mock.calls[0][0][0].deletedAt).toBeUndefined()
    expect(await db.entries.get('e1')).toEqual(entry)
    expect(deleteMediaMock).not.toHaveBeenCalled()
    await pull()
    expect(await db.entries.get('e1')).toEqual(entry)
    pullChangesMock.mockResolvedValueOnce({ changes: [
      { kind: 'entry', id: 'e1', seq: 6, deletedAt: '2026-12-29' },
    ], cursor: 6, hasMore: false })
    await pull()
    expect(await db.entries.get('e1')).toBeUndefined()
    expect(deleteMediaMock).toHaveBeenCalledWith('voice')
  })

  it('sends explicit deletion as a command older servers cannot mistake for an unconditional tombstone', async () => {
    await db.syncOutbox.add({
      ownerId: 'u1', kind: 'entry', id: 'e1', updatedAt: '2026-08-08T04:00:00.000Z', tombstone: true,
      removal: { deleteMode: 'permanent', trashedAt: '2026-08-08', expectedUpdatedAt: '2026-08-08' },
    })
    pushChangesMock.mockResolvedValue({ applied: 1, rejected: [] })

    await flush()

    expect(pushChangesMock).toHaveBeenCalledTimes(1)
    const pushed = pushChangesMock.mock.calls[0][0] as SyncChange[]
    expect(pushed).toHaveLength(1)
    expect(pushed[0].kind).toBe('entry')
    expect(pushed[0].id).toBe('e1')
    expect(pushed[0].deletedAt).toBeUndefined()
    expect(pushed[0].payload).toMatchObject({ deleteMode: 'permanent' })
    // outbox 清空
    expect(await db.syncOutbox.count()).toBe(0)
  })
})

describe('durable media uploads', () => {
  async function queueEntry(id = 'media-entry', ref = 'voice') {
    await db.entries.put(makeEntry(id, [{ type: 'audio', ref, durationSec: 2 }]))
    await enqueue('u1', 'entry', id)
    getMediaMock.mockResolvedValue(new Blob(['recorded voice']))
    pushChangesMock.mockResolvedValue({ applied: 1, rejected: [] })
  }

  it('retries a full-storage upload after reopening the database without resending the entry', async () => {
    await queueEntry()
    uploadMediaMock.mockRejectedValueOnce(new StorageFullError()).mockResolvedValueOnce(undefined)
    await flush()
    expect(await db.syncOutbox.count()).toBe(0)
    expect(useSyncStore.getState().pendingMediaUploads).toBe(1)
    db.close()
    await db.open()
    await flush()
    expect(uploadMediaMock).toHaveBeenCalledTimes(2)
    expect(pushChangesMock).toHaveBeenCalledTimes(1)
    expect(useSyncStore.getState().pendingMediaUploads).toBe(0)
  })

  it('pushes metadata despite a media transport error, then retries its file', async () => {
    await queueEntry()
    uploadMediaMock.mockRejectedValueOnce(new Error('HTTP 413')).mockResolvedValueOnce(undefined)
    await expect(flush()).resolves.toBeUndefined()
    expect(pushChangesMock).toHaveBeenCalledTimes(1)
    expect(useSyncStore.getState().pendingMediaUploads).toBe(1)
    await flush()
    expect(uploadMediaMock).toHaveBeenCalledTimes(2)
    expect(useSyncStore.getState().pendingMediaUploads).toBe(0)
  })

  it('does not retry an upload after the only source is permanently deleted', async () => {
    await queueEntry()
    uploadMediaMock.mockRejectedValue(new StorageFullError())
    await flush()
    await db.entries.delete('media-entry')
    await enqueue('u1', 'entry', 'media-entry', { tombstone: true })
    await enqueue('u1', 'media', 'voice', { tombstone: true })
    await flush()
    expect(uploadMediaMock).toHaveBeenCalledTimes(1)
    expect(useSyncStore.getState().pendingMediaUploads).toBe(0)
  })

  it('does not treat another account upload marker as uploaded for this account', async () => {
    await queueEntry()
    await db.syncMedia.put({ ref: 'voice', ownerId: 'u2', uploadedAt: '2026-11-14T00:00:00Z' })
    uploadMediaMock.mockResolvedValue(undefined)
    await flush()
    expect(uploadMediaMock).toHaveBeenCalledTimes(1)
  })

  it('leaves metadata pending on session expiration', async () => {
    await queueEntry()
    pushChangesMock.mockRejectedValueOnce(new SessionExpiredError())
    await expect(flush()).rejects.toBeInstanceOf(SessionExpiredError)
    expect(await db.syncOutbox.count()).toBe(1)
    expect(uploadMediaMock).not.toHaveBeenCalled()
  })
})

it('advances past older unavailable media instead of starving later uploads', async () => {
  const scope = { owner: 'u1', isActive: () => true }
  for (let i = 0; i < 21; i++) {
    const id = `entry-${i.toString().padStart(2, '0')}`
    const entry = makeEntry(id, [{ type: 'audio', ref: id, durationSec: 1 }])
    await db.entries.put(entry)
    await queueMediaUploads(scope, { kind: 'entry', id }, entry.parts)
  }
  getMediaMock.mockImplementation(async (ref) => ref === 'entry-20' ? new Blob(['ready']) : undefined)
  uploadMediaMock.mockResolvedValue(undefined)
  await flush()
  expect(uploadMediaMock).not.toHaveBeenCalled()
  await flush()
  expect(uploadMediaMock).toHaveBeenCalledTimes(1)
  expect(uploadMediaMock.mock.calls[0][0]).toBe('entry-20')
})
