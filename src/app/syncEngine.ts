import { libraryFields, rebaseLibrary } from '@/domain/library'
import { clearEntryPeriods } from '@/adapters/summaryCache'
import { differentMedia } from './contentRevision'
import { getPresetCategory } from '@/domain/categoryCatalog'
// 云端同步引擎：outbox flush（debounce）+ 游标 pull + 首启迁移 + 5min 兜底 + online 补传。
// 应用远端变更直接写 db.*（绕过 dexieStorage 挂钩）→ 零回声。
//
// 防环：本模块不 import accountStore（否则 accountStore→syncEngine→accountStore 成环）。
// 当前 owner 走 getCurrentOwner()；settings.syncEnabled 走 di.storage.getSettings()（di
// 不 import 本模块，无环）；账号变化通知走 accountSlots.storeRehydrate 槽（已注册）。
import { db } from '@/data/db'
import { dexieStorage } from '@/adapters/dexieStorage'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { accountSlots } from '@/app/accountSlots'
import { enqueue, onOutboxEnqueue } from '@/app/syncOutbox'
import { useSyncStore } from '@/app/syncStore'
import { di } from '@/app/di'
import {
  downloadMedia, getSyncStatus, pullChanges, pushChanges,
} from '@/adapters/syncHttp'
import { SessionExpiredError } from '@/ports'
import { hasPendingRecording, mediaUploadStatus, queueMediaUploads, retryMediaUploads } from '@/app/syncMediaUploads'
import { collectUnusedMedia, conflictKey, mediaRetryPrefix, mediaRefs, stageMediaCleanup } from './syncMediaCleanup'
import type { MediaUploadScope } from '@/app/syncMediaUploads'
import { TRASH_RETENTION_MS, type EntryPayload, type EntryRemoval, type OutboxRow, type SyncChange } from '@/domain/sync'
import type { Category, Draft, Entry, Reminder, Tag } from '@/domain/types'

type Conflict = true | { libraryBase: NonNullable<OutboxRow['libraryBase']>; preserveBody: boolean }

// Several pushes can lose before a pull runs. Keep the earliest membership
// base, and never downgrade a rejected content edit to a curation-only one.
function conflictMarker(previous: Conflict | undefined, row: OutboxRow): Conflict {
  const base = previous && previous !== true ? previous.libraryBase : row.libraryBase
  if (!base) return true
  return { libraryBase: base, preserveBody: !row.libraryBase || previous === true || !!previous?.preserveBody }
}

const FLUSH_BATCH = 200
const DEBOUNCE_MS = 2000
const INTERVAL_MS = 5 * 60 * 1000

let startedScope: Scope | null = null
let intervalId: ReturnType<typeof setInterval> | null = null
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let onlineHandler: (() => void) | null = null
let generation = 0
type Scope = { owner: string; ownerRevision: number; generation: number; controller?: AbortController }
let activeTick: Scope | null = null
function newScope(controller?: AbortController): Scope {
  return { owner: getCurrentOwner(), ownerRevision: getOwnerRevision(), generation, controller }
}
function isActive(scope: Scope): boolean {
  return scope.generation === generation && scope.ownerRevision === getOwnerRevision()
}
let dirty = false // 跑中又有新触发 → 跑完补一轮

// ── syncStore 便捷写 ──────────────────────────────────────
function patch(p: Partial<ReturnType<typeof useSyncStore.getState>>): void {
  useSyncStore.setState(p)
}

async function refreshPendingCount(scope: Scope): Promise<void> {
  const [n, pendingMediaDownloads, uploads] = await Promise.all([
    db.syncOutbox.where('ownerId').equals(scope.owner).count(),
    db.syncState.where('key').startsWith(mediaRetryPrefix(scope.owner)).count(),
    mediaUploadStatus(scope.owner),
  ])
  if (!isActive(scope)) return
  patch({ pendingMediaUploads: uploads.count, storageFull: uploads.storageFull })
  const st = useSyncStore.getState()
  if (st.migrating) {
    patch({ pendingCount: n, pendingMediaDownloads, migrationRemaining: n })
  } else {
    patch({ pendingCount: n, pendingMediaDownloads })
  }
}

