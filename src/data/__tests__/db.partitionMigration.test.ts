import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db } from '@/data/db'

const v10 = {
  entries: 'id, createdAt, updatedAt, status, deletedAt, ownerId', entryAi: 'id, entryId, version',
  categories: 'slug, usageCount, ownerId', tags: 'slug, usageCount, ownerId',
  aggregates: 'id, scope.type, scope.range, stale, ownerId', settings: '++id',
  reminders: 'id, dueAt, status, entryId, ownerId', drafts: 'id, updatedAt',
  conversations: 'id, updatedAt, ownerId', memories: 'id, ownerId, updatedAt',
  syncOutbox: '++seq, &[ownerId+kind+id], ownerId', syncMedia: 'ref', syncState: 'key',
  embeddings: 'entryId, ownerId, updatedAt',
}
const date = '2026-11-14T00:00:00.000Z'
const oldDraft = { id: 'unknown-owner', parts: [{ type: 'text', content: 'private legacy draft' }], createdAt: date, updatedAt: date }

beforeEach(async () => { db.close(); await Dexie.delete('aiji') })
afterEach(() => { vi.restoreAllMocks(); db.close() })

async function seed() {
  const old = new Dexie('aiji')
  old.version(10).stores(v10)
  await old.open()
  await old.table('categories').put({ slug: 'idea', ownerId: 'A', label: 'A idea', aliases: [], usageCount: 1, createdAt: date })
  await old.table('tags').put({ slug: 'shared', ownerId: 'B', label: 'B tag', usageCount: 2, createdAt: date })
  await old.table('drafts').bulkPut([oldDraft, { ...oldDraft, id: 'known', ownerId: 'A' }])
  await old.table('syncOutbox').bulkPut([
    { kind: 'draft', id: oldDraft.id, ownerId: 'B', updatedAt: date },
    { kind: 'draft', id: 'unknown-delete', ownerId: 'B', updatedAt: date, tombstone: true },
    { kind: 'draft', id: 'known', ownerId: 'A', updatedAt: date },
    { kind: 'entry', id: 'safe', ownerId: 'A', updatedAt: date },
  ])
  await old.table('syncState').bulkPut([
    { key: 'lastPullSeq:A', value: 142 }, { key: 'lastPullSeq:B', value: 9 },
    { key: 'mediaUpload:B:legacy-audio', value: { ref: 'legacy-audio', sources: [{ kind: 'draft', id: oldDraft.id }], queuedAt: date } },
  ])
  old.close()
}

it('copies owned rows without destroying the original tables or unowned drafts', async () => {
  await seed(); await db.open()
  expect(await db.categoriesScoped.get(['A', 'idea'])).toMatchObject({ label: 'A idea' })
  expect(await db.tagsScoped.get(['B', 'shared'])).toMatchObject({ label: 'B tag' })
  expect(await db.ownedDrafts.toArray()).toMatchObject([{ id: 'known', ownerId: 'A' }])
  expect(await db.drafts.get(oldDraft.id)).toEqual(oldDraft)
  expect(await db.categories.get('idea')).toMatchObject({ label: 'A idea' })
})

it('quarantines unowned draft jobs instead of uploading them to the last account', async () => {
  await seed(); await db.open()
  expect((await db.syncOutbox.toArray()).map((x) => x.id).sort()).toEqual(['known', 'safe'])
  expect(await db.syncState.get('mediaUpload:B:legacy-audio')).toBeUndefined()
  const archive = await db.syncState.where('key').startsWith('partitionV11:').toArray()
  expect(JSON.stringify(archive)).toContain('unknown-delete')
  expect(JSON.stringify(archive)).toContain('legacy-audio')
})

it('backs up old pull cursors and resets once without re-stamping existing changes', async () => {
  await seed(); await db.open()
  expect((await db.syncState.get('lastPullSeq:A'))?.value).toBe(0)
  expect((await db.syncState.get('partitionV11:lastPullSeq:A'))?.value).toBe(142)
  expect((await db.syncOutbox.toArray()).every((row) => row.updatedAt === date)).toBe(true)
  await db.syncState.put({ key: 'lastPullSeq:A', value: 200 })
  db.close(); await db.open()
  expect((await db.syncState.get('lastPullSeq:A'))?.value).toBe(200)
  expect(await db.ownedDrafts.count()).toBe(1)
})

it('rolls back a failed upgrade and retries from intact legacy data', async () => {
  await seed()
  const original = IDBObjectStore.prototype.put
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function(this: IDBObjectStore, ...args: Parameters<typeof original>) {
    if (this.name === 'categoriesScoped') throw new DOMException('Disk full', 'QuotaExceededError')
    return original.apply(this, args)
  })
  await expect(db.open()).rejects.toThrow()
  spy.mockRestore(); db.close()
  const old = new Dexie('aiji'); old.version(10).stores(v10); await old.open()
  expect(await old.table('drafts').get(oldDraft.id)).toEqual(oldDraft)
  expect((await old.table('syncState').get('lastPullSeq:A')).value).toBe(142)
  expect(await old.table('syncOutbox').count()).toBe(4)
  old.close(); await db.open()
  expect(await db.categoriesScoped.get(['A', 'idea'])).toMatchObject({ label: 'A idea' })
})

it('preserves a v4 numeric draft all the way through the historical v5 upgrade', async () => {
  const old = new Dexie('aiji')
  old.version(4).stores({ entries: 'id, createdAt, updatedAt, status', entryAi: 'id, entryId, version',
    categories: 'slug, usageCount', tags: 'slug, usageCount', aggregates: 'id, scope.type, scope.range, stale',
    settings: '++id', reminders: 'id, dueAt, status, entryId', drafts: 'id' })
  await old.open()
  const legacy = { id: 1, parts: oldDraft.parts, updatedAt: date }
  await old.table('drafts').put(legacy); old.close(); await db.open()
  expect(await db.table('drafts').get(1)).toEqual(legacy)
  expect(await db.ownedDrafts.count()).toBe(0)
})
