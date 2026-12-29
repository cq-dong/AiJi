// @vitest-environment node
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppEnv } from '../lib/http.js'

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('../db/index.js', () => ({ getDb }))
vi.mock('../lib/quota.js', () => ({ getAccount: () => ({ plan: 'free' }) }))
import sync, { MEDIA_ROOT } from './sync.js'

const userId = `sync-test-${randomUUID()}`
const mediaDir = join(MEDIA_ROOT, userId)
const mediaFile = join(mediaDir, 'audio-1')
const siblingFile = join(MEDIA_ROOT, `${userId}-untouched`)
const mediaFiles = () => readdirSync(mediaDir, { recursive: true, withFileTypes: true })
  .filter((file) => file.isFile()).map((file) => join(file.parentPath, file.name)).sort()
const app = new Hono<AppEnv>()
app.use('*', async (c, next) => {
  c.set('userId', userId)
  await next()
})
app.route('/api/sync', sync)

const time = '2026-11-14T00:00:00.000Z'
const draft = {
  kind: 'draft', id: 'draft-1', updatedAt: time,
  payload: { id: 'draft-1', createdAt: time, updatedAt: time, parts: [{ type: 'text', content: 'note' }] },
}
const mediaDelete = { kind: 'media', id: 'audio-1', updatedAt: time, deletedAt: time }

function push(changes: unknown[]) {
  return app.request('/api/sync/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ changes }),
  })
}

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.exec(`
    CREATE TABLE sync_rows (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT,
      updated_at TEXT NOT NULL, deleted_at TEXT, UNIQUE (user_id, kind, id)
    )
  `)
  getDb.mockReturnValue(db)

})
afterEach(() => {
  db?.close()
  rmSync(mediaDir, { recursive: true, force: true })
  rmSync(siblingFile, { force: true })
})

describe('sync push', () => {
  it('rejects unsafe media refs and forged media metadata without dropping valid rows', async () => {
    mkdirSync(mediaDir, { recursive: true })
    writeFileSync(siblingFile, 'sentinel')
    const invalid = [
      { ...mediaDelete, id: `../${userId}-untouched` },
      { kind: 'media', id: 'audio-forged', updatedAt: time, payload: { size: -100 } },
    ]
    const res = await push([...invalid, draft])
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      applied: 1, rejected: invalid.map(({ id, kind }) => ({ kind, id })),
    })
    expect(existsSync(siblingFile)).toBe(true)
  })

  it('rejects malformed changes and payload identifiers without rolling back valid rows', async () => {
    const res = await push([null, { ...draft, id: 5 }, { ...draft, id: 'other' }, draft])
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ applied: 1 })
    expect(db.prepare('SELECT id FROM sync_rows').all()).toEqual([{ id: 'draft-1' }])
  })

  it('keeps files after a rolled-back batch and deletes them on successful retry', async () => {
    mkdirSync(mediaDir, { recursive: true })
    writeFileSync(mediaFile, 'recording')
    db.exec(`
      CREATE TRIGGER simulate_failure BEFORE INSERT ON sync_rows
      WHEN NEW.kind = 'draft' BEGIN SELECT RAISE(ABORT, 'write failed'); END
    `)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await push([mediaDelete, draft])).status).toBe(500)
    } finally {
      error.mockRestore()
    }
    expect(existsSync(mediaFile)).toBe(true)
    expect(db.prepare('SELECT id FROM sync_rows').all()).toEqual([])
    db.exec('DROP TRIGGER simulate_failure')
    expect(await (await push([mediaDelete])).json()).toEqual({ applied: 1, rejected: [] })
    expect(existsSync(mediaFile)).toBe(false)
    expect(await (await push([mediaDelete])).json()).toEqual({
      applied: 0, rejected: [{ kind: 'media', id: 'audio-1' }],
    })
  })

  it('accepts older entry media references and rejects malformed AI text', async () => {
    const entry = {
      kind: 'entry', id: 'entry-1', updatedAt: time,
      payload: {
        entry: { id: 'entry-1', createdAt: time, updatedAt: time, parts: [
          { type: 'audio', ref: 'e1.opus', durationSec: 5, transcript: 'A saved note' },
        ] },
        ai: null,
      },
    }
    const invalid = {
      ...entry,
      payload: { ...entry.payload, ai: {
        id: 'ai-1', entryId: 'entry-1', category: 'notes', tags: [],
        version: 1, facets: { mood: 3 }, titleSuggestion: {},
      } },
    }
    expect(await (await push([invalid, entry])).json()).toEqual({
      applied: 1, rejected: [{ kind: 'entry', id: 'entry-1' }],
    })
  })

})