// ── assemblePayload：从活库现组 SyncChange（多次改写天然合并为最新态）──
async function assemblePayload(row: OutboxRow): Promise<SyncChange | null> {
  if (row.tombstone) {
    const change = { kind: row.kind, id: row.id, updatedAt: row.updatedAt }
    if (row.removal) return { ...change, payload: row.removal }
    // Pre-upgrade purge cascades have no proof of intent. Do not replay
    // them against an older server either. Re-read the cloud winner below.
    if (row.kind === 'entry' || row.kind === 'draft' || row.kind === 'media' || (row.kind === 'reminder' && !row.standalone)) return null
    return { ...change, deletedAt: row.updatedAt, ...(row.standalone && { payload: { standalone: true } }) }
  }
  if (row.kind === 'entry') {
    const entry = await db.entries.get(row.id)
    if (!entry || entry.ownerId !== row.ownerId) return null // 行已不在（硬删但 outbox 只剩非 tombstone 行的极端序）
    // 附加最新 EntryAi：version 最大、平手 createdAt 最新——与 dexieStorage.getEntryAi 同则。
    const ais = await db.entryAi.where('entryId').equals(row.id).toArray()
    let ai: EntryPayload['ai'] = null
    if (ais.length > 0) {
      ai = ais.reduce((a, b) => {
        if (b.version !== a.version) return b.version > a.version ? b : a
        return new Date(b.createdAt).getTime() > new Date(a.createdAt).getTime() ? b : a
      })
    }
    const payload: EntryPayload = { entry, ai, baseUpdatedAt: row.baseUpdatedAt,
      ...(row.libraryBase && { libraryOnly: true }) }
    return { kind: 'entry', id: row.id, updatedAt: row.updatedAt, payload }
  }
  if (row.kind === 'category') {
    const c = await db.categoriesScoped.get([row.ownerId, row.id])
    if (!c || c.ownerId !== row.ownerId) return null
    return { kind: 'category', id: row.id, updatedAt: row.updatedAt, payload: { ...c, ownerId: row.ownerId } as Category }
  }
  if (row.kind === 'tag') {
    const t = await db.tagsScoped.get([row.ownerId, row.id])
    if (!t || t.ownerId !== row.ownerId) return null
    return { kind: 'tag', id: row.id, updatedAt: row.updatedAt, payload: { ...t, ownerId: row.ownerId } as Tag }
  }
  if (row.kind === 'reminder') {
    const r = await db.reminders.get(row.id)
    if (!r || r.ownerId !== row.ownerId) return null
    return { kind: 'reminder', id: row.id, updatedAt: row.updatedAt, payload: { ...r, ownerId: row.ownerId } as Reminder }
  }
  if (row.kind === 'draft') {
    const d = await db.ownedDrafts.get([row.ownerId, row.id])
    if (!d) return null
    return { kind: 'draft', id: row.id, updatedAt: row.updatedAt, payload: { ...d, baseUpdatedAt: row.baseUpdatedAt } }
  }
  // Media uploads use PUT. Cloud collection is derived from accepted metadata.
  return null
}

function mediaScope(scope: Scope): MediaUploadScope {
  return { owner: scope.owner, signal: scope.controller?.signal, isActive: () => isActive(scope) }
}

// ── flush：读 outbox → 组装 → 传媒体 → push → 清已推行 ──
export function flush(): Promise<void> {
  return flushFor(newScope())
}

