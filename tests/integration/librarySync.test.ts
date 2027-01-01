// @vitest-environment jsdom
// 从前端根目录运行，需已安装 server/node_modules。
// A 用 Hono.request 模拟另一台设备。B 走实际 store → Dexie → outbox → flush/pull。
// 两端只用内存数据。所有版本裁决都交给实际服务端路由。
import 'fake-indexeddb/auto'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Entry, EntryAi } from '@/domain/types'
import type { EntryPayload, SyncChange } from '@/domain/sync'
import { projectsOf } from '@/domain/library'
import { db } from '@/data/db'
import { dexieStorage as storage } from '@/adapters/dexieStorage'
import { pushChanges, pullChanges } from '@/adapters/syncHttp'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { accountSlots } from '@/app/accountSlots'
import { useUiStore as store } from '@/app/store'
import { flush, pull, stopSync } from '@/app/syncEngine'
import sync from '../../server/src/routes/sync'

const getDb = vi.hoisted(() => vi.fn())
vi.mock('../../server/src/db/index.js', () => ({ getDb }))
vi.mock('../../server/src/lib/quota.js', () => ({ getAccount: () => ({ plan: 'free' }) }))
vi.mock('@/app/di', async () => ({ di: { storage: (await import('@/adapters/dexieStorage')).dexieStorage } }))
vi.mock('@/data/seed', () => ({
  seedEntries: [], seedEntryAi: [], seedCategories: [], seedTags: [], seedAggregates: [], seedReminders: [],
}))
vi.mock('@/adapters/syncHttp', () => ({
  pushChanges: vi.fn(), pullChanges: vi.fn(), downloadMedia: vi.fn(), uploadMedia: vi.fn(), getSyncStatus: vi.fn(),
}))

const serverRequire = createRequire(process.cwd() + '/server/package.json')
const Database = serverRequire('better-sqlite3')
const app: typeof sync = new (serverRequire('hono').Hono)()
const owner = 'audit-library-sync'
const previousOwner = getCurrentOwner()
const rehydrate = accountSlots.storeRehydrate
const original = '2025-01-10T09:00:00.000Z'
const changed = '2025-01-10T10:00:00.000Z'
const later = '2025-01-10T11:00:00.000Z'
const get = store.getState
app.use('*', async (c, next) => { c.set('userId', owner); await next() })
app.route('/api/sync', sync)

function note(id: string, patch: Partial<Entry> = {}): Entry {
  return {
    id, ownerId: owner, createdAt: original, updatedAt: original, status: 'ready',
    aiId: 'ai-' + id, title: '笔记 ' + id, parts: [{ type: 'text', content: '原文标记-' + id }],
    ...patch,
  }
}

function remote(entry: Entry, baseUpdatedAt?: string): SyncChange {
  const ai: EntryAi = {
    id: entry.aiId!, entryId: entry.id, category: 'reading', tags: [], facets: {},
    createdAt: original, modelUsed: 'fixture', version: 1,
  }
  return { kind: 'entry', id: entry.id, updatedAt: entry.updatedAt, payload: { entry, ai, baseUpdatedAt } }
}

async function post(changes: SyncChange[], endpoint = 'push-guarded'): ReturnType<typeof pushChanges> {
  const res = await app.request('/api/sync/' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes }),
  })
  expect(res.status).toBe(200)
  return res.json()
}

async function page(since = 0, limit = 200): ReturnType<typeof pullChanges> {
  const res = await app.request('/api/sync/pull?since=' + since + '&limit=' + limit)
  expect(res.status).toBe(200)
  return res.json()
}

async function cloud(id: string) {
  const row = (await page()).changes.find(c => c.kind === 'entry' && c.id === id)
  expect(row?.payload, '云端缺少笔记 ' + id).toBeDefined()
  return row!.payload as EntryPayload
}

