import { libraryFields } from '@/domain/library'
import { clearReviewHistory } from './reviewHistory'
import { clearEntryPlayback, prunePlayback } from './playbackProgress'
import { linkedTo, reminderSources } from '@/domain/reminders'
import Dexie from 'dexie'
import { db } from '@/data/db'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import {
  deleteMedia, detachAccountMedia, getMedia, indexLegacyMedia, legacyDraftKey, saveMedia, transferMedia,
} from './ownerMedia'
import { enqueue } from '@/app/syncOutbox'
import { collectUnusedMedia, mediaRefs, stageMediaCleanup } from '@/app/syncMediaCleanup'
import { getPresetCategory } from '@/domain/categoryCatalog'
import { vaultKey } from '@/app/privateVault'
import { TRASH_RETENTION_MS } from '@/domain/sync'
import type { StoragePort } from '@/ports'
import type { Aggregate, AggregateScopeType, Conversation, Draft, Entry, Memory, Reminder } from '@/domain/types'

// D9: 生产环境不再自动灌 seed 数据——首装看到 12 条测试记录像数据泄露。
// DEV 环境保留自动 seed 方便开发（import.meta.env.DEV 在 prod build 为 false，整块被
// tree-shake）；生产环境空库，用户可在 onboarding/settings 主动调 importSampleData() 导入。
// seedSettings 仍作 getSettings 默认形状兜底（默认配置，非样例数据）。
//
// seed 数据（~12KB 样例）全部改动态导入：仅 DEV 灌库 / importSampleData / getSettings 兜底
// 三处用到，不让样例数据静态进本模块依赖图。DEV 分支的 import 放在分支内部——
// prod build 下 `if (false)` 死码消除连同动态 import 一起移除。
//
// 账号分区：seed 行的 ownerId 在 seed.ts 里默认 'local'，但落库时一律改盖 getCurrentOwner()——
// 这样 DEV 首启或 onboarding 导入示例数据时，数据归属当前使用者（local 或已登录网络账号），
// 不会出现「网络账号登录后看到空库 + 一份孤立的 local 种子数据」。
let seeded = false

// 把 seed 行的 ownerId 改盖为当前 owner（落库前调用）。seed.ts 标 'local' 只是默认字面量。
function stampOwner<T extends { ownerId?: string }>(row: T): T {
  return { ...row, ownerId: getCurrentOwner() }
}

async function ensureSeeded(): Promise<void> {
  if (seeded) return
  if (import.meta.env.DEV) {
    // DEV only：空库时灌完整原型数据集，方便开发调试（生产 build 此块被 tree-shake 掉）。
    const { seedAggregates, seedCategories, seedEntries, seedEntryAi, seedReminders, seedTags } = await import('@/data/seed')
    const entriesEmpty = (await db.entries.count()) === 0
    if (entriesEmpty) {
      await db.entries.bulkPut(seedEntries.map(stampOwner))
      await db.categoriesScoped.bulkPut(seedCategories.map(stampOwner))
      await db.tagsScoped.bulkPut(seedTags.map(stampOwner))
      await db.entryAi.bulkPut(seedEntryAi)
    } else {
      // 存量库（用户在过往阶段存过真实条目）：补灌 categories/tags/entryAi（若缺）。
      // 仅补当前 owner 缺的——避免给已登录网络账号灌入别人的种子类别。
      const owner = getCurrentOwner()
      const cats = await db.categoriesScoped.where('ownerId').equals(owner).toArray()
      if (cats.length === 0) await db.categoriesScoped.bulkPut(seedCategories.map(stampOwner))
      const tags = await db.tagsScoped.where('ownerId').equals(owner).toArray()
      if (tags.length === 0) await db.tagsScoped.bulkPut(seedTags.map(stampOwner))
      if ((await db.entryAi.count()) === 0) await db.entryAi.bulkPut(seedEntryAi)
    }
    // aggregates/reminders 也按 owner 过滤（与上 categories/tags 一致）：owner A 已有数据时，
    // 新切的 owner B 仍能拿到自己那份种子，不因全局 count>0 而跳过。
    const owner = getCurrentOwner()
    if ((await db.aggregates.where('ownerId').equals(owner).count()) === 0)
      await db.aggregates.bulkPut(seedAggregates.map(stampOwner))
    if ((await db.reminders.where('ownerId').equals(owner).count()) === 0)
      await db.reminders.bulkPut(seedReminders.map(stampOwner))
  }
  seeded = true
}

// D9: 主动导入示例数据（onboarding 首启引导 / settings 数据管理按钮调用）。
// 写入完整原型集（条目 + AI + 类别/标签/聚合/提醒）。幂等：已存在的行被覆盖（同主键 put）。
// 落库时 ownerId 改盖为当前 owner——导入即归属当前使用者。
// 调用后需 rehydrate store 才能刷新 UI（store.rehydrate 重读 Dexie）。
export async function importSampleData(): Promise<void> {
  const { seedAggregates, seedCategories, seedEntries, seedEntryAi, seedReminders, seedTags } = await import('@/data/seed')
  await db.entries.bulkPut(seedEntries.map(stampOwner))
  await db.categoriesScoped.bulkPut(seedCategories.map(stampOwner))
  await db.tagsScoped.bulkPut(seedTags.map(stampOwner))
  await db.entryAi.bulkPut(seedEntryAi)
  await db.aggregates.bulkPut(seedAggregates.map(stampOwner))
  await db.reminders.bulkPut(seedReminders.map(stampOwner))
  seeded = true
}