async function flushFor(scope: Scope): Promise<void> {
  const { owner } = scope
  const uploads = mediaScope(scope)
  const attempted = new Set<string>()
  while (isActive(scope)) {
    const pending = await db.syncOutbox
      .where('ownerId')
      .equals(owner)
      .toArray()
    if (pending.length === 0) break
    // Publish new sources before discards, even when subsequent edits moved
    // the promoted entry to a later batch than its draft.
    const rows = pending.sort((a, b) => Number(a.tombstone) - Number(b.tombstone)
      || (a.seq ?? 0) - (b.seq ?? 0)).slice(0, FLUSH_BATCH)

    const changes: SyncChange[] = []
    const seqsToDelete: number[] = []
    const skipSeqs: number[] = []
    let replay = false
    for (const row of rows) {
      if (!isActive(scope)) return
      const ch = await assemblePayload(row)
      if (!isActive(scope)) return
      if (ch === null) {
        // 行已不存在 → 跳过并删该 outbox 行（避免幽灵行滞留）。
        skipSeqs.push(row.seq!)
        if (row.tombstone) replay = true
        continue
      }
      if (!row.tombstone && (row.kind === 'entry' || row.kind === 'draft')) {
        const parts = row.kind === 'entry' ? (ch.payload as EntryPayload).entry.parts : (ch.payload as Draft).parts
        await queueMediaUploads(uploads, { kind: row.kind, id: row.id }, parts)
      }
      changes.push(ch)
      seqsToDelete.push(row.seq!)
    }
    if (!isActive(scope)) return
    // 跳过的幽灵行直接删。
    if (skipSeqs.length > 0) await db.transaction('rw', db.syncOutbox, db.syncState, async () => {
      if (!isActive(scope)) return
      await db.syncOutbox.bulkDelete(skipSeqs)
      if (replay) await db.syncState.delete(`lastPullSeq:${owner}`)
    })

    if (changes.length === 0) continue

    if (!isActive(scope)) return
    const result = await pushChanges(changes, scope.controller?.signal)
    if (!isActive(scope)) return
    await db.transaction('rw', db.syncOutbox, db.syncState, async () => {
      if (!isActive(scope)) return
      // A newer edit may already have replaced the sent row. Advance its
      // base only after acceptance, never on a conflict or lost response.
      const sent = await db.syncOutbox.bulkGet(seqsToDelete)
      await db.syncOutbox.bulkDelete(seqsToDelete)
      for (const [index, prior] of sent.entries()) {
        if (prior) continue
        const ch = changes[index]
        if (ch.kind !== 'entry' && ch.kind !== 'draft') continue
        const row = rows.find(r => r.seq === seqsToDelete[index])
        if (!row || row.tombstone || result.rejected.some(r => r.kind === ch.kind && r.id === ch.id)) continue
        const latest = await db.syncOutbox.where('[ownerId+kind+id]').equals([owner, ch.kind, ch.id]).first()
        if (!latest || latest.tombstone || latest.baseUpdatedAt !== row.baseUpdatedAt) continue
        const version = ch.kind === 'entry' ? (ch.payload as EntryPayload).entry.updatedAt : (ch.payload as Draft).updatedAt
        await db.syncOutbox.update(latest.seq!, {
          baseUpdatedAt: version,
          libraryBase: latest.libraryBase && ch.kind === 'entry' ? libraryFields((ch.payload as EntryPayload).entry) : undefined,
        })
      }
      for (const row of rows) {
        if (row.kind !== 'entry' && row.kind !== 'draft') continue
        const key = conflictKey(owner, row.kind, row.id)
        if (result.rejected.some(r => row.kind === r.kind && row.id === r.id)) {
          if (!row.tombstone) {
            const previous = (await db.syncState.get(key))?.value as Conflict | undefined
            await db.syncState.put({ key, value: conflictMarker(previous, row) })
          }
          await db.syncState.delete(`lastPullSeq:${owner}`)
        } else await db.syncState.delete(key)
      }
    })
    await refreshPendingCount(scope)
    // rejected 仅 info——下轮 pull 拿胜方，无需重推（重推也输）。
    if (result.rejected.length > 0) {
      console.info('[syncEngine] push rejected (server has newer/tombstone):', result.rejected)
    }
  }
  await retryMediaUploads(uploads, attempted)
  await refreshPendingCount(scope)
}

// 媒体 I/O 在 IndexedDB 事务外完成；事务内复查 outbox，防止覆盖同期本地编辑。
const trashVersionKey = (owner: string, id: string) => `trashVersion:${owner}:${id}`