const voice = { type: 'audio', ref: 'audio-1', durationSec: 5 }
const uploadVoice = (body = 'original') => app.request('/api/sync/media/audio-1', {
  method: 'PUT', body, headers: { 'Content-Type': 'audio/opus' },
})
const note = (updatedAt: string, deletedAt?: string, id = 'note') => ({
  kind: 'entry', id, updatedAt,
  payload: { entry: { id, createdAt: time, updatedAt, deletedAt, parts: [voice] }, ai: null },
})
async function changesSince(since = 0) {
  return (await (await app.request('/api/sync/pull?since=' + since)).json()).changes
}

describe('conditional trash deletion', () => {
  const old = '2020-01-01T00:00:00.000Z'
  const restored = '2020-02-02T00:00:00.000Z'
  const late = '2099-01-01T00:00:00.000Z'
  const reminder = { kind: 'reminder', id: 'rem', updatedAt: old,
    payload: { id: 'rem', entryId: 'note', label: 'call', dueAt: time } }
  const expire = (seq: number, trashedAt = old) => ({
    kind: 'entry', id: 'note', updatedAt: late,
    payload: { deleteMode: 'expire', seq, trashedAt, expectedUpdatedAt: trashedAt },
  })
  const transition = (baseUpdatedAt: string, updatedAt: string, deletedAt?: string) => {
    const change = note(updatedAt, deletedAt)
    return { ...change, payload: { ...change.payload, baseUpdatedAt } }
  }
  const legacy = { kind: 'entry', id: 'note', updatedAt: late, deletedAt: late }

  it('protects restored contents, reminders and original against legacy purge and delayed split replays', async () => {
    await push([note(old, old), reminder])
    await uploadVoice()
    const seq = (await changesSince())[0].seq
    await push([transition(old, restored)])
    for (const stale of [legacy, expire(seq), { ...legacy, kind: 'reminder', id: 'rem' }, mediaDelete,
      { ...note(old, old), updatedAt: late }]) {
      expect(await (await push([stale])).json()).toMatchObject({ applied: 0 })
    }
    expect((await changesSince()).find((c: { id: string }) => c.id === 'note').payload.entry.deletedAt).toBeUndefined()
    expect(await (await app.request('/api/sync/media/audio-1')).text()).toBe('original')
    expect(await (await app.request('/api/sync/status')).json()).toMatchObject({ usedBytes: 8 })
  })

  it('uses the exact revision, actual trash time and server clock, even for a replay after re-trash', async () => {
    await push([note(old, old), reminder])
    const seq = (await changesSince())[0].seq
    await push([transition(old, restored), transition(restored, time, time)])
    const current = (await changesSince()).find((c: { id: string }) => c.id === 'note')
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(time) + 30 * 86400000)
    try {
      for (const stale of [legacy, expire(seq), expire(current.seq, time), expire(current.seq),
        { ...note(old, old), updatedAt: late }]) {
        expect(await (await push([stale])).json()).toMatchObject({ applied: 0 })
      }
      now.mockReturnValue(Date.parse(time) + 31 * 86400000)
      expect(await (await push([expire(seq, time)])).json()).toMatchObject({ applied: 0 })
      expect(await (await push([expire(current.seq, time)])).json()).toMatchObject({ applied: 1 })
      expect(await (await push([expire(current.seq, time)])).json()).toMatchObject({ applied: 0 })
      expect((await changesSince()).filter((r: { deletedAt?: string }) => !r.deletedAt)).toEqual([])
    } finally { now.mockRestore() }
  })

  it.each(['trash', 'restore'])('refuses stale and legacy %s without dropping the newer recording', async action => {
    const recovering = action === 'restore'
    const first = note(old, recovering ? old : undefined)
    first.payload.entry.parts = []
    await push([first])
    const current = transition(old, restored, recovering ? old : undefined)
    expect(await (await push([current])).json()).toMatchObject({ applied: 1 })
    await uploadVoice('new-voice')
    const before = await changesSince()
    const stale = note(late, recovering ? undefined : late)
    stale.payload.entry.parts = []
    for (const edit of [stale, { ...stale, payload: { ...stale.payload, baseUpdatedAt: old } }]) {
      expect(await (await push([edit, mediaDelete])).json()).toMatchObject({ applied: 0 })
      expect(await changesSince()).toEqual(before)
      expect(await (await app.request('/api/sync/media/audio-1')).text()).toBe('new-voice')
    }
    expect(await (await push([transition(restored, late, recovering ? undefined : late)])).json())
      .toMatchObject({ applied: 1 })
    expect(await (await app.request('/api/sync/media/audio-1')).text()).toBe('new-voice')
  })

  it('permits an explicit permanent delete of a freshly trashed version', async () => {
    await push([note(late, late)])
    const request = { ...expire(1, late), payload: { deleteMode: 'permanent', trashedAt: late, expectedUpdatedAt: late } }
    expect(await (await push([request])).json()).toMatchObject({ applied: 1 })
    expect((await changesSince())[0].deletedAt).toBeTruthy()
  })
})

