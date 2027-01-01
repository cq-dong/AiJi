import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { db } from '@/data/db'
import { dexieStorage } from '@/adapters/dexieStorage'
import { setCurrentOwner } from '@/app/currentOwner'
import { useUiStore } from '@/app/store'
import type { Entry } from '@/domain/types'
import { libraryFields, projectsOf, projectKey, validProjectName } from '@/domain/library'

const now = '2026-12-31T08:00:00Z'
const state = useUiStore.getState
const note = (id: string, fields: Partial<Entry> = {}): Entry => ({
  id, createdAt: now, updatedAt: now, title: id, parts: [{ type: 'text', content: id }], status: 'ready', ...fields,
})
beforeEach(async () => {
  db.close()
  await Dexie.delete('aiji')
  await db.open()
  setCurrentOwner('user')
  await dexieStorage.listEntries()
  await db.entries.clear() // remove development fixtures before setting up the isolated sample
  const entries = [
    note('one', { parts: [{ type: 'audio', ref: 'recording', transcript: 'original', durationSec: 128 }], aiId: 'analysis' }),
    note('two'), note('three'),
  ]
  for (const e of [...entries, note('secret', { privateAt: now }), note('trash', { deletedAt: now })]) {
    await dexieStorage.saveEntry(e)
  }
  await db.syncOutbox.clear()
  useUiStore.setState({ entries: await dexieStorage.listEntries(), hydrated: true })
})
afterEach(() => {
  setCurrentOwner('local')
  vi.restoreAllMocks()
})

it('preserves the original recording, analysis and note order across curation, refetch and removal', async () => {
  await state().setFavorite('one', true)
  await state().editProject({ type: 'create', ids: ['one', 'two'], name: '  Ａ  场  ' })
  await state().editProject({ type: 'create', ids: ['one'], name: '采访' })
  const first = await dexieStorage.getEntry('one')
  expect(first).toMatchObject({ aiId: 'analysis', status: 'ready', favoriteAt: expect.any(String), createdAt: now,
    projects: ['A 场', '采访'], parts: [{ ref: 'recording', transcript: 'original' }] })
  expect(state().entries.find(e => e.id === 'one')).toEqual(first)
  expect((await db.syncOutbox.toArray()).map(r => r.id).sort()).toEqual(['one', 'two'])
  await state().editProject({ type: 'add', name: 'a 场', ids: ['two', 'three'] })
  await state().editProject({ type: 'rename', name: 'a 场', to: '外景' })
  await state().editProject({ type: 'remove', name: '外景', ids: ['one'] })
  expect((await dexieStorage.getEntry('one'))?.projects).toEqual(['采访'])
  expect(projectsOf(state().entries).find(g => g.name === '外景')?.entries).toHaveLength(2)
  await state().editProject({ type: 'dissolve', name: '外景' })
  await state().setFavorite('one', false)
  expect((await dexieStorage.getEntry('one'))?.favoriteAt).toBeUndefined()
  const active = await dexieStorage.listEntries()
  expect(active).toHaveLength(3)
  expect(projectsOf(active).map(p => p.name)).toEqual(['采访'])
})

it('validates a whole selection against live storage and ignores hidden or foreign notes', async () => {
  for (const id of ['trash', 'secret', 'missing']) {
    await expect(state().setFavorite(id, true)).rejects.toThrow()
    await expect(state().editProject({ type: 'create', name: '展览', ids: ['one', id] })).rejects.toThrow()
  }
  await dexieStorage.setEntryPrivate!('one', true)
  await expect(state().setFavorite('one', true)).rejects.toThrow()
  expect((await dexieStorage.getEntry('one'))?.projects).toBeUndefined()
  setCurrentOwner('other')
  await expect(state().setFavorite('two', true)).rejects.toThrow()
  expect(projectsOf(state().entries)).toEqual([])
  expect(projectsOf([note('s', { projects: ['x'], privateAt: now }), note('t', { projects: ['y'], deletedAt: now })])).toEqual([])
})