async function fetchMissingMedia(scope: Scope, ref: string): Promise<void> {
  const key = mediaRetryPrefix(scope.owner) + ref
  if (!isActive(scope)) return
  const existing = await dexieStorage.getMedia(ref)
  if (!isActive(scope)) return
  if (existing) { await db.syncState.delete(key); return }
  const blob = await downloadMedia(ref, scope.controller?.signal)
  if (!isActive(scope)) return
  if (!blob) { await db.syncState.delete(key); return }
  try {
    await dexieStorage.saveMedia(ref, blob)
  } catch {
    // A cache write failure must not block records. Keep a durable retry
    // marker, with no Blob retained in memory between sync cycles.
    if (isActive(scope)) await db.syncState.put({ key, value: ref })
    return
  }
  if (isActive(scope)) await db.transaction('rw', db.syncState, db.syncMedia, async () => {
    if (!isActive(scope)) return
    await db.syncMedia.put({ ref, ownerId: scope.owner, uploadedAt: new Date().toISOString() })
    await db.syncState.delete(key)
  })
}

async function retryMediaDownloads(scope: Scope, refs: string[]): Promise<void> {
  for (const ref of refs) {
    if (!isActive(scope)) return
    const stillPending = await db.syncState.get(mediaRetryPrefix(scope.owner) + ref)
    if (stillPending) await fetchMissingMedia(scope, ref).catch(() => {})
  }
}