async function seed(...entries: Entry[]) {
  expect(await post(entries.map(e => remote(e)))).toEqual({ applied: entries.length, rejected: [] })
  await pull()
  const local = await storage.listEntries()
  expect(local).toHaveLength(entries.length)
  const aiByEntry = Object.fromEntries(await Promise.all(local.map(async e => [e.id, await storage.getEntryAi(e.id)])))
  store.setState({ entries: local, aiByEntry, hydrated: true })
  expect(await db.syncOutbox.count()).toBe(0)
}

async function changeOnA(old: Entry, patch: Partial<Entry>) {
  const next = { ...old, ...patch, updatedAt: changed }
  expect(await post([remote(next, old.updatedAt)])).toEqual({ applied: 1, rejected: [] })
  return next
}

// 冲突后的 pull 可能产生一次补写。再跑一轮以检查最终云端、重放和队列状态。
async function syncTwice() {
  for (let round = 0; round < 2; round++) {
    await flush()
    await pull()
  }
  expect(await db.syncOutbox.count()).toBe(0)
}

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('禁止网络请求')))
  stopSync()
  // 此处直接核对持久层，关闭异步 UI 重载，防止读写越过测试边界。
  accountSlots.storeRehydrate = null
  setCurrentOwner(owner)
  store.setState(store.getInitialState(), true)
  await db.open()
  await storage.listEntries()
  const sqlite = new Database(':memory:')
  sqlite.exec(`CREATE TABLE sync_rows (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,
    kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT, updated_at TEXT NOT NULL,
    deleted_at TEXT, UNIQUE (user_id, kind, id)
  )`)
  getDb.mockReturnValue(sqlite)
  vi.mocked(pushChanges).mockImplementation(changes => post(changes))
  vi.mocked(pullChanges).mockImplementation((since, limit) => page(since, limit))
})

