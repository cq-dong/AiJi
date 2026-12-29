import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Entry } from '@/domain/types'
import { db } from '@/data/db'
import { dexieStorage } from '@/adapters/dexieStorage'
import { useUiStore } from '@/app/store'
import { exportZip } from '@/adapters/zipExport'
import { readBackup, restoreBackup } from '@/adapters/zipImport'

const saveBlob = vi.hoisted(() => vi.fn())
vi.mock('@/adapters/fileShare', () => ({ saveBlob }))
vi.mock('@/app/di', async () => ({
  di: { storage: (await import('@/adapters/dexieStorage')).dexieStorage, llm: {} },
}))
vi.mock('@/data/seed', () => ({
  seedEntries: [], seedEntryAi: [], seedCategories: [], seedTags: [], seedReminders: [], seedAggregates: [],
  seedSettings: { language: 'zh', syncEnabled: false },
}))

const date = '2026-11-01T00:00:00.000Z'
const original: Entry = {
  id: 'same', createdAt: date, updatedAt: date, status: 'ready',
  parts: [{ type: 'text', content: '设备上的原记录' }],
}
const existing = { slug: 'same', label: '保留', usageCount: 2, createdAt: date }

async function backup() {
  const audio: Entry = { ...original, parts: [{ type: 'audio', ref: 'old', durationSec: 4 }] }
  useUiStore.setState({
    hydrated: true, entries: [audio], categories: [{ ...existing, slug: 'new', aliases: [] }],
    tags: [{ ...existing, label: '不可覆盖' }, { ...existing, slug: 'new' }],
    aiByEntry: { same: {
      id: 'ai', entryId: 'same', version: 1, category: 'new', tags: ['new'],
      facets: {}, modelUsed: 'test', createdAt: date,
    } },
  })
  await exportZip()
  return readBackup(saveBlob.mock.calls[0][0])
}

describe('Dexie 新增式还原与回滚', () => {
  beforeEach(async () => {
    await db.open()
    await dexieStorage.listCategories()
    await dexieStorage.saveEntry(original)
    await dexieStorage.saveTag(existing)
    await db.syncOutbox.clear()
    saveBlob.mockReset().mockResolvedValue({ ok: true, method: 'download' })
    vi.spyOn(dexieStorage, 'getMedia').mockResolvedValue(new Blob(['recording']))
    vi.spyOn(dexieStorage, 'saveMedia').mockResolvedValue()
    vi.spyOn(dexieStorage, 'deleteMedia').mockResolvedValue()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await db.delete()
  })

  it('同 ID 条目与同 slug 标签均保留，纯录音以新 ID、新 ref 落库', async () => {
    const parsed = await backup()
    await restoreBackup(parsed)
    const entries = await dexieStorage.listEntries()
    expect(entries).toHaveLength(2)
    expect(await dexieStorage.getEntry('same')).toMatchObject(original)
    const added = entries.find(e => e.id !== 'same')!
    expect(added.parts[0]).toMatchObject({ type: 'audio', ref: expect.not.stringMatching(/^old$/) })
    expect(await dexieStorage.getEntryAi(added.id)).toMatchObject({ entryId: added.id, category: 'new' })
    expect(await dexieStorage.listTags()).toEqual(expect.arrayContaining([expect.objectContaining(existing)]))
    expect(await db.syncOutbox.count()).toBe(3)
  })

  it('AI 写入失败，整批新增记录、分类、标签及同步队列回滚，只清理本次新媒体', async () => {
    const parsed = await backup()
    vi.spyOn(dexieStorage, 'saveEntryAi').mockRejectedValue(new Error('write failed'))
    await expect(restoreBackup(parsed)).rejects.toThrow('write failed')
    expect(await dexieStorage.listEntries()).toEqual([expect.objectContaining(original)])
    expect(await dexieStorage.listCategories()).toEqual([])
    expect(await dexieStorage.listTags()).toEqual([expect.objectContaining(existing)])
    expect(await db.syncOutbox.count()).toBe(0)
    expect(dexieStorage.deleteMedia).toHaveBeenCalledExactlyOnceWith(vi.mocked(dexieStorage.saveMedia).mock.calls[0][0])
  })
})
