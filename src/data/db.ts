import Dexie, { type Table } from 'dexie'
import type { Aggregate, Category, Conversation, Draft, Entry, EntryAi, EntryEmbedding, Memory, Reminder, Settings, Tag } from '@/domain/types'
import type { OutboxRow, SyncMediaTrackRow, SyncStateRow } from '@/domain/sync'
import { upgradeAccountPartitions } from './upgradeAccountPartitions'

// IndexedDB schema (PRD §7.3). UI 层先用 mock 适配器，schema 已就位待接入。
export class AiJiDB extends Dexie {
  entries!: Table<Entry, string>
  entryAi!: Table<EntryAi, string>
  categories!: Table<Category, string>
  tags!: Table<Tag, string>
  // v11: legacy categories/tags/drafts above remain read-only recovery sources.
  categoriesScoped!: Table<Category, [string, string]>
  tagsScoped!: Table<Tag, [string, string]>
  ownedDrafts!: Table<Draft, [string, string]>
  aggregates!: Table<Aggregate, string>
  // Single-row settings: stored at fixed key 1 (put(obj, 1) upserts). ++id schema,
  // but we always pass the explicit key — auto-increment never fires.
  settings!: Table<Settings, number>
  // AI 提醒（Phase 9 Batch 2b）：foreground-only notifications (Q1), dueAt is absolute ISO (Q2).
  reminders!: Table<Reminder, string>
  // Wave 4: multi-row capture drafts (keyPath id, string). Lets users pause multiple
  // in-progress entries + resume any. Wave 3 was single-row key=1.
  drafts!: Table<Draft, string>
  // AI Chat · 单会话 MVP（conversations 表 id=1 单行，messages 内嵌数组）。
  // 多会话 schema 已就位（id 索引），v1.1 再铺 listConversations UI。
  conversations!: Table<Conversation, string>
  // AI 记忆（2026-07-22）：用户明确记忆/偏好，classify 与 answerChat 注入 prompt。
  // 账号分区同 6 张分区表（ownerId 索引）；v8 新表无存量，无 upgrade 回填。
  memories!: Table<Memory, string>
  // 云端同步（Phase 2）：outbox=待推队列（ownerId 分区）；syncMedia=已上传 ref 标记；
  // syncState=kv 元数据（lastPullSeq / migrated 标记）。
  syncOutbox!: Table<OutboxRow, number>
  syncMedia!: Table<SyncMediaTrackRow, string>
  syncState!: Table<SyncStateRow, string>
  // P-B 语义召回（2026-10-03，v10）：条目 embedding 向量。entryId 主键；textHash 失效
  // 重嵌、model 换模型失效。无 upgrade 回填——惰性回填由 store 语义臂驱动。
  embeddings!: Table<EntryEmbedding, string>