afterEach(async () => {
  stopSync()
  accountSlots.storeRehydrate = rehydrate
  setCurrentOwner(previousOwner)
  store.setState(store.getInitialState(), true)
  getDb()?.close()
  getDb.mockReset()
  await db.delete() // fake-indexeddb，仅当前测试进程
  expect.soft(fetch).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('跨设备分类与私密保护', () => {
  it('无并发时单改分类能正常同步，并保留原收藏及项目', async () => {
    const e = note('a', { favoriteAt: original, projects: ['甲', '乙'] })
    await seed(e)
    await get().updateEntryAi(e.id, { category: 'travel' })
    await syncTwice()
    const row = await cloud(e.id)
    expect(row.ai?.category).toBe('travel')
    expect(row.entry).toMatchObject({ favoriteAt: original, projects: ['甲', '乙'] })
  })

  it('A 收藏、加入项目并转私密后，B 的旧分类写入不能把笔记重新公开', async () => {
    const e = note('a')
    await seed(e)
    const protection = { privateAt: changed, favoriteAt: changed, projects: ['论文'] }
    await changeOnA(e, protection)
    await get().updateEntryAi(e.id, { category: 'travel' })
    await syncTwice()
    const sent = vi.mocked(pushChanges).mock.calls.flatMap(([rows]) => rows).find(c => c.id === e.id)
    expect(sent?.payload).toMatchObject({ baseUpdatedAt: original, ai: { category: 'travel' } })
    expect((await cloud(e.id)).entry).toMatchObject(protection)
    expect(await storage.getEntry(e.id)).toMatchObject(protection)
    expect(await storage.listEntries()).toEqual([])
    expect(await storage.listDrafts()).toEqual([])
  })

  it.each(['push', 'push-guarded'])('%s 拦截无基准的旧快照，仍允许有基准的主动移出私密', async endpoint => {
    const e = note('a')
    await seed(e)
    const hidden = await changeOnA(e, { privateAt: changed, favoriteAt: changed, projects: ['论文'] })
    const legacy = { ...remote(e), updatedAt: later }
    expect((await post([legacy], endpoint)).rejected).toEqual([{ kind: 'entry', id: e.id }])
    expect((await cloud(e.id)).entry).toMatchObject(hidden)
    const restored = { ...hidden, privateAt: undefined, updatedAt: later }
    expect((await post([remote(restored, changed)], endpoint)).applied).toBe(1)
    expect((await cloud(e.id)).entry.privateAt).toBeUndefined()
  })

  it.each([{ favoriteAt: changed }, { projects: ['论文'] }])('普通记录只有 %j 发生变化时也受旧端写入保护', async patch => {
    const e = note('public')
    await seed(e)
    await changeOnA(e, patch)
    const legacy = { ...remote(e), updatedAt: later }
    expect((await post([legacy], 'push')).applied).toBe(0)
    expect((await cloud(e.id)).entry).toMatchObject(patch)
  })
})

describe('冲突恢复与多条目项目', () => {
  it('A 改标题并转私密，B 离线收藏，旧正文不能复制到普通草稿或上传', async () => {
    const e = note('withdrawn')
    await seed(e)
    await changeOnA(e, { title: '新标题', privateAt: changed })
    await get().setFavorite(e.id, true)
    await flush()
    await pull()
    expect(await storage.getEntry(e.id)).toMatchObject({ privateAt: changed, title: '新标题' })
    expect(await storage.listEntries()).toEqual([])
    expect.soft(await storage.listDrafts()).toEqual([])
    expect.soft((await db.syncOutbox.toArray()).filter(r => r.kind === 'draft')).toEqual([])
    expect(await db.entries.where('ownerId').equals(owner).count()).toBe(1)
    await flush()
    expect((await page()).changes.filter(c => c.kind === 'draft')).toEqual([])
    expect((await cloud(e.id)).entry.privateAt).toBe(changed)
  })

  it.each(['A', 'B'])('%s 转私密且两端都改了正文，保留两份原文，均不得进入普通记录或草稿', async side => {
    const e = note('edited')
    await seed(e)
    const aParts: Entry['parts'] = [{ type: 'text', content: 'A 的新稿' }]
    const bParts: Entry['parts'] = [{ type: 'text', content: 'B 的新稿' }]
    await changeOnA(e, { parts: aParts, privateAt: side === 'A' ? changed : undefined })
    await get().updateEntry(e.id, { parts: bParts })
    // 正文后紧接一次收藏，合并队列后仍须按真实正文冲突恢复。
    await get().setFavorite(e.id, true)
    if (side === 'B') expect(await get().moveToPrivate(e.id)).toBe(true)
    await syncTwice()
    expect(await storage.listEntries()).toEqual([])
    expect(await storage.listDrafts()).toEqual([])
    const local = await db.entries.where('ownerId').equals(owner).toArray()
    const rows = (await page()).changes
    expect(rows.some(row => row.kind === 'draft')).toBe(false)
    const synced = rows.filter(row => row.kind === 'entry').map(row => (row.payload as EntryPayload).entry)
    for (const copies of [local, synced]) {
      expect(copies).toHaveLength(2)
      expect(copies.every(c => !!c.privateAt && !c.deletedAt)).toBe(true)
      expect(copies.map(c => c.parts)).toEqual(expect.arrayContaining([aParts, bParts]))
    }
  })

  it('B 有真正的普通正文编辑冲突时，保留待恢复的本地原文', async () => {
    const e = note('ordinary')
    await seed(e)
    await changeOnA(e, { title: 'A 的标题' })
    const parts: Entry['parts'] = [{ type: 'text', content: 'B 未同步的正文' }]
    await get().updateEntry(e.id, { parts })
    await flush()
    await pull()
    expect(await storage.getEntry(e.id)).toMatchObject({ title: 'A 的标题' })
    expect(await storage.listDrafts()).toMatchObject([{ parts }])
  })

  it('A 只收藏第二条，B 重命名两条成员，收敛后不得拆成新旧两个项目', async () => {
    const a = note('a', { projects: ['Old'] })
    const b = note('b', { projects: ['Old', '旁支'] })
    await seed(a, b)
    await changeOnA(b, { favoriteAt: changed })
    await get().editProject({ type: 'rename', name: 'Old', to: 'New' })
    expect(get().entries.filter(e => e.projects?.includes('New'))).toHaveLength(2)
    await syncTwice()
    const local = await storage.listEntries()
    const server = await Promise.all([cloud('a'), cloud('b')])
    for (const rows of [local, server.map(row => row.entry)]) {
      const groups = projectsOf(rows)
      expect(groups.find(g => g.name === 'New')?.entries.map(e => e.id).sort()).toEqual(['a', 'b'])
      expect(groups.some(g => g.name === 'Old')).toBe(false)
      expect(rows.find(e => e.id === 'b')?.projects).toContain('旁支')
      expect(rows.find(e => e.id === 'b')?.favoriteAt).toBe(changed)
    }
    expect(server.map(row => row.ai?.category)).toEqual(['reading', 'reading'])
    expect(await storage.listDrafts()).toEqual([])
  })

  it('项目改名遇到另一端新增项目和正文修改，只重放本次成员变化', async () => {
    const a = note('a', { projects: ['旧名'] })
    const b = note('b', { projects: ['旧名', '要移除'] })
    await seed(a, b)
    const parts: Entry['parts'] = [{ type: 'text', content: 'A 刚修订的正文' }]
    await changeOnA(b, { projects: ['旧名', 'A 新增'], parts })
    await get().editProject({ type: 'rename', name: '旧名', to: '新名' })
    await syncTwice()
    for (const entry of [await storage.getEntry(b.id), (await cloud(b.id)).entry]) {
      expect(entry?.parts).toEqual(parts)
      expect(entry?.projects?.slice().sort()).toEqual(['A 新增', '新名'].sort())
    }
    expect((await cloud(a.id)).entry.projects).toEqual(['新名'])
    expect(await storage.listDrafts()).toEqual([])
  })
})

describe('连续离线冲突', () => {
  it('首次正文写入被拒之后再收藏，第二次冲突仍须保留原编辑', async () => {
    const e = note('double')
    await seed(e)
    await changeOnA(e, { title: 'A 的标题' })
    const parts: Entry['parts'] = [{ type: 'text', content: 'B 的离线修改' }]
    await get().updateEntry(e.id, { parts })
    await flush()
    await get().setFavorite(e.id, true)
    await syncTwice()
    expect(await storage.listDrafts()).toMatchObject([{ parts }])
    expect((await cloud(e.id)).entry).toMatchObject({ title: 'A 的标题', favoriteAt: expect.any(String) })
  })

  it('A 软删除时 B 转入私密，回收站不可见，恢复也只能进入私密', async () => {
    const e = note('trash-v-private')
    await seed(e)
    const deletedAt = new Date().toISOString()
    await changeOnA(e, { deletedAt })
    await get().moveToPrivate(e.id)
    await syncTwice()
    expect((await cloud(e.id)).entry).toMatchObject({ deletedAt, privateAt: expect.any(String) })
    expect(await storage.listTrashed()).toHaveLength(0)
    expect(await storage.listEntries()).toHaveLength(0)
    await storage.recoverEntry(e.id)
    expect(await storage.listEntries()).toHaveLength(0)
    expect(await storage.listPrivateEntries()).toMatchObject([{ id: e.id }])
  })

  it('只改收藏不能用本地旧分析覆盖云端对同一正文的重新分类', async () => {
    const e = note('preserve-ai')
    await seed(e)
    const newer = remote(e, original)
    newer.updatedAt = changed
    const payload = newer.payload as EntryPayload
    payload.ai = { ...payload.ai!, version: 2, createdAt: changed, category: 'writing', manualFields: ['category'] }
    expect((await post([newer])).applied).toBe(1)
    await get().setFavorite(e.id, true)
    await syncTwice()
    const winner = await cloud(e.id)
    expect(winner.ai).toMatchObject({ version: 2, category: 'writing' })
    expect(winner.entry.favoriteAt).toBeTruthy()
    expect(await storage.getEntryAi(e.id)).toMatchObject({ version: 2, category: 'writing' })
  })
})