it('rolls back the entire project and its outbox if a write fails', async () => {
  const save = dexieStorage.saveEntry.bind(dexieStorage)
  vi.spyOn(dexieStorage, 'saveEntry').mockImplementation(e => e.id === 'two' ? Promise.reject(new Error('quota')) : save(e))
  await expect(state().editProject({ type: 'create', name: '专题', ids: ['one', 'two'] })).rejects.toThrow('quota')
  expect(projectsOf(await dexieStorage.listEntries())).toEqual([])
  expect(projectsOf(state().entries)).toEqual([])
  expect(await db.syncOutbox.count()).toBe(0)
})

it('keeps distinct projects and rejects duplicate, empty, or invalid names', async () => {
  expect(projectKey(' Ｐ １ ')).toBe('p 1')
  for (const s of [' ', '\u200b', 'a\u202eb', 'a'.repeat(49)]) expect(validProjectName(s)).toBe(false)
  await state().editProject({ type: 'create', name: 'P1', ids: ['one'] })
  await expect(state().editProject({ type: 'create', name: 'ｐ1', ids: ['two'] })).rejects.toThrow()
  await state().editProject({ type: 'create', name: 'P2', ids: ['two'] })
  await expect(state().editProject({ type: 'rename', name: 'P2', to: 'P1' })).rejects.toThrow()
  await expect(state().editProject({ type: 'create', name: 'P3', ids: [] })).rejects.toThrow()
  expect(libraryFields(note('legacy', { projects: [' Ａ ', 'a', '   '], favoriteAt: 'bad' }))).toEqual({ projects: ['A'] })
})

it('keeps a different in-progress note in its own draft and persists the new reflection link on resume', async () => {
  const before = [{ type: 'text' as const, content: 'unrelated draft' }]
  useUiStore.setState({ capture: { ...useUiStore.getInitialState().capture, parts: before, hasLocalInput: true } })
  expect(await state().beginReflection('one')).toBe(true)
  expect(state().capture.reflectionOf).toBe('one')
  const previous = state().drafts[0]
  expect(previous.parts).toEqual(before)
  expect(previous.reflectionOf).toBeUndefined()
  state().addPart({ type: 'text', content: 'now' })
  await state().saveDraft()
  const linked = state().drafts[0]
  expect(linked.id).not.toBe(previous.id)
  expect((await dexieStorage.getDraft(linked.id))?.reflectionOf).toBe('one')
  await state().loadDraft(previous.id)
  expect(state().capture.reflectionOf).toBeUndefined()
  await state().loadDraft(linked.id)
  expect(state().capture.reflectionOf).toBe('one')
})

it('never replaces an unfinished title, active recording or a private source', async () => {
  const empty = useUiStore.getInitialState().capture
  useUiStore.setState({ capture: { ...empty, title: 'unfinished' } })
  expect(await state().beginReflection('one')).toBe(false)
  expect(state().capture.title).toBe('unfinished')
  useUiStore.setState({ capture: { ...empty, recording: true } })
  expect(await state().beginReflection('one')).toBe(false)
  useUiStore.setState({ capture: empty })
  expect(await state().beginReflection('secret')).toBe(false)
})

it('protects manual edits made by older versions before advancing the entry version', async () => {
  await dexieStorage.saveEntryAi({ id: 'analysis', entryId: 'one', version: 2, category: 'thought',
    tags: [], facets: {}, titleSuggestion: 'hand-edited', summary: 'curated', createdAt: '2026-12-31T08:01:00Z', modelUsed: 'fixture' })
  await state().setFavorite('one', true)
  const ai = await dexieStorage.getEntryAi('one')
  expect(ai?.manualFields).toContain('summary')
  expect(ai?.manualFields).toContain('titleSuggestion')
})

it('never saves empty input on top of the resumed draft when opening a reflection', async () => {
  useUiStore.setState({ capture: { ...useUiStore.getInitialState().capture,
    parts: [{ type: 'text', content: '上一条草稿' }] } })
  await state().saveDraft()
  const id = state().capture.resumedDraftId!
  state().setCaptureParts([{ type: 'text', content: '  ' }])
  expect(await state().beginReflection('one')).toBe(false)
  expect((await dexieStorage.getDraft(id))?.parts).toEqual([{ type: 'text', content: '上一条草稿' }])
})
