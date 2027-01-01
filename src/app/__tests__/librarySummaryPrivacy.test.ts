// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '@/data/db'
import { di } from '@/app/di'
import { useUiStore as store } from '@/app/store'
import { accountSlots } from '@/app/accountSlots'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { pull, stopSync } from '@/app/syncEngine'
import { pullChanges, pushChanges } from '@/adapters/syncHttp'
import * as cache from '@/adapters/summaryCache'
import { scopeRange } from '@/domain/dateRange'
import type { Aggregate, AggregateScopeType, Entry } from '@/domain/types'
import type { SyncChange } from '@/domain/sync'

vi.mock('@/app/di', async () => ({
  di: { storage: (await import('@/adapters/dexieStorage')).dexieStorage, llm: { aggregate: vi.fn() } },
}))
vi.mock('@/app/recordingRecovery', () => ({ recoverInterruptedRecordings: vi.fn() }))
vi.mock('@/data/seed', async () => ({
  seedEntries: [], seedEntryAi: [], seedCategories: [], seedTags: [], seedAggregates: [], seedReminders: [],
  seedSettings: { ...(await import('@/data/defaultSettings')).seedSettings, language: 'zh' },
}))
vi.mock('@/adapters/syncHttp', () => ({
  pullChanges: vi.fn(), pushChanges: vi.fn(), uploadMedia: vi.fn(), downloadMedia: vi.fn(), getSyncStatus: vi.fn(),
}))

const owner = 'audit-summary'
const previousOwner = getCurrentOwner()
const previousLang = getCurrentLang()
const rehydrate = accountSlots.storeRehydrate
const get = store.getState
const createdAt = '2025-05-12T04:00:00.000Z'
const marker = '仅在撤回来源中出现-9f37'
const source: Entry = {
  id: 'source', ownerId: owner, createdAt, updatedAt: createdAt, status: 'ready',
  favoriteAt: createdAt, projects: ['展览'], parts: [{ type: 'text', content: marker }],
}
// 同日仍有普通笔记，防止“整天没有记录”掩盖旧摘要泄露。
const sibling: Entry = {
  id: 'sibling', ownerId: owner, createdAt, updatedAt: createdAt, status: 'ready',
  parts: [{ type: 'text', content: '普通记录保留' }],
}
const other: Entry = { ...sibling, id: 'other', createdAt: '2025-01-10T04:00:00.000Z' }
const scopes = ['day', 'week', 'month'] as const
const levels = [1, 2, 3, 4, 5]
const range = (type: AggregateScopeType) => scopeRange(type, new Date(createdAt))
const digest = (type: AggregateScopeType): Aggregate => ({
  id: 'digest-' + type, ownerId: owner, scope: { type, range: range(type) },
  entryIds: [source.id, sibling.id], summary: '摘要 ' + marker, highlights: ['要点 ' + marker],
  stale: false, detailLevel: 3, createdAt, modelUsed: 'fixture',
})
const unrelated: Aggregate = {
  ...digest('day'), id: 'unrelated', scope: { type: 'day', range: scopeRange('day', new Date(other.createdAt)) },
  entryIds: [other.id], summary: '另一日的摘要保留', highlights: [],
}

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('禁止网络请求')))
  stopSync()
  setCurrentOwner(owner)
  localStorage.clear()
  store.setState({
    ...store.getInitialState(), hydrated: true, online: false, entries: [source, sibling, other],
    archiveStaleMemories: async () => 0,
  }, true)
  await db.open()
  await di.storage.listEntries()
  await db.entries.bulkPut(get().entries)
})