describe('draft media lifecycle', () => {
  const recorded = { ...draft, payload: { ...draft.payload, parts: [voice, voice] } }
  const discard = { kind: 'draft', id: draft.id, updatedAt: '2026-11-15',
    payload: { deleteMode: 'discard', expectedUpdatedAt: time } }
  const usage = async () => (await (await app.request('/api/sync/status')).json()).usedBytes
  const read = () => app.request('/api/sync/media/audio-1')

  it('releases the committed version and quota once, including a retry and late PUT', async () => {
    await push([recorded])
    await uploadVoice()
    expect(await usage()).toBe(8)
    expect(await (await push([discard])).json()).toMatchObject({ applied: 1 })
    expect(await usage()).toBe(0)
    expect(mediaFiles()).toHaveLength(1)
    expect((await read()).status).toBe(404)
    expect(await (await push([discard])).json()).toMatchObject({ applied: 0 })
    expect((await uploadVoice('late')).status).toBe(410)
    expect((await changesSince()).map((r: {kind: string}) => r.kind).sort()).toEqual(['draft'])
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 86400000)
    try {
      expect(await usage()).toBe(0)
      expect(mediaFiles()).toEqual([])
      expect((await changesSince()).some((r: {kind:string})=>r.kind==='media')).toBe(true)
    } finally { clock.mockRestore() }
  })

  it('rejects blind draft deletes even with future timestamps, retaining the newer recording', async () => {
    await push([recorded])
    await uploadVoice()
    const newer = { ...recorded, updatedAt: '2026-11-16', payload: { ...recorded.payload, updatedAt: '2026-11-16' } }
    await push([newer])
    const oldClient = { kind: 'draft', id: draft.id, updatedAt: '2026-11-15', deletedAt: '2026-11-15' }
    for (const stale of [oldClient, { ...discard, updatedAt: '2099-01-01' }]) {
      expect(await (await push([stale])).json()).toMatchObject({ applied: 0 })
    }
    expect(await (await read()).text()).toBe('original')
    const before = await changesSince()
    const future = { ...oldClient, updatedAt: '2099-01-01', deletedAt: '2099-01-01' }
    expect(await (await push([future, mediaDelete])).json()).toMatchObject({ applied: 0 })
    expect(await (await push([{ ...draft, updatedAt: '2099-01-01',
      payload: { ...draft.payload, baseUpdatedAt: time } }])).json()).toMatchObject({ applied: 0 })
    expect(await changesSince()).toEqual(before)
    expect(await usage()).toBe(8)
    expect(await (await read()).text()).toBe('original')
  })

  it.each(['entry', 'trash', 'draft'])('protects a shared %s even if its metadata is last in the batch', async kind => {
    await push([recorded])
    await uploadVoice()
    const shared = kind === 'draft'
      ? { ...recorded, id: 'other', payload: { ...recorded.payload, id: 'other' } }
      : note(time, kind === 'trash' ? time : undefined)
    await push([mediaDelete, discard, shared])
    await push([mediaDelete])
    expect(await usage()).toBe(8)
    expect(await (await read()).text()).toBe('original')
    const removeLast = kind === 'draft' ? { ...discard, id: 'other' }
      : { ...note('2026-11-19'), payload: { baseUpdatedAt: time, entry: { ...note('2026-11-19').payload.entry, parts: [] } } }
    await push([removeLast])
    expect(await usage()).toBe(0)
    expect(mediaFiles()).toHaveLength(1)
    expect((await read()).status).toBe(404)
  })

  it('restores retained bytes when an old offline device promotes a discarded draft', async () => {
    await push([recorded])
    await uploadVoice()
    const guarded = await app.request('/api/sync/push-guarded',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({ changes:[discard] })})
    expect(guarded.status).toBe(200)
    expect(await usage()).toBe(0)
    expect((await read()).status).toBe(404)
    expect((await changesSince()).every((row:{kind:string})=>row.kind!=='media')).toBe(true)
    await push([note(time)])
    expect(await usage()).toBe(8)
    expect(await (await read()).text()).toBe('original')
    expect(mediaFiles()).toHaveLength(1)
  })

  it('fences a delayed first PUT and allows a later device with a live entry to repair the file', async () => {
    await push([recorded])
    await push([discard])
    expect((await uploadVoice('late')).status).toBe(410)
    await push([note(time)])
    expect((await uploadVoice()).status).toBe(200)
    await push([discard, mediaDelete])
    expect(await (await read()).text()).toBe('original')
  })

  it('does not unlink, tombstone or release quota when a media cascade fails to commit', async () => {
    await push([recorded])
    await uploadVoice()
    db.exec(`CREATE TRIGGER fail_gc BEFORE INSERT ON sync_rows WHEN NEW.kind = 'media'
      BEGIN SELECT RAISE(ABORT, 'no space'); END`)
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try { expect((await push([discard])).status).toBe(500) } finally { quiet.mockRestore() }
    expect(await (await read()).text()).toBe('original')
    expect(await usage()).toBe(8)
    db.exec('DROP TRIGGER fail_gc')
    await push([discard])
    expect(await usage()).toBe(0)
  })
})