async function applyChange(scope: Scope, ch: SyncChange): Promise<boolean> {
  const { owner } = scope
  const { id, kind, deletedAt, payload } = ch
  const pending = () => db.syncOutbox.where('[ownerId+kind+id]').equals([owner, kind, id]).first()
  if (await pending() || !isActive(scope)) return false

  if (!deletedAt && (kind === 'entry' || kind === 'draft')) {
    const item = kind === 'draft' ? payload as Draft : (payload as EntryPayload).entry
    for (const ref of mediaRefs(item.parts)) await fetchMissingMedia(scope, ref)
  }
  if (!deletedAt && kind === 'media') await fetchMissingMedia(scope, id)

  const table = kind === 'entry' ? db.entries : kind === 'category' ? db.categoriesScoped
    : kind === 'tag' ? db.tagsScoped : kind === 'reminder' ? db.reminders
      : kind === 'draft' ? db.ownedDrafts : db.syncMedia
  let withdrawn: string | undefined
  const applied = await db.transaction('rw', [table, db.syncOutbox, db.syncState,
    ...(kind === 'entry' ? [db.entryAi, db.ownedDrafts, db.aggregates, db.embeddings] : [])], async () => {
    if (!isActive(scope) || await pending() || !isActive(scope)) return false
    const existing = kind === 'entry' ? await db.entries.get(id)
      : kind === 'reminder' ? await db.reminders.get(id) : undefined
    if (existing && existing.ownerId !== owner) throw new Error('Cloud record ID collides with another local account')
    let libraryBase: OutboxRow['libraryBase']
    let keepPrivate: string | undefined
    if (kind === 'entry' || kind === 'draft') {
      const prior = kind === 'entry' ? await db.entries.get(id) : await db.ownedDrafts.get([owner, id])
      const next = deletedAt ? undefined : kind === 'draft' ? payload as Draft : (payload as EntryPayload).entry
      const kept = mediaRefs(next?.parts ?? [])
      const lost = [...mediaRefs(prior?.parts ?? [])].filter(ref => !kept.has(ref))
      const key = conflictKey(owner, kind, id)
      const rejected = await db.syncState.get(key)
      const uploading = await hasPendingRecording(owner, { kind, id }, lost)
      const marker = rejected?.value as Conflict | undefined
      if (kind === 'entry') {
        if (marker && marker !== true) libraryBase = marker.libraryBase
        const before = prior as Entry | undefined
        const after = next as Entry | undefined
        if (rejected && before?.privateAt && after && !after.privateAt) keepPrivate = before.privateAt
        if (before && (!after || after.privateAt || after.deletedAt || keepPrivate)) {
          withdrawn = before.createdAt
          await db.embeddings.delete(id)
          await db.aggregates.where('ownerId').equals(owner).filter(a => a.entryIds.includes(id)).delete()
        }
      }
      const conflict = marker && (marker === true || marker.preserveBody) && prior && (!next || prior.title !== next.title ||
        JSON.stringify(prior.parts) !== JSON.stringify(next.parts))
      if (prior && (uploading || conflict)) {
        const privateAt = kind === 'entry' && ((prior as Entry).privateAt || (next as Entry | undefined)?.privateAt)
        if (privateAt) {
          // Never expose either side of a private conflict through Drafts.
          // Keep a recoverable private copy under a fresh ID for real edits.
          const copy: Entry = { ...prior, id: crypto.randomUUID(), ownerId: owner, privateAt,
            status: 'idle', aiId: undefined, deletedAt: undefined, updatedAt: new Date().toISOString() }
          await db.entries.add(copy)
          await enqueue(owner, 'entry', copy.id)
        } else {
          const copyId = `draft-${crypto.randomUUID()}`
          await db.ownedDrafts.add({ id: copyId, ownerId: owner, parts: prior.parts, title: prior.title,
            location: prior.location, createdAt: prior.createdAt, updatedAt: new Date().toISOString() })
          await enqueue(owner, 'draft', copyId)
        }
      }
      if (rejected) await db.syncState.delete(key)
      await stageMediaCleanup(owner, lost)
    }
    if (deletedAt) {
      if (kind === 'category') {
        await db.categoriesScoped.delete([owner, id])
        if (getPresetCategory(id)) {
          const suppressKey = `suppressedCategories:${owner}`
          const row = await db.syncState.get(suppressKey)
          const list = Array.isArray(row?.value) ? row.value.filter((item): item is string => typeof item === 'string') : []
          if (!list.includes(id)) await db.syncState.put({ key: suppressKey, value: [...list, id] })
        }
      }
      else if (kind === 'tag') await db.tagsScoped.delete([owner, id])
      else if (kind === 'draft') await db.ownedDrafts.delete([owner, id])
      else if (kind === 'entry') {
        await db.entryAi.where('entryId').equals(id).delete()
        await db.entries.delete(id)
      } else if (kind === 'reminder') await db.reminders.delete(id)
      else {
        if ((await db.syncMedia.get(id))?.ownerId === owner) await db.syncMedia.delete(id)
        await stageMediaCleanup(owner, [id], true)
      }
    } else if (kind === 'entry') {
      const p = payload as EntryPayload
      const previous = await db.entries.get(id)
      const entry = { ...p.entry, ...libraryFields(p.entry), ownerId: owner }
      const rebased = libraryBase && previous && rebaseLibrary(libraryBase, previous, entry)
      if (rebased || keepPrivate) {
        const baseUpdatedAt = entry.updatedAt
        const oldFields = libraryFields(entry)
        Object.assign(entry, rebased)
        if (keepPrivate) entry.privateAt = keepPrivate
        entry.updatedAt = new Date(Math.max(Date.now(), Date.parse(baseUpdatedAt) + 1)).toISOString()
        await enqueue(owner, 'entry', id, { baseUpdatedAt, libraryBase: rebased ? oldFields : undefined, after: ch.updatedAt })
      }
      if (entry.privateAt) await db.embeddings.delete(id)
      if (previous && differentMedia(previous, entry)) {
        withdrawn = previous.createdAt
        entry.mediaChangedAt ??= entry.updatedAt
        await db.embeddings.delete(id)
        await db.aggregates.where('ownerId').equals(owner).filter(a => a.entryIds.includes(id))
          .modify({stale:true,summary:'',highlights:[]})
        // Older clients can send their previous group description after removing
        // an image. Never keep that version as the winning local analysis.
        const ai = p.ai
        if (ai && !p.entry.mediaChangedAt && Date.parse(ai.createdAt) <= Date.parse(previous.updatedAt)) {
          p.ai = { ...ai, mediaDescription: undefined, summary: undefined, titleSuggestion: undefined, facets: {} }
        }
        if (p.ai) {
          const earlier = await db.entryAi.where('entryId').equals(id).toArray()
          const highest = Math.max(0, ...earlier.map(a => a.version))
          if (p.ai.version <= highest) p.ai = { ...p.ai, version: highest + 1 }
        } else {
          await db.entryAi.where('entryId').equals(id).delete()
          delete entry.aiId
        }
      }
      await db.entries.put(entry)
      if (p.ai) await db.entryAi.put(p.ai)
      else if (p.ai === null && !p.entry.aiId && existing?.ownerId === owner) {
        // Undoing the first manual categorization restores an unanalyzed entry.
        await db.entryAi.where('entryId').equals(id).filter(ai => ai.modelUsed === 'manual').delete()
      }
    } else if (kind === 'category') {
      await db.categoriesScoped.put({ ...(payload as Category), ownerId: owner })
      const suppressKey = `suppressedCategories:${owner}`
      const row = await db.syncState.get(suppressKey)
      if (Array.isArray(row?.value) && row.value.includes(id)) {
        const remaining = row.value.filter((item): item is string => typeof item === 'string' && item !== id)
        if (remaining.length > 0) await db.syncState.put({ key: suppressKey, value: remaining })
        else await db.syncState.delete(suppressKey)
      }
    } else if (kind === 'tag') {
      await db.tagsScoped.put({ ...(payload as Tag), ownerId: owner })
    } else if (kind === 'reminder') {
      await db.reminders.put({ ...(payload as Reminder), ownerId: owner })
    } else if (kind === 'draft') {
      await db.ownedDrafts.put({ ...(payload as Draft), ownerId: owner })
    }
    if (kind === 'entry') {
      const key = trashVersionKey(owner, id)
      if (!deletedAt && (payload as EntryPayload).entry.deletedAt && ch.seq !== undefined) {
        await db.syncState.put({ key, value: ch.seq })
      } else await db.syncState.delete(key)
    }
    if (ch.seq !== undefined) await db.syncState.put({ key: `lastPullSeq:${owner}`, value: ch.seq })
    return true
  })
  if (applied && withdrawn && isActive(scope)) clearEntryPeriods(withdrawn)
  return applied
}

