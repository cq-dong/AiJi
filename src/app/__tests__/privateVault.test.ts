import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import type { Entry, EntryAi, Reminder } from '@/domain/types'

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
import {
  hasPrivatePasscode,
  setPrivatePasscode,
  verifyPrivatePasscode,
} from '@/app/privateVault'
import { useUiStore } from '@/app/store'

function mkEntry(id: string, text = '私密内容'): Entry {
  return {
    id,
    createdAt: '2026-12-29T10:00:00+08:00',
    updatedAt: '2026-12-29T10:00:00+08:00',
    status: 'ready',
    parts: [{ type: 'text', content: text }],
  }
}

function mkAi(entryId: string): EntryAi {
  return {
    id: `ai-${entryId}`,
    entryId,
    version: 1,
    titleSuggestion: '私密标题',
    summary: '私密摘要',
    category: 'thought',
    tags: ['diary'],
    facets: {},
    modelUsed: 'test-model',
    createdAt: '2026-12-29T10:01:00+08:00',
  }
}

function mkReminder(id: string, entryId: string): Reminder {
  return {
    id,
    entryId,
    label: '私密提醒',
    dueAt: '2026-12-30T10:00:00+08:00',
    status: 'pending',
    createdAt: '2026-12-29T10:01:00+08:00',
  }
}

beforeEach(async () => {
  db.close()
  await Dexie.delete('aiji')
  await db.open()
  setCurrentOwner('local')
  useUiStore.getState().lockPrivate()
  useUiStore.setState({ hydrated: false })
  await useUiStore.getState().hydrate()
})

describe('privateVault passcode hashing and owner isolation', () => {
  it('sets, verifies, rejects short/wrong passcodes, and isolates owners', async () => {
    expect(await hasPrivatePasscode()).toBe(false)
    await expect(setPrivatePasscode('123')).rejects.toThrow('PASSCODE_TOO_SHORT')

    await setPrivatePasscode('2468')
    expect(await hasPrivatePasscode()).toBe(true)
    expect(await verifyPrivatePasscode('2468')).toBe(true)
    expect(await verifyPrivatePasscode('0000')).toBe(false)

    setCurrentOwner('acct-b')
    expect(await hasPrivatePasscode()).toBe(false)
    expect(await verifyPrivatePasscode('2468')).toBe(false)
  })
})

describe('Private Space store & storage lifecycle', () => {
  it('hides moved entries from main timeline, embeddings, and reminders until unlocked, then restores or deletes permanently', async () => {
    const entry = mkEntry('e-secret', '只有密码才能看到的话')
    await dexieStorage.saveEntry(entry)
    await dexieStorage.saveEntryAi(mkAi(entry.id))
    await dexieStorage.saveReminder(mkReminder('rem-secret', entry.id))
    await db.embeddings.put({
      entryId: entry.id,
      ownerId: 'local',
      vector: [0.1, 0.2, 0.3],
      model: 'embed-v1',
      textHash: 'hash-1',
      updatedAt: '2026-12-29T10:02:00+08:00',
    })

    await useUiStore.getState().rehydrate()
    expect(useUiStore.getState().entries.map((e) => e.id)).toEqual(['e-secret'])
    expect(useUiStore.getState().reminders.map((r) => r.id)).toEqual(['rem-secret'])

    await useUiStore.getState().setupPrivatePasscode('4321')
    expect(useUiStore.getState().privateHasPasscode).toBe(true)
    expect(useUiStore.getState().privateUnlocked).toBe(true)

    const moved = await useUiStore.getState().moveToPrivate(entry.id)
    expect(moved).toBe(true)

    // Hidden from public feed, storage listEntries, reminders, and embeddings
    expect(useUiStore.getState().entries).toEqual([])
    expect(useUiStore.getState().reminders).toEqual([])
    expect(await dexieStorage.listEntries()).toEqual([])
    expect(await dexieStorage.listReminders()).toEqual([])
    expect(await db.embeddings.get(entry.id)).toBeUndefined()
    expect(useUiStore.getState().privateCount).toBe(1)
    expect(useUiStore.getState().privateEntries.map((e) => e.id)).toEqual(['e-secret'])

    // Locking clears private entries and their AI records from memory
    useUiStore.getState().lockPrivate()
    expect(useUiStore.getState().privateUnlocked).toBe(false)
    expect(useUiStore.getState().privateEntries).toEqual([])
    expect(useUiStore.getState().aiByEntry[entry.id]).toBeUndefined()
    expect(useUiStore.getState().privateCount).toBe(1)

    // Rehydrating while locked keeps private entries out of memory
    await useUiStore.getState().rehydrate()
    expect(useUiStore.getState().entries).toEqual([])
    expect(useUiStore.getState().privateEntries).toEqual([])
    expect(useUiStore.getState().aiByEntry[entry.id]).toBeUndefined()
    expect(useUiStore.getState().privateHasPasscode).toBe(true)

    // Wrong passcode rejected, right passcode unlocks and restores AI
    expect(await useUiStore.getState().unlockPrivate('9999')).toBe(false)
    expect(useUiStore.getState().privateUnlocked).toBe(false)
    expect(await useUiStore.getState().unlockPrivate('4321')).toBe(true)
    expect(useUiStore.getState().privateUnlocked).toBe(true)
    expect(useUiStore.getState().privateEntries.map((e) => e.id)).toEqual(['e-secret'])
    expect(useUiStore.getState().aiByEntry[entry.id]?.summary).toBe('私密摘要')

    // Changing passcode rejects wrong old passcode and updates to new one
    expect(await useUiStore.getState().changePrivatePasscode('0000', '8888')).toBe(false)
    expect(await useUiStore.getState().changePrivatePasscode('4321', '8888')).toBe(true)
    useUiStore.getState().lockPrivate()
    expect(await useUiStore.getState().unlockPrivate('4321')).toBe(false)
    expect(await useUiStore.getState().unlockPrivate('8888')).toBe(true)

    // Moving back restores entry to timeline and reminders
    expect(await useUiStore.getState().moveFromPrivate(entry.id)).toBe(true)
    expect(useUiStore.getState().entries.map((e) => e.id)).toEqual(['e-secret'])
    expect(useUiStore.getState().privateEntries).toEqual([])
    expect(useUiStore.getState().privateCount).toBe(0)
    expect(useUiStore.getState().reminders.map((r) => r.id)).toEqual(['rem-secret'])

    // Move back to private and permanently delete (must bypass public trash)
    expect(await useUiStore.getState().moveToPrivate(entry.id)).toBe(true)
    await useUiStore.getState().deletePrivateEntry(entry.id)
    expect(useUiStore.getState().privateEntries).toEqual([])
    expect(useUiStore.getState().trashed).toEqual([])
    expect(await dexieStorage.getEntry(entry.id)).toBeUndefined()
    expect(await dexieStorage.listTrashed()).toEqual([])
  })
})