afterEach(async () => {
  stopSync()
  accountSlots.storeRehydrate = rehydrate
  setCurrentOwner(previousOwner)
  setCurrentLang(previousLang)
  store.setState(store.getInitialState(), true)
  localStorage.clear()
  await db.delete() // fake-indexeddb
  expect.soft(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

async function primeDigests() {
  const aggregates = [...scopes.map(digest), unrelated]
  await db.aggregates.bulkPut(aggregates)
  store.setState({ aggregates })
  for (const ag of aggregates) {
    for (const level of levels) {
      cache.set(ag.scope.type, ag.scope.range, level, {
        content: ag.summary, highlights: ag.highlights, entryCount: ag.entryIds.length,
        generatedAt: new Date().toISOString(), detailLevel: level,
      })
      expect(cache.get(ag.scope.type, ag.scope.range, level)?.content).toBe(ag.summary)
    }
  }
}

// 旧摘要即便标记 stale 也能作为回退卡展示。正文和 highlights 都须撤回。
async function expectWithdrawn() {
  expect(get().entries.map(e => e.id).sort()).toEqual(['other', 'sibling'])
  expect(get().startFocusChat([source.id])).toBe(false)
  const persisted = await di.storage.listAggregates()
  for (const rows of [get().aggregates, persisted]) {
    expect(JSON.stringify(rows)).not.toContain(marker)
    expect(rows.find(ag => ag.id === unrelated.id)).toEqual(unrelated)
  }
  for (const type of scopes) {
    for (const level of levels) expect(cache.get(type, range(type), level)).toBeNull()
  }
  expect(cache.get('day', unrelated.scope.range, 3)?.content).toBe(unrelated.summary)
}

describe('摘要来源撤回', () => {
  it.each(['private', 'trash'])('本地 %s 后立即清理内存、持久摘要和 15 个缓存，重载后仍不可见', async mode => {
    await primeDigests()
    if (mode === 'private') expect(await get().moveToPrivate(source.id)).toBe(true)
    else await get().trashEntry(source.id)
    await expectWithdrawn()
    await get().rehydrate()
    await expectWithdrawn()
  })

  it.each(['private', 'trash', 'tombstone'])('远端 %s 后同步撤回摘要，即使正文和媒体完全未变', async mode => {
    await primeDigests()
    // 软删发生在本次同步，避免历史时间戳触发 30 天过期清理。
    const changedAt = new Date().toISOString()
    const entry = { ...source, updatedAt: changedAt,
      ...(mode === 'private' ? { privateAt: changedAt } : { deletedAt: changedAt }) }
    const change: SyncChange = {
      kind: 'entry', id: source.id, seq: 1, updatedAt: changedAt,
      ...(mode === 'tombstone' ? { deletedAt: changedAt } : { payload: { entry, ai: null } }),
    }
    vi.mocked(pullChanges).mockResolvedValueOnce({ changes: [change], cursor: 1, hasMore: false })
    // pull 触发的 rehydrate 异步运行。等待真实回调完成，不用定时器猜测时序。
    let refreshed: Promise<void> | undefined
    accountSlots.storeRehydrate = () => (refreshed = rehydrate!())
    try {
      await pull()
    } finally {
      await refreshed
    }
    expect(refreshed).toBeDefined()
    expect(pushChanges).not.toHaveBeenCalled()
    await expectWithdrawn()
    expect(await db.syncOutbox.count()).toBe(0)
  })
})

describe('摘要请求执行期间的修改', () => {
  it.each(['favorite', 'project', 'private', 'trash'])('%s 只在来源不可见时丢弃本次结果', async mode => {
    const pending = digest('day')
    // 在模型请求和返回之间完成写事务，确定性制造并发顺序。
    vi.mocked(di.llm.aggregate).mockImplementationOnce(async () => {
      if (mode === 'favorite') await get().setFavorite(source.id, false)
      if (mode === 'project') await get().editProject({ type: 'rename', name: '展览', to: '摄影展' })
      if (mode === 'private') await get().moveToPrivate(source.id)
      if (mode === 'trash') await get().trashEntry(source.id)
      return pending
    })
    await get().recomputeAggregate('day', range('day'), 3)
    expect(di.llm.aggregate).toHaveBeenCalledTimes(1)
    expect(get().recalculating['day:' + range('day')]).toBe(false)
    const stored = await di.storage.getAggregate('day', range('day'))
    const live = get().aggregates.find(a => a.id === pending.id)
    if (mode === 'private' || mode === 'trash') {
      expect(get().entries.some(e => e.id === source.id)).toBe(false)
      expect(stored).toBeUndefined()
      expect(live).toBeUndefined()
    } else {
      expect(stored?.summary).toBe(pending.summary)
      expect(live?.summary).toBe(pending.summary)
      const saved = await di.storage.getEntry(source.id)
      if (mode === 'favorite') expect(saved?.favoriteAt).toBeUndefined()
      else expect(saved?.projects).toEqual(['摄影展'])
    }
  })
})