export async function pull(): Promise<void> {
  await pullFor(newScope())
}

async function expiredTrash(owner: string) {
  const cutoff = Date.now() - TRASH_RETENTION_MS
  return db.entries.where('ownerId').equals(owner).filter(e => !!e.deletedAt && Date.parse(e.deletedAt) < cutoff).toArray()
}

// No local deletion on request or acknowledgement. Only a subsequently
// pulled tombstone may remove the original. A lost response is safe to retry.
async function expireAfterPull(scope: Scope): Promise<boolean> {
  const { owner } = scope
  const candidates = await expiredTrash(owner)
  let applied = false
  for (let i = 0; i < candidates.length; i += FLUSH_BATCH) {
    const changes: SyncChange[] = []
    await db.transaction('r', db.entries, db.syncState, db.syncOutbox, async () => {
      for (const { id, deletedAt, updatedAt } of candidates.slice(i, i + FLUSH_BATCH)) {
        if (!isActive(scope)) return
        const seq = (await db.syncState.get(trashVersionKey(owner, id)))?.value
        const current = await db.entries.get(id)
        if (!deletedAt || typeof seq !== 'number' || current?.ownerId !== owner ||
          current.deletedAt !== deletedAt || current.updatedAt !== updatedAt ||
          await db.syncOutbox.where('[ownerId+kind+id]').equals([owner, 'entry', id]).count()) continue
        const payload: EntryRemoval = { deleteMode: 'expire', seq, trashedAt: deletedAt, expectedUpdatedAt: updatedAt }
        changes.push({ kind: 'entry', id, updatedAt: new Date().toISOString(), payload })
      }
    })
    if (!isActive(scope)) return false
    if (changes.length && (await pushChanges(changes, scope.controller?.signal)).applied > 0) applied = true
  }
  return applied
}

