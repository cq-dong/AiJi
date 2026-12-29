import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import Dexie from 'dexie'
import type { Entry } from '@/domain/types'

// 把 seed 模块 mock 成空——ensureSeeded 在 DEV 下会跑，空数组 bulkPut 是 no-op，
// 不污染分区测试。seedSettings 给最小合法形状（getSettings 兜底用，本测试不触）。
vi.mock('@/data/seed', () => ({
  seedEntries: [],
  seedEntryAi: [],
  seedCategories: [],
  seedTags: [],
  seedAggregates: [],
  seedReminders: [],
  seedSettings: {
    llmProvider: '', sttProvider: '', recordLocation: false, dailyReminder: false,
    theme: 'light', aggregateDetailLevel: 3, sttMode: 'stream', videoVisionEnabled: true,
    videoFrameIntervalSec: 10, vlmProvider: '', keySource: 'byok',
  },
}))

import { db } from '@/data/db'
import { dexieStorage } from '@/adapters/dexieStorage'
import { setCurrentOwner } from '@/app/currentOwner'

function mkEntry(id: string): Entry {
  return {
    id,
    createdAt: '2026-07-15T08:00:00+08:00',
    updatedAt: '2026-07-15T08:00:00+08:00',
    status: 'ready',
    parts: [],
  }
}

beforeEach(async () => {
  db.close()
  await Dexie.delete('aiji')
  // 显式 close 后 Dexie 不会自动重开——需 db.open() 才能被 dexieStorage 使用。
  await db.open()
  setCurrentOwner('local')
})

describe('account partition — listEntries isolation', () => {
  it('two owners cannot see each other entries', async () => {
    setCurrentOwner('A')
    await dexieStorage.saveEntry(mkEntry('a1'))
    setCurrentOwner('B')
    await dexieStorage.saveEntry(mkEntry('b1'))

    setCurrentOwner('A')
    expect((await dexieStorage.listEntries()).map((e) => e.id)).toEqual(['a1'])

    setCurrentOwner('B')
    expect((await dexieStorage.listEntries()).map((e) => e.id)).toEqual(['b1'])
  })

  it('getEntry returns undefined for cross-owner id read', async () => {
    setCurrentOwner('A')
    await dexieStorage.saveEntry(mkEntry('a1'))
    setCurrentOwner('B')
    expect(await dexieStorage.getEntry('a1')).toBeUndefined()
    // 同 owner 仍可读
    setCurrentOwner('A')
    expect((await dexieStorage.getEntry('a1'))?.id).toBe('a1')
  })

  it('saveEntry stamps current owner even if caller passes a foreign ownerId', async () => {
    setCurrentOwner('A')
    // 调用方试图写入 B 的 ownerId——save 必须盖章成当前 owner A
    await dexieStorage.saveEntry({ ...mkEntry('x1'), ownerId: 'B' })
    setCurrentOwner('B')
    expect(await dexieStorage.getEntry('x1')).toBeUndefined()
    setCurrentOwner('A')
    expect((await dexieStorage.getEntry('x1'))?.ownerId).toBe('A')
  })

  it('makes a local trash action and its outbox update visible together', async () => {
    setCurrentOwner('A')
    await dexieStorage.saveEntry(mkEntry('local-trash'))
    await db.syncOutbox.clear()
    const trashed = dexieStorage.trashEntry('local-trash')
    const remote = db.transaction('rw', db.entries, db.syncOutbox, async () => {
      const pending = await db.syncOutbox.where('[ownerId+kind+id]').equals(['A', 'entry', 'local-trash']).first()
      if (!pending) await db.entries.put({ ...mkEntry('local-trash'), ownerId: 'A' })
    })
    await Promise.all([trashed, remote])
    expect((await db.entries.get('local-trash'))?.deletedAt).toBeTruthy()
    expect(await db.syncOutbox.count()).toBe(1)
  })

  it('categories/tags partitioned per owner', async () => {
    // Identical slugs must be independent across accounts.
    setCurrentOwner('A')
    await dexieStorage.saveCategory({ slug: 'idea', label: '想法', aliases: [], usageCount: 1, createdAt: '2026-07-01' })
    setCurrentOwner('B')
    await dexieStorage.saveCategory({ slug: 'idea', label: '工作', aliases: [], usageCount: 1, createdAt: '2026-07-01' })

    setCurrentOwner('A')
    const aCats = await dexieStorage.listCategories()
    expect(aCats.map((c) => c.slug)).toEqual(['idea'])
    setCurrentOwner('B')
    const bCats = await dexieStorage.listCategories()
    expect(bCats.map((c) => c.label)).toEqual(['工作'])
    expect(aCats.map((c) => c.label)).toEqual(['想法'])
  })
  it('keeps equal tag slugs and draft ids separate across owners and deletion', async () => {
    const draft = { id: 'same', parts: [{ type: 'text' as const, content: 'A draft' }], createdAt: '2026-11-14', updatedAt: '2026-11-14' }
    setCurrentOwner('A')
    await dexieStorage.saveTag({ slug: 'same', label: 'A tag', createdAt: '2026-11-14', usageCount: 1 })
    await dexieStorage.saveDraft(draft)
    setCurrentOwner('B')
    expect(await dexieStorage.getDraft('same')).toBeUndefined()
    await dexieStorage.saveTag({ slug: 'same', label: 'B tag', createdAt: '2026-11-14', usageCount: 1 })
    await dexieStorage.saveDraft({ ...draft, parts: [{ type: 'text', content: 'B draft' }] })
    await dexieStorage.deleteDraft('same')
    setCurrentOwner('A')
    expect((await dexieStorage.listTags())[0].label).toBe('A tag')
    expect((await dexieStorage.getDraft('same'))?.parts).toEqual(draft.parts)
    expect(await dexieStorage.listDrafts()).toHaveLength(1)
  })
})