async function deleteSyncedEntry(owner: string, id: string, expected?: Pick<Entry, 'deletedAt' | 'updatedAt'>,
  cutoff?: number): Promise<Entry | undefined> {
  return db.transaction('rw', [db.entries, db.entryAi, db.reminders, db.syncOutbox, db.syncState], async () => {
    const entry = await db.entries.get(id)
    if (!entry || entry.ownerId !== owner) return
    if (expected && (expected.deletedAt !== entry.deletedAt || expected.updatedAt !== entry.updatedAt)) {
      throw new Error('Entry changed')
    }
    if (cutoff !== undefined && (owner !== 'local' || !entry.deletedAt || !(Date.parse(entry.deletedAt) < cutoff))) return
    const reminders = await db.reminders.where('ownerId').equals(owner).filter(r => linkedTo(r, id)).toArray()
    const pending = await db.syncOutbox.where('[ownerId+kind+id]').equals([owner, 'entry', id]).first()
    await stageMediaCleanup(owner, mediaRefs(entry.parts))
    await db.entries.delete(id)
    await db.entryAi.where('entryId').equals(id).delete()
    await db.reminders.bulkDelete(reminders.map(r => r.id))
    // Never send child tombstones separately: a rejected parent must leave
    // its reminders and original media intact, even across a batch boundary.
    for (const r of reminders) await db.syncOutbox.where('[ownerId+kind+id]').equals([owner, 'reminder', r.id]).delete()
    if (owner === 'local') {
      if (pending?.seq !== undefined) await db.syncOutbox.delete(pending.seq)
    } else {
      await enqueue(owner, 'entry', id, { tombstone: true, removal: {
        deleteMode: 'permanent', trashedAt: entry.deletedAt ?? entry.updatedAt, expectedUpdatedAt: entry.updatedAt,
        baseUpdatedAt: entry.deletedAt ? pending?.baseUpdatedAt : (pending?.baseUpdatedAt ?? entry.updatedAt),
      } })
    }
    return entry
  })
}

async function recoverableLegacyDrafts() {
  const rows = await db.table<Omit<Draft, 'id'> & { id: string | number }, string | number>('drafts').toArray()
  const recovery = []
  for (const row of rows) {
    if (row.ownerId || !Array.isArray(row.parts) || !row.parts.length || !row.parts.every((part) => part && (
      (part.type === 'text' && typeof part.content === 'string') ||
      ((part.type === 'audio' || part.type === 'video') && typeof part.ref === 'string')
    ))) continue
    if (!await db.syncState.get(legacyDraftKey(row.id))) recovery.push(row)
  }
  return recovery
}