async function pullFor(scope: Scope): Promise<boolean> {
  const stateKey = `lastPullSeq:${scope.owner}`
  const [stateRow, mediaRetries] = await Promise.all([
    db.syncState.get(stateKey),
    db.syncState.where('key').startsWith(mediaRetryPrefix(scope.owner)).limit(20).toArray(),
  ])
  let cursor = (stateRow?.value as number) ?? 0
  // Upgrade: an old cursor can predate our stored per-trash revisions.
  if (cursor && scope.owner !== 'local') {
    const expired = await expiredTrash(scope.owner)
    const versions = await db.syncState.bulkGet(expired.map(e => trashVersionKey(scope.owner, e.id)))
    if (versions.some(version => !version)) cursor = 0
  }
  let hadChanges = false
  let checkedExpiry = false
  try {
    while (isActive(scope)) {
      const { changes, cursor: newCursor, hasMore } = await pullChanges(cursor, 200, scope.controller?.signal)
      if (!isActive(scope)) return false
      for (const ch of changes) {
        if (!await applyChange(scope, ch)) return false
        hadChanges = true
        if (ch.seq !== undefined) cursor = ch.seq
      }
      if (!isActive(scope)) return false
      if (changes.length === 0 && newCursor !== cursor) {
        cursor = newCursor
        await db.syncState.put({ key: stateKey, value: cursor })
      }
      if (!hasMore) {
        if (!checkedExpiry && scope.owner !== 'local') {
          checkedExpiry = true
          if (await expireAfterPull(scope)) continue
        }
        await retryMediaDownloads(scope, mediaRetries.flatMap(({ value }) => typeof value === 'string' ? [value] : []))
        const uploads = mediaScope(scope)
        await collectUnusedMedia(scope.owner, dexieStorage,
          (source, parts) => queueMediaUploads(uploads, source, parts), uploads.isActive)
        return isActive(scope)
      }
    }
    return false
  } finally {
    if (hadChanges && isActive(scope)) accountSlots.storeRehydrate?.()
  }
}

// ── migrate：首启全量入队（entries 含 trashed + categories/tags/reminders/drafts）──
async function migrate(scope: Scope): Promise<void> {
  const { owner } = scope
  const migratedKey = `migrated:${owner}`
  const existing = await db.syncState.get(migratedKey)
  if (existing || !isActive(scope)) return
  patch({ migrating: true })
  const [ents, cats, tgs, rems, drafts] = await Promise.all([
    db.entries.where('ownerId').equals(owner).toArray(),
    db.categoriesScoped.where('ownerId').equals(owner).toArray(),
    db.tagsScoped.where('ownerId').equals(owner).toArray(),
    db.reminders.where('ownerId').equals(owner).toArray(),
    db.ownedDrafts.where('ownerId').equals(owner).toArray(),
  ])
  const records = [
    ...ents.map((entry) => ({ kind: 'entry' as const, id: entry.id })),
    ...cats.map((category) => ({ kind: 'category' as const, id: category.slug })),
    ...tgs.map((tag) => ({ kind: 'tag' as const, id: tag.slug })),
    ...rems.map((reminder) => ({ kind: 'reminder' as const, id: reminder.id })),
    ...drafts.map((draft) => ({ kind: 'draft' as const, id: draft.id })),
  ]
  await db.transaction('rw', db.syncOutbox, db.syncState, async () => {
    if (!isActive(scope)) return
    for (const { kind, id } of records) {
      if (!(await db.syncOutbox.where('[ownerId+kind+id]').equals([owner, kind, id]).first())) {
        await enqueue(owner, kind, id)
      }
    }
    await db.syncState.put({ key: migratedKey, value: '1' })
  })
  if (isActive(scope)) patch({ migrationTotal: records.length, migrationRemaining: records.length, migrating: false })
}

