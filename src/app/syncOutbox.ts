// 同步 outbox：本地改动即入队（按 ownerId+kind+id 去重），同步引擎 debounce 后批量 push。
// 通知用槽模式（同 accountSlots）：dexieStorage → 本模块 → 引擎注册回调，零反向 import 成环。
import Dexie from 'dexie'
import { db } from '@/data/db'
import type { OutboxRow, SyncKind } from '@/domain/sync'

let notifyFn: (() => void) | null = null

/** syncEngine start 时注册：有改动入队即触发（引擎内 debounce）。stop 时传原引用清不掉无所谓——引擎停了自己不跑。 */
export function onOutboxEnqueue(fn: (() => void) | null): void {
  notifyFn = fn
}

/** 入队（去重：同 ownerId+kind+id 只留最新行）。tombstone=true → push 时带 deletedAt。 */
export async function enqueue(
  ownerId: string,
  kind: SyncKind,
  id: string,
  opts: Partial<Pick<OutboxRow, 'tombstone' | 'removal' | 'baseUpdatedAt' | 'standalone' | 'libraryBase'>> & { after?: string } = {},
): Promise<void> {
  const tombstone = opts.tombstone ?? false
  const write = async () => {
    const current = await db.syncOutbox.where('[ownerId+kind+id]').equals([ownerId, kind, id]).first()
    const previous = current ? Date.parse(current.updatedAt) : 0
    const { after, ...fields } = opts
    const updatedAt = new Date(Math.max(Date.now(), (previous || 0) + 1, (Date.parse(after ?? '') || 0) + 1)).toISOString()
    // A new primary key ensures a delayed acknowledgement cannot delete this edit.
    if (current?.seq !== undefined) await db.syncOutbox.delete(current.seq)
    // Chat actions write the entry a second time after trash/recover.
    // Keep the original base through coalesced edits, including AI writes.
    const baseUpdatedAt = !tombstone && !current?.tombstone
      ? current?.baseUpdatedAt ?? opts.baseUpdatedAt : opts.baseUpdatedAt
    // Keep the earliest base across coalesced edits. A mixed content change
    // retains normal conflict recovery and is never treated as curation alone.
    const libraryBase = opts.libraryBase && current ? current.libraryBase : opts.libraryBase
    await db.syncOutbox.add({ ownerId, kind, id, updatedAt, ...fields, tombstone, baseUpdatedAt, libraryBase })
  }
  const transaction = Dexie.currentTransaction
  if (transaction) {
    await write()
    transaction.on('complete', () => notifyFn?.())
  } else {
    await db.transaction('rw', db.syncOutbox, write)
    notifyFn?.()
  }
}