describe('account partition — adoptLocal', () => {
  it('deleting an account preserves other accounts, the local drafts and device settings', async () => {
    const draft = { id: 'same', parts: [], createdAt: '2026-11-14', updatedAt: '2026-11-14' }
    await dexieStorage.saveDraft(draft)
    await dexieStorage.saveSettings(await dexieStorage.getSettings())
    setCurrentOwner('A')
    await dexieStorage.saveEntry(mkEntry('entry-A'))
    await dexieStorage.saveDraft(draft)
    setCurrentOwner('B')
    await dexieStorage.saveEntry(mkEntry('entry-B'))
    await dexieStorage.saveDraft(draft)
    await dexieStorage.removeAccountData('A')
    expect(await db.entries.get('entry-A')).toBeUndefined()
    expect(await db.ownedDrafts.get(['A', draft.id])).toBeUndefined()
    expect(await dexieStorage.getEntry('entry-B')).toBeDefined()
    expect(await dexieStorage.getDraft(draft.id)).toBeDefined()
    expect(await db.ownedDrafts.get(['local', draft.id])).toBeDefined()
    expect(await db.settings.get(1)).toBeDefined()
  })
  it('restores a numeric legacy draft only from the local partition, once', async () => {
    const legacy = { id: 1, updatedAt: '2026-11-14', parts: [{ type: 'text', content: 'Older text' }] }
    await db.table('drafts').put(legacy)
    setCurrentOwner('A')
    expect(await dexieStorage.countLegacyDrafts()).toBe(0)
    await expect(dexieStorage.recoverLegacyDrafts()).rejects.toMatchObject({ name: 'AbortError' })
    setCurrentOwner('local')
    expect(await dexieStorage.countLegacyDrafts()).toBe(1)
    expect(await dexieStorage.recoverLegacyDrafts()).toBe(1)
    expect(await dexieStorage.recoverLegacyDrafts()).toBe(0)
    expect(await dexieStorage.listDrafts()).toMatchObject([{ ownerId: 'local', parts: legacy.parts }])
    expect(await db.table('drafts').get(1)).toEqual(legacy)
    expect(await db.syncOutbox.count()).toBe(0)
  })
  it('merges conflicting category aliases without overwriting the account label', async () => {
    const category = { slug: 'same', aliases: ['offline'], label: 'Local', usageCount: 2, createdAt: '2026-11-14' }
    await dexieStorage.saveCategory(category)
    await dexieStorage.saveDraft({ id: 'local-draft', parts: [], createdAt: '2026-11-14', updatedAt: '2026-11-14' })
    setCurrentOwner('A')
    await dexieStorage.saveCategory({ ...category, label: 'Account', aliases: ['cloud'], usageCount: 5 })
    await db.syncOutbox.clear()
    await dexieStorage.adoptLocal('A')
    const result = (await dexieStorage.listCategories())[0]
    expect(result.label).toBe('Account')
    expect(result.aliases).toEqual(expect.arrayContaining(['cloud', 'offline']))
    expect((await dexieStorage.listDrafts())[0].id).toBe('local-draft')
    expect(await db.categoriesScoped.where('ownerId').equals('local').count()).toBe(0)
    expect((await db.syncOutbox.where('ownerId').equals('A').toArray()).map((x) => x.kind).sort()).toEqual(['category', 'draft'])
    await db.syncOutbox.clear()
    await dexieStorage.adoptLocal('A')
    expect(await db.syncOutbox.count()).toBe(0)
  })

  it('rolls back adoption if outbox cannot be written', async () => {
    await dexieStorage.saveEntry(mkEntry('local-atomic'))
    await db.syncOutbox.clear()
    const fail = () => { throw new Error('outbox unavailable') }
    db.syncOutbox.hook('creating', fail)
    try { await expect(dexieStorage.adoptLocal('A')).rejects.toThrow('outbox unavailable') }
    finally { db.syncOutbox.hook('creating').unsubscribe(fail) }
    expect((await db.entries.get('local-atomic'))?.ownerId).toBe('local')
    expect(await db.syncOutbox.count()).toBe(0)
  })
  it('local rows re-stamped to accountId, invisible under local afterwards', async () => {
    setCurrentOwner('local')
    await dexieStorage.saveEntry(mkEntry('l1'))
    await dexieStorage.saveCategory({ slug: 'idea', label: '想法', aliases: [], usageCount: 1, createdAt: '2026-07-01' })

    await dexieStorage.adoptLocal('net-1')

    // adopt 后 local 视角查不到（数据已归 net-1）
    setCurrentOwner('local')
    expect(await dexieStorage.listEntries()).toEqual([])
    expect(await dexieStorage.listCategories()).toEqual([])

    // 切到 net-1 可见
    setCurrentOwner('net-1')
    expect((await dexieStorage.listEntries()).map((e) => e.id)).toEqual(['l1'])
    expect((await dexieStorage.listCategories()).map((c) => c.slug)).toEqual(['idea'])
  })

  it('adoptLocal only moves local rows; other owners untouched', async () => {
    setCurrentOwner('A')
    await dexieStorage.saveEntry(mkEntry('a1'))
    setCurrentOwner('local')
    await dexieStorage.saveEntry(mkEntry('l1'))

    await dexieStorage.adoptLocal('net-1')

    // A 的数据不受影响
    setCurrentOwner('A')
    expect((await dexieStorage.listEntries()).map((e) => e.id)).toEqual(['a1'])
    // local 已被收养到 net-1
    setCurrentOwner('local')
    expect(await dexieStorage.listEntries()).toEqual([])
    setCurrentOwner('net-1')
    expect((await dexieStorage.listEntries()).map((e) => e.id)).toEqual(['l1'])
  })
})