  constructor() {
    super('aiji')
    this.version(1).stores({
      entries: 'id, createdAt, updatedAt, status',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount',
      tags: 'slug, usageCount',
      aggregates: 'id, scope.type, stale',
      settings: '++id',
    })
    // v2: add scope.range index for getAggregate(scope, range) lookups.
    this.version(2).stores({
      entries: 'id, createdAt, updatedAt, status',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount',
      tags: 'slug, usageCount',
      aggregates: 'id, scope.type, scope.range, stale',
      settings: '++id',
    })
    // v3: add reminders table (keyPath id, indices on dueAt/status/entryId).
    // Safe migration — only adds a new table, no existing keyPath changes.
    // .stores() is NOT incremental: every store must be redeclared verbatim.
    this.version(3).stores({
      entries: 'id, createdAt, updatedAt, status',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount',
      tags: 'slug, usageCount',
      aggregates: 'id, scope.type, scope.range, stale',
      settings: '++id',
      reminders: 'id, dueAt, status, entryId',
    })
    // v4: add drafts table (single-row, keyPath id). Wave 3 capture draft.
    // .stores() is NOT incremental — every store redeclared verbatim.
    this.version(4).stores({
      entries: 'id, createdAt, updatedAt, status',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount',
      tags: 'slug, usageCount',
      aggregates: 'id, scope.type, scope.range, stale',
      settings: '++id',
      reminders: 'id, dueAt, status, entryId',
      drafts: 'id',
    })
    // v5: Wave 4 — 30-day trash (entries.deletedAt index) + multi-row drafts.
    // Keep numeric-key legacy drafts intact; v11 exposes explicit recovery.
    this.version(5).stores({
      entries: 'id, createdAt, updatedAt, status, deletedAt',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount',
      tags: 'slug, usageCount',
      aggregates: 'id, scope.type, scope.range, stale',
      settings: '++id',
      reminders: 'id, dueAt, status, entryId',
      drafts: 'id, updatedAt',
    })
    // v6: AI Chat · conversations 表（keyPath id, updatedAt 索引）。MVP 单会话 id=1。
    // .stores() 非增量——所有 store 逐字重声明。纯加表，无 keyPath 变更，安全迁移。
    this.version(6).stores({
      entries: 'id, createdAt, updatedAt, status, deletedAt',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount',
      tags: 'slug, usageCount',
      aggregates: 'id, scope.type, scope.range, stale',
      settings: '++id',
      reminders: 'id, dueAt, status, entryId',
      drafts: 'id, updatedAt',
      conversations: 'id, updatedAt',
    })
    // v7: 账号分区——6 张分区表（entries/categories/tags/aggregates/reminders/conversations）
    // 加 ownerId 索引；entryAi 不加（条目已分区，AI 结果随条目可见性走，简单优先）。
    // drafts/settings 保持全局（设备级，不分区）。.stores() 非增量——所有 store 逐字重声明
    // （现有索引逐字保留，仅 6 表追加 , ownerId）。upgrade 回填存量行 ownerId='local'，
    // 让未登录期间已落库的数据归属 'local'，待首次登录网络账号时被 adoptLocal 收养。
    this.version(7).stores({
      entries: 'id, createdAt, updatedAt, status, deletedAt, ownerId',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount, ownerId',
      tags: 'slug, usageCount, ownerId',
      aggregates: 'id, scope.type, scope.range, stale, ownerId',
      settings: '++id',
      reminders: 'id, dueAt, status, entryId, ownerId',
      drafts: 'id, updatedAt',
      conversations: 'id, updatedAt, ownerId',
    }).upgrade(async (tx) => {
      // 存量行回填 'local'。ownerId 字段此前不存在 → 全部行缺失，统一改盖 'local'。
      // toCollection().modify 是 Dexie 批量改字段的标准姿势，逐表事务内执行。
      await tx.table('entries').toCollection().modify({ ownerId: 'local' })
      await tx.table('categories').toCollection().modify({ ownerId: 'local' })
      await tx.table('tags').toCollection().modify({ ownerId: 'local' })
      await tx.table('aggregates').toCollection().modify({ ownerId: 'local' })
      await tx.table('reminders').toCollection().modify({ ownerId: 'local' })
      await tx.table('conversations').toCollection().modify({ ownerId: 'local' })
    })
    // v8: AI 记忆——新表 memories（keyPath id, ownerId/updatedAt 索引）。账号分区同 6 张分区表。
    // .stores() 非增量——所有 store 逐字重声明（现有索引逐字保留，仅追加 memories）。
    // 纯加表，无 keyPath 变更，新表无存量 → 无 upgrade 回调。
    this.version(8).stores({
      entries: 'id, createdAt, updatedAt, status, deletedAt, ownerId',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount, ownerId',
      tags: 'slug, usageCount, ownerId',
      aggregates: 'id, scope.type, scope.range, stale, ownerId',
      settings: '++id',
      reminders: 'id, dueAt, status, entryId, ownerId',
      drafts: 'id, updatedAt',
      conversations: 'id, updatedAt, ownerId',
      memories: 'id, ownerId, updatedAt',
    })
    // v9: 云端同步——syncOutbox（++seq 自增主键，&[ownerId+kind+id] 唯一去重，ownerId 过滤）、
    // syncMedia（ref 主键）、syncState（key 主键 kv）。纯加表，无 upgrade 回调。
    // .stores() 非增量——所有 store 逐字重声明（现有索引逐字保留，仅追加三同步表）。
    this.version(9).stores({
      entries: 'id, createdAt, updatedAt, status, deletedAt, ownerId',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount, ownerId',
      tags: 'slug, usageCount, ownerId',
      aggregates: 'id, scope.type, scope.range, stale, ownerId',
      settings: '++id',
      reminders: 'id, dueAt, status, entryId, ownerId',
      drafts: 'id, updatedAt',
      conversations: 'id, updatedAt, ownerId',
      memories: 'id, ownerId, updatedAt',
      syncOutbox: '++seq, &[ownerId+kind+id], ownerId',
      syncMedia: 'ref',
      syncState: 'key',
    })
    // v10: 语义召回（2026-10-03 P-B）——embeddings 表（entryId 主键，ownerId/updatedAt
    // 索引，账号分区同其他分区表）。纯加表，无 keyPath 变更 → 无 upgrade 回调。
    // .stores() 非增量——所有 store 逐字重声明（现有索引逐字保留，仅追加 embeddings）。
    this.version(10).stores({
      entries: 'id, createdAt, updatedAt, status, deletedAt, ownerId',
      entryAi: 'id, entryId, version',
      categories: 'slug, usageCount, ownerId',
      tags: 'slug, usageCount, ownerId',
      aggregates: 'id, scope.type, scope.range, stale, ownerId',
      settings: '++id',
      reminders: 'id, dueAt, status, entryId, ownerId',
      drafts: 'id, updatedAt',
      conversations: 'id, updatedAt, ownerId',
      memories: 'id, ownerId, updatedAt',
      syncOutbox: '++seq, &[ownerId+kind+id], ownerId',
      syncMedia: 'ref',
      syncState: 'key',
      embeddings: 'entryId, ownerId, updatedAt',
    })
    // Add new stores: IndexedDB cannot change an existing store's primary key.
    // Keep every legacy table for recovery. Unowned drafts are never auto-adopted.
    this.version(11).stores({
      categoriesScoped: '[ownerId+slug], ownerId, usageCount',
      tagsScoped: '[ownerId+slug], ownerId, usageCount',
      ownedDrafts: '[ownerId+id], ownerId, updatedAt',
    }).upgrade(upgradeAccountPartitions)
  }
}

export const db = new AiJiDB()
