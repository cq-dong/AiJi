import type { Transaction } from 'dexie'
import type { Category, Draft, Tag } from '@/domain/types'
import type { OutboxRow, SyncStateRow } from '@/domain/sync'

const ownerKnown = (owner: unknown): owner is string => typeof owner === 'string' && owner.trim().length > 0
const dateKnown = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))

/** All writes run inside the IndexedDB versionchange transaction. Legacy tables remain intact. */
export async function upgradeAccountPartitions(tx: Transaction): Promise<void> {
  const state = tx.table<SyncStateRow, string>('syncState')
  const ownedDrafts = tx.table<Draft, [string, string]>('ownedDrafts')
  for (const [legacy, destination] of [['categories', 'categoriesScoped'], ['tags', 'tagsScoped']] as const) {
    const rows = await tx.table<Category | Tag, string>(legacy).toArray()
    for (const row of rows) {
      if (ownerKnown(row.ownerId) && typeof row.slug === 'string') await tx.table(destination).put(row)
    }
  }
  const legacyDrafts = await tx.table<Draft, string | number>('drafts').toArray()
  for (const draft of legacyDrafts) {
    if (ownerKnown(draft.ownerId) && typeof draft.id === 'string' && draft.id.length > 0
      && Array.isArray(draft.parts) && dateKnown(draft.createdAt) && dateKnown(draft.updatedAt)) {
      await ownedDrafts.put(draft)
    }
  }
  const outbox = tx.table<OutboxRow, number>('syncOutbox')
  for (const row of await outbox.toArray()) {
    // A global draft and the account stamped on its queue are not proof of ownership.
    if (row.kind === 'draft' && (row.tombstone || !await ownedDrafts.get([row.ownerId, row.id]))) {
      await state.put({ key: `partitionV11:outbox:${row.seq}`, value: row })
      await outbox.delete(row.seq!)
    }
  }
  for (const row of await state.toArray()) {
    if (row.key.startsWith('lastPullSeq:')) {
      await state.put({ key: `partitionV11:${row.key}`, value: row.value })
      await state.put({ key: row.key, value: 0 })
    }
    if (!row.key.startsWith('mediaUpload:')) continue
    const value = row.value as { sources?: { kind: string; id: string }[] }
    if (!Array.isArray(value?.sources)) continue
    const sources = []
    for (const source of value.sources) {
      if (source.kind !== 'draft') { sources.push(source); continue }
      const draft = legacyDrafts.find((candidate) => candidate.id === source.id)
      if (draft && ownerKnown(draft.ownerId) && row.key.startsWith(`mediaUpload:${draft.ownerId}:`)
        && await ownedDrafts.get([draft.ownerId, source.id])) sources.push(source)
    }
    if (sources.length === value.sources.length) continue
    await state.put({ key: `partitionV11:${row.key}`, value })
    if (sources.length) await state.put({ key: row.key, value: { ...value, sources } })
    else await state.delete(row.key)
  }
  await state.put({ key: 'partitionV11:complete', value: new Date().toISOString() })
}