// ── tick：单飞 flush→pull，跑中置 dirty 补一轮 ──
async function tick(): Promise<void> {
  if (!startedScope || !isActive(startedScope)) return
  if (activeTick && isActive(activeTick)) {
    dirty = true
    return
  }
  activeTick?.controller?.abort()
  const scope = newScope(new AbortController())
  activeTick = scope
  patch({ syncing: true })
  try {
    do {
      dirty = false
      try {
        patch({ phase: 'push' })
        await migrate(scope)
        if (!isActive(scope)) return
        await refreshPendingCount(scope)
        if (!isActive(scope)) return
        await flushFor(scope)
        if (!isActive(scope)) return
        patch({ phase: 'pull' })
        if (!await pullFor(scope)) continue
        await refreshPendingCount(scope)
        if (!isActive(scope)) return
        const status = await getSyncStatus(scope.controller?.signal).catch((e: unknown) => {
          if (e instanceof SessionExpiredError) throw e
          return null
        })
        if (!isActive(scope)) return
        patch({
          ...(status ? { usedBytes: status.usedBytes, limitBytes: status.limitBytes,
            storageFull: useSyncStore.getState().storageFull || (status.limitBytes >= 0 && status.usedBytes >= status.limitBytes) } : {}),
          lastSyncAt: new Date().toISOString(), lastError: null,
        })
      } catch (e) {
        if (!isActive(scope)) return
        if (e instanceof DOMException && e.name === 'AbortError') continue
        if (e instanceof SessionExpiredError) {
          stopSync()
          patch({ lastError: '登录已过期，请重新登录' })
          return
        }
        patch({ migrating: false, lastError: e instanceof Error ? e.message : String(e) })
        break
      }
    } while (dirty && isActive(scope))
  } finally {
    if (activeTick === scope) {
      activeTick = null
      if (isActive(scope)) patch({ syncing: false, phase: 'idle' })
    }
  }
}

/** 手动触发一轮同步（设置页「立即同步」）。引擎未启动时 no-op。
 *  跑中调用无害——tick 的 dirty 标记会在本轮结束后补跑一次。 */
export function syncNow(): void {
  if (!startedScope || !isActive(startedScope)) return
  void tick()
}

function scheduleTick(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void tick()
  }, DEBOUNCE_MS)
}

// ── 启停 ──────────────────────────────────────────────────

/** 启动同步引擎：network 账号 + settings.syncEnabled && 未 start → 注册回调/interval/online + migrate + tick。
 *  防环：读 settings 走 di.storage.getSettings()（di 不 import 本模块）；判 network 走 getCurrentOwner()。 */
export async function maybeStartSync(): Promise<void> {
  if (startedScope && isActive(startedScope)) return
  if (startedScope) stopSync()
  const scope = newScope()
  if (scope.owner === 'local') return // guest/未登录恒 'local'，不开同步
  let syncEnabled: boolean
  try {
    const s = await di.storage.getSettings()
    syncEnabled = !!s.syncEnabled
  } catch {
    return // settings 读不到 → 不启（boot 时序未到）
  }
  if (!syncEnabled || startedScope || !isActive(scope)) return
  startedScope = scope
  patch({ running: true, lastError: null })
  // outbox 入队回调 → debounce 2s → tick
  onOutboxEnqueue(() => scheduleTick())
  // 5min 兜底 interval
  intervalId = setInterval(() => void tick(), INTERVAL_MS)
  // online 事件补传
  onlineHandler = () => void tick()
  window.addEventListener('online', onlineHandler)
  // Each tick checks the migration marker, so startup failures can be retried.
  void tick()
}

/** 停止同步引擎：清 interval/listener/onOutboxEnqueue(null)。sessionExpired 时引擎自调。 */
export function stopSync(): void {
  generation++
  startedScope = null
  activeTick?.controller?.abort()
  activeTick = null
  dirty = false
  if (intervalId) {
    clearInterval(intervalId)
    intervalId = null
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (onlineHandler) {
    window.removeEventListener('online', onlineHandler)
    onlineHandler = null
  }
  onOutboxEnqueue(null)
  useSyncStore.setState(useSyncStore.getInitialState())
}