export const dexieStorage: StoragePort = {
  async noteTransaction(work) {
    const revision = getOwnerRevision()
    const check = () => {
      if (getOwnerRevision() !== revision) throw new DOMException('Account changed', 'AbortError')
    }
    await ensureSeeded()
    await indexLegacyMedia()
    check()
    const owner = getCurrentOwner()
    const result = await db.transaction('rw', [
      db.entries, db.entryAi, db.categoriesScoped, db.aggregates, db.conversations, db.reminders, db.syncOutbox, db.embeddings, db.syncState,
    ], async () => {
      check()
      const result = await work()
      check()
      return result
    })
    if (owner === 'local') await collectUnusedMedia(owner, dexieStorage)
    return result
  },
  async invalidateEmbedding(entryId) {
    const owner = getCurrentOwner()
    await db.transaction('rw', db.embeddings, async () => {
      if ((await db.embeddings.get(entryId))?.ownerId === owner) await db.embeddings.delete(entryId)
    })
  },
  async removeManualAnalysis(entryId, id) {
    const owner = getCurrentOwner()
    await db.transaction('rw', db.entries, db.entryAi, db.syncOutbox, async () => {
      const ai = await db.entryAi.get(id)
      const entry = await db.entries.get(entryId)
      if (ai?.entryId !== entryId || ai.modelUsed !== 'manual' ||
          entry?.ownerId !== owner) throw new Error('Analysis unavailable')
      await db.entryAi.delete(id)
      await enqueue(owner, 'entry', entryId, { baseUpdatedAt: entry.updatedAt })
    })
  },
  async removeUnusedCategory(slug, label, createdAt) {
    const owner = getCurrentOwner()
    return db.transaction('rw', [db.entries, db.entryAi, db.categoriesScoped, db.syncOutbox, db.syncState], async () => {
      const row = await db.categoriesScoped.get([owner, slug])
      if (!row || row.label !== label || row.createdAt !== createdAt ||
          row.aliases.length || row.usageCount || row.accent) return false
      // Keep a category once it may be in use on another device.
      if (owner !== 'local' && !await db.syncOutbox.where('[ownerId+kind+id]').equals([owner, 'category', slug]).count()) return false
      // Include the trash. Ignore superseded historical analyses.
      const ids = await db.entries.where('ownerId').equals(owner).primaryKeys()
      const matches = await db.entryAi.where('entryId').anyOf(ids).filter(ai => ai.category === slug).toArray()
      for (const id of new Set(matches.map(ai => ai.entryId))) {
        if ((await dexieStorage.getEntryAi(id))?.category === slug) return false
      }
      if (owner !== getCurrentOwner()) return false
      await dexieStorage.deleteCategory(slug)
      return true
    })
  },
  async getAnalysisVersion(entryId, id) {
    const owner = getCurrentOwner()
    return db.transaction('r', db.entries, db.entryAi, async () => {
      const ai = await db.entryAi.get(id)
      if (ai?.entryId === entryId && (await db.entries.get(entryId))?.ownerId === owner) return ai
      return undefined
    })
  },
  async listEntries() {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const all = await db.entries.where('ownerId').equals(owner).toArray()
    // Wave 4: trashed entries (deletedAt set) and private entries (privateAt set) stay out of the main feed.
    const active = all.filter((e) => !e.deletedAt && !e.privateAt)
    // 跨 +08:00 / Z ISO 必须用时序比较，字符串序非时序（见 D4）。
    return active.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  },
  async listPrivateEntries() {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const all = await db.entries.where('ownerId').equals(owner).toArray()
    const items = all.filter((e) => !e.deletedAt && !!e.privateAt)
    return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  },
  async countPrivateEntries() {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const all = await db.entries.where('ownerId').equals(owner).toArray()
    return all.filter((e) => !e.deletedAt && !!e.privateAt).length
  },
  async setEntryPrivate(id: string, isPrivate: boolean) {
    const owner = getCurrentOwner()
    const saved = await db.transaction('rw', [db.entries, db.embeddings, db.syncOutbox, db.aggregates], async () => {
      const e = await db.entries.get(id)
      if (!e || e.ownerId !== owner || e.deletedAt) return undefined
      if (Boolean(e.privateAt) === isPrivate) return e
      const updatedAt = new Date(Math.max(Date.now(), (Date.parse(e.updatedAt) || 0) + 1)).toISOString()
      const next: Entry = { ...e, updatedAt, privateAt: isPrivate ? updatedAt : undefined }
      if (isPrivate && next.status === 'processing' && next.parts.some(p => p.type === 'audio' && p.meeting)) {
        next.status = 'failed'
        next.processError = undefined
      }
      await db.entries.put(next)
      if (isPrivate) {
        await db.aggregates.where('ownerId').equals(owner).filter(a => a.entryIds.includes(id)).delete()
        const emb = await db.embeddings.get(id)
        if (emb?.ownerId === owner) await db.embeddings.delete(id)
      }
      await enqueue(owner, 'entry', id, { baseUpdatedAt: e.updatedAt })
      return next
    })
    if (saved?.privateAt) clearEntryPlayback({ ownerId: owner, entryId: id })
    return saved
  },
  async getEntry(id) {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const e = await db.entries.get(id)
    // 跨账号 id 直读防护：owner 不匹配视为不存在。
    if (!e || e.ownerId !== owner) return undefined
    return e
  },
  async saveEntry(entry, options) {
    // 强制盖章当前 owner——防调用方漏传或构造时用错 owner。
    const owner = getCurrentOwner()
    if (!Dexie.currentTransaction) await indexLegacyMedia()
    const removed = await db.transaction('rw', db.entries, db.syncOutbox, db.syncState, async () => {
      const existing = await db.entries.get(entry.id)
      if (existing && existing.ownerId !== owner) throw new Error('Entry belongs to another account')
      const kept = mediaRefs(entry.parts)
      const lost = [...mediaRefs(existing?.parts ?? [])].filter(ref => !kept.has(ref))
      await stageMediaCleanup(owner, lost)
      await db.entries.put({ ...entry, ownerId: owner })
      await enqueue(owner, 'entry', entry.id, {
        baseUpdatedAt: existing?.updatedAt,
        libraryBase: options?.libraryOnly && existing ? libraryFields(existing) : undefined,
      })
      return lost.length
    })
    if (removed && owner === 'local' && !Dexie.currentTransaction) await collectUnusedMedia(owner, dexieStorage)
  },
  async getEntryAi(entryId) {
    const owner = getCurrentOwner()
    await ensureSeeded()
    const rows = await db.transaction('r', db.entries, db.entryAi, async () => {
      if ((await db.entries.get(entryId))?.ownerId !== owner) return []
      return db.entryAi.where('entryId').equals(entryId).toArray()
    })
    if (rows.length === 0) return undefined
    // D1: 严格 > 在等版本上随机取（Dexie toArray 主键序）。改 >= + createdAt tie-break，
    // 始终返回最高版本 + 最新创建的 EntryAi。配合 openAiCompatLlm.classify 版本递增，重处理不再返过期 AI。
    return rows.reduce((a, b) => {
      if (b.version !== a.version) return b.version > a.version ? b : a
      return new Date(b.createdAt).getTime() > new Date(a.createdAt).getTime() ? b : a
    })
  },
  async saveEntryAi(ai) {
    const owner = getCurrentOwner()
    await db.transaction('rw', db.entries, db.entryAi, db.syncOutbox, async () => {
      const entry = await db.entries.get(ai.entryId)
      if (entry?.ownerId !== owner) throw new Error('Entry unavailable')
      const existing = await db.entryAi.get(ai.id)
      if (existing && existing.entryId !== ai.entryId) throw new Error('Analysis belongs to another entry')
      await db.entryAi.put(ai)
      await enqueue(owner, 'entry', ai.entryId, { baseUpdatedAt: entry.updatedAt })
    })
  },
  async listCategories() {
    await ensureSeeded()
    const owner = getCurrentOwner()
    return db.categoriesScoped.where('ownerId').equals(owner).toArray()
  },
  async listSuppressedCategorySlugs() {
    const owner = getCurrentOwner()
    const key = `suppressedCategories:${owner}`
    const row = await db.syncState.get(key)
    return Array.isArray(row?.value) ? row.value.filter((item): item is string => typeof item === 'string') : []
  },
  async saveCategory(cat) {
    const owner = getCurrentOwner()
    const suppressKey = `suppressedCategories:${owner}`
    await db.transaction('rw', db.categoriesScoped, db.syncOutbox, db.syncState, async () => {
      await db.categoriesScoped.put({ ...cat, ownerId: owner })
      await enqueue(owner, 'category', cat.slug)
      const suppressedRow = await db.syncState.get(suppressKey)
      if (Array.isArray(suppressedRow?.value) && suppressedRow.value.includes(cat.slug)) {
        const remaining = suppressedRow.value.filter((item): item is string => typeof item === 'string' && item !== cat.slug)
        if (remaining.length > 0) await db.syncState.put({ key: suppressKey, value: remaining })
        else await db.syncState.delete(suppressKey)
      }
    })
  },
  async listTags() {
    await ensureSeeded()
    const owner = getCurrentOwner()
    return db.tagsScoped.where('ownerId').equals(owner).toArray()
  },
  async saveTag(tag) {
    const owner = getCurrentOwner()
    await db.transaction('rw', db.tagsScoped, db.syncOutbox, async () => {
      await db.tagsScoped.put({ ...tag, ownerId: owner })
      await enqueue(owner, 'tag', tag.slug)
    })
  },
  async listAggregates() {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const all = await db.aggregates.where('ownerId').equals(owner).toArray()
    // Newest first — matches seed ordering and store expectations.
    return all.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  },
  async getAggregate(scope: AggregateScopeType, range: string): Promise<Aggregate | undefined> {
    await ensureSeeded()
    const owner = getCurrentOwner()
    // scope.range is a compound index — filter by type then range for an exact match.
    const rows = await db.aggregates
      .where('ownerId')
      .equals(owner)
      .toArray()
    return rows.find((r) => r.scope.type === scope && r.scope.range === range)
  },
  async saveAggregate(ag: Aggregate): Promise<void> {
    await db.aggregates.put({ ...ag, ownerId: getCurrentOwner() })
  },
  async getSettings() {
    // D2: 合并 seedSettings defaults——旧用户行缺 Wave 3 加的 aggregateDetailLevel 等字段时，
    // seed 兜底（不返 undefined 谎称类型）。row 不存在时 {...seed, ...{}} = seed。
    // settings 不分区（设备级全局），固定 key=1。
    // seedSettings 动态导入（模块系统缓存，仅首次调用触发拉取），与样例数据同 chunk 按需加载。
    const { seedSettings } = await import('@/data/seed')
    const row = await db.settings.get(1)
    return { ...seedSettings, ...row }
  },
  async saveSettings(s) {
    // Upsert the single settings row at fixed key 1 (++id never fires — explicit key).
    await db.settings.put(s, 1)
  },
  saveMedia,
  getMedia,
  deleteMedia,
  async listReminders(): Promise<Reminder[]> {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const [all, entries] = await Promise.all([
      db.reminders.where('ownerId').equals(owner).toArray(),
      db.entries.where('ownerId').equals(owner).toArray(),
    ])
    const publicIds = new Set(entries.filter(e => !e.deletedAt && !e.privateAt).map(e => e.id))
    const visible = all.filter(r => reminderSources(r).every(id => publicIds.has(id)))
    // Earliest due first — pending reminders surface to top; missed naturally fall below.
    return visible.sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime())
  },
  async getReminder(id: string): Promise<Reminder | undefined> {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const r = await db.reminders.get(id)
    if (!r || r.ownerId !== owner) return undefined
    return r
  },
  async saveReminder(r: Reminder): Promise<void> {
    const owner = getCurrentOwner()
    await db.transaction('rw', db.reminders, db.syncOutbox, async () => {
      await db.reminders.put({ ...r, ownerId: owner })
      await enqueue(owner, 'reminder', r.id)
    })
  },
  async deleteReminder(id: string): Promise<void> {
    const owner = getCurrentOwner()
    await db.transaction('rw', db.reminders, db.syncOutbox, async () => {
      const r = await db.reminders.get(id)
      // 仅删当前 owner 的——防跨账号 slug/id 误删（防御性，store 调用链已按 owner 过滤）。
      if (!r || r.ownerId !== owner) return
      await db.reminders.delete(id)
      await enqueue(owner, 'reminder', id, { tombstone: true, standalone: true })
    })
  },
  async deleteCategory(slug: string): Promise<void> {
    const owner = getCurrentOwner()
    const suppressKey = `suppressedCategories:${owner}`
    await db.transaction('rw', db.categoriesScoped, db.syncOutbox, db.syncState, async () => {
      const c = await db.categoriesScoped.get([owner, slug])
      if (!c || c.ownerId !== owner) return
      await db.categoriesScoped.delete([owner, slug])
      await enqueue(owner, 'category', slug, { tombstone: true })
      if (getPresetCategory(slug)) {
        const suppressedRow = await db.syncState.get(suppressKey)
        const list = Array.isArray(suppressedRow?.value)
          ? suppressedRow.value.filter((item): item is string => typeof item === 'string')
          : []
        if (!list.includes(slug)) {
          await db.syncState.put({ key: suppressKey, value: [...list, slug] })
        }
      }
    })
  },
  async deleteEntry(id, expected) {
    const owner = getCurrentOwner()
    await indexLegacyMedia()
    const removed = await deleteSyncedEntry(owner, id, expected)
    if (removed && owner === 'local') await collectUnusedMedia(owner, dexieStorage)
  },
  async saveDraft(d, resumedUpdatedAt) {
    const owner = getCurrentOwner()
    await indexLegacyMedia()
    const result = await db.transaction('rw', db.ownedDrafts, db.syncOutbox, db.syncState, async () => {
      const prior = await db.ownedDrafts.get([owner, d.id])
      const saved = { ...d, ownerId: owner }
      // Check the editor's snapshot inside this write transaction. A remote
      // replacement or removal must not be overwritten or scheduled for GC.
      if (resumedUpdatedAt !== undefined && prior?.updatedAt !== resumedUpdatedAt) {
        saved.id = `draft-${crypto.randomUUID()}`
        saved.createdAt = saved.updatedAt
        await db.ownedDrafts.add(saved)
        await enqueue(owner, 'draft', saved.id)
        return { saved, preserved: prior }
      }
      if (prior) {
        if (Date.parse(saved.updatedAt) <= Date.parse(prior.updatedAt)) {
          saved.updatedAt = new Date(Date.parse(prior.updatedAt) + 1).toISOString()
        }
        const kept = mediaRefs(d.parts)
        await stageMediaCleanup(owner, [...mediaRefs(prior.parts)].filter(ref => !kept.has(ref)))
      }
      await db.ownedDrafts.put(saved)
      await enqueue(owner, 'draft', saved.id, { baseUpdatedAt: prior?.updatedAt })
      return { saved }
    })
    if (owner === 'local') await collectUnusedMedia(owner, dexieStorage)
    return result
  },
  async listDrafts(): Promise<Draft[]> {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const all = await db.ownedDrafts.where('ownerId').equals(owner).toArray()
    // 最近更新在上 — 草稿视图倒序。
    return all.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
  },
  async getDraft(id: string): Promise<Draft | undefined> {
    await ensureSeeded()
    return db.ownedDrafts.get([getCurrentOwner(), id])
  },
  async deleteDraft(id, expectedUpdatedAt) {
    const owner = getCurrentOwner()
    await indexLegacyMedia()
    await db.transaction('rw', db.ownedDrafts, db.syncOutbox, db.syncState, async () => {
      const draft = await db.ownedDrafts.get([owner, id])
      if (!draft) return
      if (expectedUpdatedAt && expectedUpdatedAt !== draft.updatedAt) throw new Error('Draft changed')
      const pending = await db.syncOutbox.where('[ownerId+kind+id]').equals([owner, 'draft', id]).first()
      await stageMediaCleanup(owner, mediaRefs(draft.parts))
      await db.ownedDrafts.delete([owner, id])
      if (owner === 'local') {
        if (pending?.seq !== undefined) await db.syncOutbox.delete(pending.seq)
      } else {
        await enqueue(owner, 'draft', id, { tombstone: true, removal: {
          deleteMode: 'discard', expectedUpdatedAt: draft.updatedAt, baseUpdatedAt: pending?.baseUpdatedAt,
        } })
      }
    })
    if (owner === 'local') await collectUnusedMedia(owner, dexieStorage)
  },
  async countLegacyDrafts() {
    const revision = getOwnerRevision()
    if (getCurrentOwner() !== 'local') return 0
    const rows = await db.transaction('r', db.drafts, db.syncState, recoverableLegacyDrafts)
    return revision === getOwnerRevision() ? rows.length : 0
  },
  async recoverLegacyDrafts() {
    const revision = getOwnerRevision()
    const check = () => {
      if (getCurrentOwner() !== 'local' || getOwnerRevision() !== revision) throw new DOMException('Account changed', 'AbortError')
    }
    check()
    await indexLegacyMedia()
    return db.transaction('rw', [db.drafts, db.ownedDrafts, db.entries, db.syncState, db.syncMedia], async () => {
      check()
      const rows = await recoverableLegacyDrafts()
      const moveParts = await transferMedia(null, 'local', rows)
      for (const row of rows) {
        const id = crypto.randomUUID()
        const updatedAt = Number.isFinite(Date.parse(row.updatedAt)) ? row.updatedAt : new Date().toISOString()
        const createdAt = Number.isFinite(Date.parse(row.createdAt)) ? row.createdAt : updatedAt
        await db.ownedDrafts.add({ ...row, id, ownerId: 'local', parts: moveParts(row.parts), createdAt, updatedAt })
        await db.syncState.add({ key: legacyDraftKey(row.id), value: id })
      }
      check()
      return rows.length
    })
  },
  async listTrashed(): Promise<Entry[]> {
    await ensureSeeded()
    const owner = getCurrentOwner()
    const all = await db.entries.where('ownerId').equals(owner).toArray()
    // Trashed = deletedAt set. 最近删除在上（30 天倒计时从 deletedAt 起算）。
    // Concurrent private + trash wins both restrictions. Never reveal its
    // title in the public bin or restore it into the ordinary timeline.
    const trashed = all.filter((e) => e.deletedAt && !e.privateAt)
    return trashed.sort((a, b) => new Date(b.deletedAt!).getTime() - new Date(a.deletedAt!).getTime())
  },
  async trashEntry(id: string) {
    const owner = getCurrentOwner()
    return db.transaction('rw', db.entries, db.syncOutbox, db.aggregates, async () => {
      const e = await db.entries.get(id)
      if (!e || e.ownerId !== owner) return
      const updatedAt = new Date(Math.max(Date.now(), (Date.parse(e.updatedAt) || 0) + 1)).toISOString()
      const next = { ...e, updatedAt, deletedAt: updatedAt }
      await db.entries.put(next)
      await db.aggregates.where('ownerId').equals(owner).filter(a => a.entryIds.includes(id)).delete()
      // 软删=可恢复的更新（payload 带 deletedAt 字段），非 tombstone。
      await enqueue(owner, 'entry', id, { baseUpdatedAt: e.updatedAt })
      return next
    })
  },
  async recoverEntry(id: string) {
    const owner = getCurrentOwner()
    return db.transaction('rw', db.entries, db.syncOutbox, async () => {
      const e = await db.entries.get(id)
      if (!e || e.ownerId !== owner || !e.deletedAt) return
      const updatedAt = new Date(Math.max(Date.now(), (Date.parse(e.updatedAt) || 0) + 1)).toISOString()
      const next = { ...e, updatedAt, deletedAt: undefined }
      await db.entries.put(next)
      await enqueue(owner, 'entry', id, { baseUpdatedAt: e.updatedAt })
      return next
    })
  },
  async purgeExpired(): Promise<number> {
    // Network partitions retain the complete record until a successful pull
    // observes the server's conditional expiry, including while sync is off.
    const owner = getCurrentOwner()
    if (owner !== 'local') return 0
    await indexLegacyMedia()
    const cutoff = Date.now() - TRASH_RETENTION_MS
    const all = await db.entries.where('ownerId').equals(owner).toArray()
    const expired = all.filter((e) => e.deletedAt && new Date(e.deletedAt).getTime() < cutoff)
    let purged = 0
    for (const e of expired) {
      const removed = await deleteSyncedEntry(owner, e.id, undefined, cutoff)
      if (removed) purged++
    }
    await collectUnusedMedia(owner, dexieStorage)
    return purged
  },
  // 消息存储在会话内。异步写入在同一个事务里读取最新状态、合并所改消息。
  // 账号分区：conversations 加 ownerId，按当前 owner 过滤/盖章。
  async listConversations(): Promise<Conversation[]> {
    const owner = getCurrentOwner()
    const all = await db.conversations.where('ownerId').equals(owner).toArray()
    // 最近更新在上——单会话时仅 1 行，多会话时倒序。
    return all.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
  },
  async getConversation(id: string): Promise<Conversation | undefined> {
    const owner = getCurrentOwner()
    const c = await db.conversations.get(id)
    if (!c || c.ownerId !== owner) return undefined
    return c
  },
  async saveConversation(c: Conversation, patch?: { updateOnly: true; messageIds: string[] }): Promise<void> {
    const revision = getOwnerRevision()
    const owner = getCurrentOwner()
    if (c.ownerId && c.ownerId !== owner) throw new DOMException('Account changed', 'AbortError')
    await db.transaction('rw', db.conversations, async () => {
      const prior = await db.conversations.get(c.id)
      if (revision !== getOwnerRevision() || (prior && prior.ownerId !== owner)) {
        throw new DOMException('Account changed', 'AbortError')
      }
      if (!patch) {
        await db.conversations.put({ ...c, ownerId: owner })
        return
      }
      // Another tab may have deleted the conversation while an answer was in flight.
      if (!prior) throw new DOMException('Conversation removed', 'NotFoundError')
      if (!patch.messageIds.length) {
        if ((c.summarizedCount ?? 0) > (prior.summarizedCount ?? 0) || (prior.summarizedCount ?? 0) > prior.messages.length) {
          await db.conversations.put({ ...prior, rollingSummary: c.rollingSummary, summaryStart: c.summaryStart, summarizedCount: c.summarizedCount })
        }
        return
      }
      const changes = new Map(c.messages.filter(m => patch.messageIds.includes(m.id)).map(m => [m.id, m]))
      const messages = prior.messages.map(m => {
        const next = changes.get(m.id)
        changes.delete(m.id)
        return next ?? m
      })
      messages.push(...changes.values())
      await db.conversations.put({ ...prior, messages, updatedAt: prior.updatedAt > c.updatedAt ? prior.updatedAt : c.updatedAt })
    })
  },
  async deleteConversation(id: string): Promise<void> {
    const owner = getCurrentOwner()
    await db.transaction('rw', db.conversations, async () => {
      const c = await db.conversations.get(id)
      if (c?.ownerId === owner) await db.conversations.delete(id)
    })
  },
  // AI 记忆（2026-07-22）：用户明确记忆/偏好，classify 与 answerChat 注入 prompt。
  // 分区语义同 reminders：list 按 getCurrentOwner 过滤、save 强制盖章、delete 先 get 验 owner。
  // P-C（2026-10-03 spec §4）：opts.activeOnly=true 只返 prompt 注入集（enabled && 未归档）；
  // 缺省返回全部（设置页要展示归档组）。可选参数——StoragePort 签名同步前调用方
  // （openAiCompatLlm.loadEnabledMemoryContents）仍按无参调用，行为逐字节不变。
  async listMemories(opts?: { activeOnly?: boolean }): Promise<Memory[]> {
    const owner = getCurrentOwner()
    const all = await db.memories.where('ownerId').equals(owner).toArray()
    // 最近更新在上——prompt 注入取 enabled 按 updatedAt 倒序前 20 条。
    const sorted = all.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    return opts?.activeOnly ? sorted.filter((m) => m.enabled && !m.archivedAt) : sorted
  },
  async saveMemory(m: Memory): Promise<void> {
    const revision = getOwnerRevision()
    const owner = getCurrentOwner()
    if (m.ownerId && m.ownerId !== owner) throw new DOMException('Account changed', 'AbortError')
    await db.transaction('rw', db.memories, async () => {
      const prior = await db.memories.get(m.id)
      if (revision !== getOwnerRevision() || (prior && prior.ownerId !== owner)) {
        throw new DOMException('Account changed', 'AbortError')
      }
      await db.memories.put({ ...m, ownerId: owner })
    })
  },
  async deleteMemory(id: string): Promise<void> {
    const owner = getCurrentOwner()
    const m = await db.memories.get(id)
    // 仅删当前 owner 的——防跨账号 id 误删（防御性，store 调用链已按 owner 过滤）。
    if (!m || m.ownerId !== owner) return
    await db.memories.delete(id)
  },
  // Move only local rows, with their outbox changes in the same transaction.
  async adoptLocal(accountId: string): Promise<void> {
    const caller = getCurrentOwner()
    const revision = getOwnerRevision()
    const check = () => {
      if (revision !== getOwnerRevision() || (caller !== 'local' && caller !== accountId)) {
        throw new DOMException('Account changed', 'AbortError')
      }
    }
    if (accountId === 'local') return
    check()
    await indexLegacyMedia()
    await db.transaction('rw', [db.entries, db.categoriesScoped, db.tagsScoped, db.ownedDrafts,
      db.aggregates, db.reminders, db.conversations, db.memories, db.embeddings, db.syncOutbox,
      db.syncState, db.syncMedia], async () => {
      check()
      const moved = async (kind: 'entry' | 'category' | 'tag' | 'reminder' | 'draft', id: string, targetId = id) => {
        await db.syncOutbox.where('[ownerId+kind+id]').equals(['local', kind, id]).delete()
        await enqueue(accountId, kind, targetId)
      }
      const entries = await db.entries.where('ownerId').equals('local').toArray()
      const drafts = await db.ownedDrafts.where('ownerId').equals('local').toArray()
      const moveParts = await transferMedia('local', accountId, [...entries, ...drafts])
      for (const row of entries) {
        await db.entries.put({ ...row, ownerId: accountId, parts: moveParts(row.parts) })
        await moved('entry', row.id)
      }
      for (const row of await db.reminders.where('ownerId').equals('local').toArray()) {
        await db.reminders.put({ ...row, ownerId: accountId })
        await moved('reminder', row.id)
      }
      for (const row of await db.categoriesScoped.where('ownerId').equals('local').toArray()) {
        const existing = await db.categoriesScoped.get([accountId, row.slug])
        const next = existing ? {
          ...existing,
          aliases: [...new Set([...existing.aliases, ...row.aliases, ...(row.label === existing.label ? [] : [row.label])])],
          usageCount: existing.usageCount + row.usageCount,
        } : row
        await db.categoriesScoped.put({ ...next, ownerId: accountId })
        await db.categoriesScoped.delete(['local', row.slug])
        await moved('category', row.slug)
      }
      for (const row of await db.tagsScoped.where('ownerId').equals('local').toArray()) {
        const existing = await db.tagsScoped.get([accountId, row.slug])
        const next = existing ? { ...existing, usageCount: existing.usageCount + row.usageCount } : row
        await db.tagsScoped.put({ ...next, ownerId: accountId })
        await db.tagsScoped.delete(['local', row.slug])
        await moved('tag', row.slug)
      }
      for (const row of drafts) {
        const id = await db.ownedDrafts.get([accountId, row.id]) ? crypto.randomUUID() : row.id
        await db.ownedDrafts.put({ ...row, id, ownerId: accountId, parts: moveParts(row.parts) })
        await db.ownedDrafts.delete(['local', row.id])
        await moved('draft', row.id, id)
      }
      await db.aggregates.where('ownerId').equals('local').modify({ ownerId: accountId })
      await db.conversations.where('ownerId').equals('local').modify({ ownerId: accountId })
      await db.memories.where('ownerId').equals('local').modify({ ownerId: accountId })
      await db.embeddings.where('ownerId').equals('local').modify({ ownerId: accountId })
      const localSuppressed = await db.syncState.get('suppressedCategories:local')
      if (Array.isArray(localSuppressed?.value) && localSuppressed.value.length > 0) {
        const accountKey = `suppressedCategories:${accountId}`
        const existingSuppressed = await db.syncState.get(accountKey)
        const merged = [
          ...new Set([
            ...(Array.isArray(existingSuppressed?.value) ? existingSuppressed.value : []),
            ...localSuppressed.value,
          ].filter((item): item is string => typeof item === 'string')),
        ]
        await db.syncState.put({ key: accountKey, value: merged })
        await db.syncState.delete('suppressedCategories:local')
      }
      const localVault = await db.syncState.get(vaultKey('local'))
      if (localVault && !(await db.syncState.get(vaultKey(accountId)))) {
        await db.syncState.put({ key: vaultKey(accountId), value: localVault.value })
        await db.syncState.delete(vaultKey('local'))
      }
      check()
    })
  },
  async removeAccountData(accountId: string): Promise<void> {
    if (!accountId || accountId === 'local') throw new Error('Network account required')
    await indexLegacyMedia()
    const cleanup = await db.transaction('rw', [db.entries, db.entryAi, db.categoriesScoped, db.tagsScoped,
      db.categories, db.tags, db.ownedDrafts, db.drafts, db.aggregates, db.reminders,
      db.conversations, db.memories, db.embeddings, db.syncOutbox, db.syncMedia, db.syncState], async () => {
      const entryIds = await db.entries.where('ownerId').equals(accountId).primaryKeys()
      if (entryIds.length) await db.entryAi.where('entryId').anyOf(entryIds).delete()
      await db.entries.where('ownerId').equals(accountId).delete()
      await db.categoriesScoped.where('ownerId').equals(accountId).delete()
      await db.tagsScoped.where('ownerId').equals(accountId).delete()
      await db.categories.where('ownerId').equals(accountId).delete()
      await db.tags.where('ownerId').equals(accountId).delete()
      await db.ownedDrafts.where('ownerId').equals(accountId).delete()
      await db.drafts.filter((draft) => draft.ownerId === accountId).delete()
      await db.aggregates.where('ownerId').equals(accountId).delete()
      await db.reminders.where('ownerId').equals(accountId).delete()
      await db.conversations.where('ownerId').equals(accountId).delete()
      await db.memories.where('ownerId').equals(accountId).delete()
      await db.embeddings.where('ownerId').equals(accountId).delete()
      await db.syncOutbox.where('ownerId').equals(accountId).delete()
      await db.syncMedia.filter((row) => row.ownerId === accountId).delete()
      await db.syncState.bulkDelete(['lastPullSeq:', 'partitionV11:lastPullSeq:', 'migrated:'].map((prefix) => prefix + accountId))
      await db.syncState.delete(`suppressedCategories:${accountId}`)
      await db.syncState.delete(vaultKey(accountId))
      for (const prefix of ['mediaUpload:', 'mediaDownload:', 'mediaCleanup:', 'trashVersion:', 'syncConflict:', 'partitionV11:mediaUpload:']) {
        await db.syncState.where('key').startsWith(`${prefix}${accountId}:`).delete()
      }
      await db.syncState.where('key').startsWith('partitionV11:outbox:').filter((row) =>
        (row.value as { ownerId?: string } | undefined)?.ownerId === accountId).delete()
      return detachAccountMedia(accountId)
    })
    clearReviewHistory(accountId)
    prunePlayback(accountId)
    await cleanup()
  },
}