describe('sync pull', () => {
  it.each(['since=-1', 'since=0.5', 'since=NaN', 'limit=-2', 'limit=0', 'limit=1.5'])(
    'rejects invalid cursor or limit (%s)',
    async (query) => {
      expect((await app.request('/api/sync/pull?' + query)).status).toBe(400)
    },
  )

  it('pages records without repeating or omitting them', async () => {
    await push([draft, { ...draft, id: 'draft-2', payload: { ...draft.payload, id: 'draft-2' } }])
    const first = await (await app.request('/api/sync/pull?since=0&limit=1')).json()
    expect(first).toMatchObject({ changes: [{ id: 'draft-1' }], cursor: 1, hasMore: true })
    const second = await (await app.request('/api/sync/pull?since=' + first.cursor + '&limit=1')).json()
    expect(second).toMatchObject({ changes: [{ id: 'draft-2' }], cursor: 2, hasMore: false })
  })
})

describe('media identifiers', () => {
  const upload = (body: string) => app.request('/api/sync/media/audio-1', {
    method: 'PUT', body, headers: { 'Content-Type': 'audio/opus' },
  })

  it('keeps legal legacy filenames distinct from internal version directories', async () => {
    mkdirSync(mediaDir, { recursive: true })
    writeFileSync(join(mediaDir, '.versions'), 'legacy audio')
    db.prepare(`INSERT INTO sync_rows (user_id, kind, id, payload, updated_at) VALUES (?, 'media', ?, ?, ?)`)
      .run(userId, '.versions', JSON.stringify({ mime: 'audio/opus', size: 12 }), time)
    expect((await upload('new recording')).status).toBe(200)
    expect(await (await app.request('/api/sync/media/.versions')).text()).toBe('legacy audio')
    expect(await (await app.request('/api/sync/media/audio-1')).text()).toBe('new recording')
  })

  it('preserves the previous file and quota when an overwrite cannot commit', async () => {
    expect((await upload('old recording')).status).toBe(200)
    const files = mediaFiles()
    const before = db.prepare('SELECT * FROM sync_rows').all()
    db.exec(`CREATE TRIGGER media_failure BEFORE INSERT ON sync_rows
      WHEN NEW.kind = 'media' BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await upload('replacement audio')).status).toBe(500)
    } finally { quiet.mockRestore() }
    expect(db.prepare('SELECT * FROM sync_rows').all()).toEqual(before)
    expect(await (await app.request('/api/sync/media/audio-1')).text()).toBe('old recording')
    expect(mediaFiles()).toEqual(files)
    expect(await (await app.request('/api/sync/status')).json()).toMatchObject({ usedBytes: 13 })
  })

  it('cleans superseded files and deletes the committed version with its tombstone', async () => {
    await upload('original')
    const before = mediaFiles()
    await upload('replacement')
    expect(mediaFiles()).toHaveLength(1)
    expect(mediaFiles()).not.toEqual(before)
    expect(await (await app.request('/api/sync/media/audio-1')).text()).toBe('replacement')
    await push([{ ...mediaDelete, updatedAt: '2099-01-01', deletedAt: '2099-01-01' }])
    expect(mediaFiles()).toEqual([])
    expect((await app.request('/api/sync/media/audio-1')).status).toBe(404)
  })

  it('does not resurrect deleted media when an upload finishes late', async () => {
    await upload('original')
    await push([mediaDelete])
    expect((await upload('late upload')).status).toBe(410)
    expect((await app.request('/api/sync/media/audio-1')).status).toBe(404)
    expect(mediaFiles()).toEqual([])
  })

  it('treats a missing legacy filename with an extension as missing media', async () => {
    const res = await app.request('/api/sync/media/e1.opus')
    expect(res.status).toBe(404)
  })

  it('accepts a media filename with an extension and refuses an encoded traversal', async () => {
    const put = await app.request('/api/sync/media/clip.opus', {
      method: 'PUT', body: 'sound', headers: { 'Content-Type': 'audio/opus' },
    })
    expect(put.status).toBe(200)
    const get = await app.request('/api/sync/media/clip.opus')
    expect(await get.text()).toBe('sound')
    expect((await app.request('/api/sync/media/%2E%2E%2Fclip.opus')).status).toBe(400)
  })
})

it('keeps the entry body when an optional AI field has a legacy or invalid shape', async () => {
  const entry = { id: 'note-ai', createdAt: time, updatedAt: time, status: 'ready',
    parts: [{ type: 'text', content: '正文应保留' }], location: {} }
  const ai = { id: 'ai-1', entryId: entry.id, version: 1, category: 'general', tags: [],
    facets: { person: '张三', mood: null, place: '北京' }, mediaDescription: { images: 7 }, summary: '摘要' }
  const res = await push([{ kind: 'entry', id: entry.id, updatedAt: time, payload: { entry, ai } }])
  expect(await res.json()).toEqual({ applied: 1, rejected: [] })
  const row = db.prepare("SELECT payload FROM sync_rows WHERE id = ?").get(entry.id) as { payload: string }
  const synced = JSON.parse(row.payload)
  expect(synced.entry.parts).toEqual(entry.parts)
  expect(synced.entry.location).toBeUndefined()
  expect(synced.ai.facets).toEqual({ person: ['张三'], place: '北京' })
  expect(synced.ai.mediaDescription).toBeUndefined()
})

it('keeps identical refs and quota separate across cloud accounts', async () => {
  const other = userId + '-other'
  const recorded = { ...draft, payload: { ...draft.payload, parts: [voice] } }
  await push([recorded])
  await uploadVoice()
  const add = db.prepare('INSERT INTO sync_rows (user_id, kind, id, payload, updated_at) VALUES (?, ?, ?, ?, ?)')
  add.run(other, 'draft', draft.id, JSON.stringify(recorded.payload), time)
  add.run(other, 'media', voice.ref, JSON.stringify({ ref: voice.ref, size: 12 }), time)
  await push([{ kind: 'draft', id: draft.id, updatedAt: time, payload: { deleteMode: 'discard', expectedUpdatedAt: time } }])
  expect(await (await app.request('/api/sync/status')).json()).toMatchObject({ usedBytes: 0 })
  expect(db.prepare('SELECT COUNT(*) AS n FROM sync_rows WHERE user_id = ? AND deleted_at IS NULL').get(other))
    .toEqual({ n: 2 })
})

it('accepts valid privateAt timestamps on entries and rejects invalid ones', async () => {
  const entry = {
    id: 'note-private',
    createdAt: time,
    updatedAt: time,
    privateAt: time,
    status: 'ready',
    parts: [{ type: 'text', content: '私密记录' }],
  }
  const okRes = await push([{ kind: 'entry', id: entry.id, updatedAt: time, payload: { entry, ai: null } }])
  expect(okRes.status).toBe(200)
  expect(await okRes.json()).toEqual({ applied: 1, rejected: [] })
  const row = db.prepare('SELECT payload FROM sync_rows WHERE id = ?').get(entry.id) as { payload: string }
  expect(JSON.parse(row.payload).entry.privateAt).toBe(time)

  const badRes = await push([{
    kind: 'entry',
    id: 'note-private-bad',
    updatedAt: time,
    payload: { entry: { ...entry, id: 'note-private-bad', privateAt: 'not-a-timestamp' }, ai: null },
  }])
  expect(badRes.status).toBe(200)
  expect(await badRes.json()).toEqual({ applied: 0, rejected: [{ kind: 'entry', id: 'note-private-bad' }] })
})
