import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Context } from 'hono'
import type { AppEnv } from '../lib/http.js'
import { getDb, type SyncRow } from '../db/index.js'
import { errorJson } from '../lib/http.js'
import { resolveLimits, type SyncChange } from '../types.js'
import { getAccount } from '../lib/quota.js'
import { mkdirSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

const sync = new Hono<AppEnv>()

// push 接受的 kind。media 经 PUT /media/:ref 上行（自动落 kind='media' 行），
// 但 media tombstone 由 push 携带（客户端删条目时级联），故 'media' 必须在集合内。
const KINDS = new Set(['entry', 'category', 'tag', 'reminder', 'draft', 'media'])

// 媒体根：server/media/<userId>/<ref>（prod cwd=/opt/aiji → /opt/aiji/media）。
// ref 白名单字符集防路径穿越。
export const MEDIA_ROOT = resolve(process.cwd(), 'media')
const REF_RE = /^[A-Za-z0-9_.-]{1,128}$/
function isMediaRef(value: unknown): value is string {
  return typeof value === 'string' && REF_RE.test(value) && value !== '.' && value !== '..'
}
const MAX_MEDIA_BYTES = 20 * 1024 * 1024 // nginx client_max_body_size 20m 同限

const limitBody = bodyLimit({
  maxSize: MAX_MEDIA_BYTES,
  onError: (c: Context) => errorJson(c, 413, 'AUTH_413', '请求体最大 20MB'),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function hasValidParts(value: unknown): boolean {
  return Array.isArray(value) && value.every((part: unknown) => {
    if (!isRecord(part)) return false
    if (part.type === 'text') return typeof part.content === 'string'
    return (part.type === 'audio' || part.type === 'video') &&
      // Earlier entries and built-in samples used extensions in their media references.
      isMediaRef(part.ref) &&
      typeof part.durationSec === 'number' && Number.isFinite(part.durationSec) && part.durationSec >= 0 &&
      isOptionalString(part.transcript) && isOptionalString(part.caption) &&
      [part.width,part.height].every(v => v === undefined || (typeof v === 'number' && Number.isFinite(v) && v >= 0))
  })
}

// Mirror src/domain/audioBookmarks.ts in this independently built package.
const MAX_BOOKMARKS = 60
function normalizeBookmarks(raw: unknown, durationSec: unknown): number[] {
  if (!Array.isArray(raw) || typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) return []
  const seconds = new Set<number>()
  for (const mark of raw) {
    if (Number.isSafeInteger(mark) && mark >= 0 && mark < durationSec) seconds.add(mark)
    if (seconds.size === MAX_BOOKMARKS) break
  }
  return [...seconds].sort((a, b) => a - b)
}

// Mirror src/domain/meeting.ts for stored clips, independently of the speech
// provider. Missing turns mean pending. Invalid turns must never mean pending.
interface SyncedMeeting {
  speakerCount?: number
  turns?: { speaker: number; startMs: number; endMs: number; text: string }[]
  names?: Record<number, string>
}

function normalizeMeeting(raw: unknown, durationSec: unknown): SyncedMeeting | undefined {
  if (!isRecord(raw) || typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) return
  const meeting: SyncedMeeting = {}
  const count = raw.speakerCount
  if (count !== undefined) {
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 2 || count > 100) return
    meeting.speakerCount = count
  }
  if (raw.turns === undefined) return meeting
  if (!Array.isArray(raw.turns) || !raw.turns.length || raw.turns.length > 6000) return

  const limitMs = (Math.min(3600, durationSec) + 2) * 1000
  const speakers = new Set<number>()
  let lastStart = 0
  let length = 0
  meeting.turns = []
  for (const turn of raw.turns) {
    if (!isRecord(turn)) return
    const { speaker, startMs, endMs, text } = turn
    if (typeof speaker !== 'number' || !Number.isInteger(speaker) || speaker < 1 || speaker > 100 ||
        typeof startMs !== 'number' || !Number.isInteger(startMs) || startMs < lastStart ||
        typeof endMs !== 'number' || !Number.isInteger(endMs) || endMs <= startMs || endMs > limitMs ||
        typeof text !== 'string' || text.length > 4096 || !text.trim()) return
    length += text.length
    if (length > 160_000) return
    meeting.turns.push({ speaker, startMs, endMs, text: text.trim() })
    speakers.add(speaker)
    lastStart = startMs
  }
  if (isRecord(raw.names)) {
    for (const speaker of speakers) {
      const name = raw.names[speaker]
      if (typeof name !== 'string') continue
      const clean = name.replace(/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]+/gu, ' ').trim()
      // At most 48 UTF-16 units are needed to read 24 Unicode code points.
      if (clean) (meeting.names ??= {})[speaker] = Array.from(clean.slice(0, 48)).slice(0, 24).join('')
    }
  }
  return meeting
}

// Older servers stored unchecked optional fields. Clean the parsed payload
// on both push and pull without rejecting the recording or rewriting old rows.
function cleanAudioMetadata(kind: string, payload: unknown): unknown {
  if (!isRecord(payload)) return payload
  const item = kind === 'entry' ? payload.entry : kind === 'draft' ? payload : undefined
  if (!isRecord(item) || !Array.isArray(item.parts)) return payload
  for (const part of item.parts) {
    if (!isRecord(part)) continue
    if ('bookmarks' in part) {
      const bookmarks = part.type === 'audio' ? normalizeBookmarks(part.bookmarks, part.durationSec) : []
      if (bookmarks.length) part.bookmarks = bookmarks
      else delete part.bookmarks
    }
    if ('meeting' in part) {
      const meeting = part.type === 'audio' ? normalizeMeeting(part.meeting, part.durationSec) : undefined
      if (meeting) part.meeting = meeting
      else {
        delete part.meeting
        // Without the marker, a retry on another device could upload the
        // recording to ordinary STT. Only clear retryable states of damaged entries.
        if (kind === 'entry' && part.type === 'audio' &&
            (item.status === 'processing' || item.status === 'failed' || item.status === 'offline-pending')) {
          item.status = 'idle'
          delete item.processError
        }
      }
    }
  }
  return payload
}

function cleanAi(value: unknown, id: string): Record<string, unknown> | null {
  if (!isRecord(value) || value.entryId !== id || typeof value.id !== 'string' ||
    typeof value.category !== 'string' || !isStringArray(value.tags) || !Number.isInteger(value.version)) return null

  const rawFacets = isRecord(value.facets) ? value.facets : {}
  const facets: Record<string, unknown> = {}
  for (const key of ['mood', 'place', 'project', 'event']) {
    if (typeof rawFacets[key] === 'string') facets[key] = rawFacets[key]
  }
  if (typeof rawFacets.person === 'string') facets.person = [rawFacets.person]
  else if (isStringArray(rawFacets.person)) facets.person = rawFacets.person

  const cleaned: Record<string, unknown> = { ...value, facets }
  for (const field of ['titleSuggestion', 'summary']) {
    if (!isOptionalString(cleaned[field])) delete cleaned[field]
  }
  if (isStringArray(value.manualFields)) {
    cleaned.manualFields = value.manualFields.filter(f => ['titleSuggestion','summary','tags','category'].includes(f))
  } else delete cleaned.manualFields
  const description = value.mediaDescription
  delete cleaned.mediaDescription
  if (isRecord(description)) {
    const safe = Object.fromEntries(['images', 'videos'].flatMap((key) =>
      typeof description[key] === 'string' ? [[key, description[key]]] : []))
    if (Object.keys(safe).length) cleaned.mediaDescription = safe
  }
  const reminder = value.reminderSuggestion
  if (!isRecord(reminder) || !isTimestamp(reminder.dueAt) || typeof reminder.label !== 'string') {
    delete cleaned.reminderSuggestion
  }
  return cleaned
}

function cleanLocation(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value) || typeof value.lat !== 'number' || !Number.isFinite(value.lat) ||
    typeof value.lng !== 'number' || !Number.isFinite(value.lng)) return undefined
  return {
    lat: value.lat, lng: value.lng,
    label: typeof value.label === 'string' ? value.label : undefined,
    address: typeof value.address === 'string' ? value.address : undefined,
  }
}

function cleanPayload(ch: SyncChange): unknown {
  if (!isRecord(ch.payload)) return ch.payload
  if (ch.kind === 'entry' && isRecord(ch.payload.entry)) {
    return { entry: { ...ch.payload.entry, location: cleanLocation(ch.payload.entry.location) }, ai: cleanAi(ch.payload.ai, ch.id) }
  }
  if (ch.kind === 'draft') return { ...ch.payload, baseUpdatedAt: undefined, location: cleanLocation(ch.payload.location) }
  return ch.payload
}

function isSyncChange(ch: unknown): ch is SyncChange {
  if (!isRecord(ch) || typeof ch.kind !== 'string' || !KINDS.has(ch.kind) ||
      typeof ch.id !== 'string' || !ch.id.trim() || !isTimestamp(ch.updatedAt)) return false

  if (ch.kind === 'media') return isMediaRef(ch.id) && isTimestamp(ch.deletedAt)
  // A legacy tombstone carries no proof of the entry/draft version seen.
  if ((ch.kind === 'entry' || ch.kind === 'draft') && ch.deletedAt != null) return false
  if (ch.deletedAt !== undefined && ch.deletedAt !== null) return isTimestamp(ch.deletedAt)
  const p = ch.payload
  if (!isRecord(p)) return false

  switch (ch.kind) {
    case 'entry':
      if (p.deleteMode === 'expire' || p.deleteMode === 'permanent') {
        return isTimestamp(p.expectedUpdatedAt) && isTimestamp(p.trashedAt) &&
          (p.deleteMode !== 'expire' || Number.isSafeInteger(p.seq))
      }
      return isRecord(p.entry) && p.entry.id === ch.id && hasValidParts(p.entry.parts) &&
        (p.entry.deletedAt == null || isTimestamp(p.entry.deletedAt)) &&
        (p.entry.privateAt == null || isTimestamp(p.entry.privateAt)) &&
        (p.entry.favoriteAt == null || (isTimestamp(p.entry.favoriteAt) && /^\d{4}-\d\d-\d\dT/.test(p.entry.favoriteAt))) &&
        (p.entry.projects == null || (isStringArray(p.entry.projects) && p.entry.projects.every(name => {
          const text = name.normalize('NFKC').replace(/\s+/gu, ' ').trim()
          return [...text].length <= 48 && /[^\p{Cf} ]/u.test(text) && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(text)
        }))) &&
        isOptionalString(p.entry.reflectionOf) && isOptionalString(p.entry.title) &&
        isTimestamp(p.entry.createdAt) && isTimestamp(p.entry.updatedAt)
    case 'draft':
      if (p.deleteMode === 'discard') return isTimestamp(p.expectedUpdatedAt)
      return p.id === ch.id && hasValidParts(p.parts) && isOptionalString(p.reflectionOf) && isOptionalString(p.title) &&
        isTimestamp(p.createdAt) && isTimestamp(p.updatedAt)
    case 'category':
      return p.slug === ch.id && typeof p.label === 'string' && isStringArray(p.aliases)
    case 'tag':
      return p.slug === ch.id && typeof p.label === 'string'
    case 'reminder':
      return p.id === ch.id && typeof p.label === 'string' && isTimestamp(p.dueAt)
    default:
      return false
  }
}

function mediaPath(userId: string, ref: string): string {
  return join(MEDIA_ROOT, userId, ref)
}

// Version files have a separate namespace from user-supplied legacy refs.
// The DB pointer changes only after the new file is durable; failures leave
// the previous bytes and metadata readable. Legacy ref-named files still work.
function storedMediaPath(userId: string, ref: string, payload: string | null): string {
  const storageKey = payload ? (JSON.parse(payload) as { storageKey?: unknown }).storageKey : undefined
  return typeof storageKey === 'string' && /^[a-f0-9-]{36}$/.test(storageKey)
    ? join(MEDIA_ROOT, userId, '@versions', storageKey)
    : mediaPath(userId, ref)
}

function removeMediaFile(path: string): boolean {
  try {
    unlinkSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false
  }
  return true
}

function mediaUsage(db: ReturnType<typeof getDb>, userId: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(json_extract(payload, '$.size')), 0) AS u FROM sync_rows WHERE user_id = ? AND kind = 'media' AND deleted_at IS NULL`,
    )
    .get(userId) as { u: number }
  return row.u
}

// Include the trash. Only a row's top-level deleted_at is a tombstone.
const liveMediaRefs = `SELECT DISTINCT json_extract(part.value, '$.ref') AS ref
  FROM sync_rows r, json_each(r.payload, CASE r.kind WHEN 'entry' THEN '$.entry.parts' ELSE '$.parts' END) part
  WHERE r.user_id = ? AND r.kind IN ('entry', 'draft') AND r.deleted_at IS NULL
    AND json_extract(part.value, '$.ref') IS NOT NULL`

function entryDeleteAllowed(request: Record<string, unknown>, current: SyncRow | undefined): boolean {
  if (!current) return request.deleteMode === 'permanent'
  if (current.deleted_at || !current.payload) return false
  const { entry } = JSON.parse(current.payload)
  if (!entry?.deletedAt) {
    // A local trash action and an immediate confirmation can coalesce into
    // one outbox row. Only the unchanged pre-trash version is eligible.
    return request.deleteMode === 'permanent' && isTimestamp(request.baseUpdatedAt) &&
      entry?.updatedAt === request.baseUpdatedAt
  }
  if (request.trashedAt !== entry.deletedAt || request.expectedUpdatedAt !== entry.updatedAt) return false
  return request.deleteMode === 'permanent' ||
    (request.seq === current.seq && Date.parse(entry.deletedAt) < Date.now() - 30 * 86400000)
}

// Legacy clients may still be promoting an offline draft into an entry.
// Release quota immediately. Withhold the media tombstone from old clients
// until the grace period ends, so their last local file remains usable.
const MEDIA_GRACE_MS = 30 * 86_400_000
function reapMedia(db: ReturnType<typeof getDb>, userId?: string) {
  const expired = new Date(Date.now() - MEDIA_GRACE_MS).toISOString()
  const eligible = db.prepare(`SELECT * FROM sync_rows WHERE kind='media' AND deleted_at < ?
    AND payload IS NOT NULL AND (? IS NULL OR user_id=?) ORDER BY deleted_at LIMIT 40`)
  const unlink = db.prepare(`DELETE FROM sync_rows WHERE seq=? AND deleted_at IS NOT NULL`)
  const publish = db.prepare(`INSERT INTO sync_rows(user_id,kind,id,payload,updated_at,deleted_at)
    VALUES (?, 'media', ?, NULL, ?, ?)`)
  const referenced = db.prepare(`SELECT 1 FROM (${liveMediaRefs}) WHERE ref=?`)
  db.transaction(() => {
    for (const row of eligible.all(expired, userId ?? null, userId ?? null) as SyncRow[]) {
      if (!row.payload || !isMediaRef(row.id) || !isMediaRef(row.user_id) ||
          referenced.get(row.user_id,row.id)) continue
      const data = JSON.parse(row.payload)
      if (data.retired !== true || !removeMediaFile(storedMediaPath(row.user_id,row.id,row.payload))) continue
      unlink.run(row.seq)
      publish.run(row.user_id,row.id,new Date().toISOString(),row.deleted_at)
    }
  }).immediate()
}

if (process.env.NODE_ENV !== 'test') {
  setInterval(() => {
    try { reapMedia(getDb()) }
    catch { console.warn('[sync] media cleanup deferred') }
  }, 60 * 60_000).unref()
}

// POST /api/sync/push — LWW for edits. Destructive cascades are derived from
// accepted cloud rows and checked against the final state of this batch.
// 删+插（同事务）让 seq 换新值——pull 游标才能观测到本次变更（UPDATE 不换 rowid）。
sync.on('POST', ['/push', '/push-guarded'], limitBody, async (c) => {
  const userId = c.get('userId') as string
  const body = (await c.req.json().catch(() => null)) as { changes?: unknown[] } | null
  if (!Array.isArray(body?.changes) || body.changes.length === 0) {
    return errorJson(c, 400, 'AUTH_400', 'changes 必填')
  }
  if (body.changes.length > 200) return errorJson(c, 400, 'AUTH_400', '单批最多 200 条')
  // 账号存在性校验：JWT 是 stateless 的，注销后旧 token 仍能验签，故在此显式查库。
  if (!getAccount(userId)) return errorJson(c, 401, 'AUTH_401', '账号不存在')
  const db = getDb()
  const rejected: { kind: string; id: string }[] = []
  const mediaToDelete = new Set<string>()
  const find = db.prepare('SELECT * FROM sync_rows WHERE user_id = ? AND kind = ? AND id = ?')
  const remove = db.prepare('DELETE FROM sync_rows WHERE user_id = ? AND kind = ? AND id = ?')
  const insert = db.prepare(
    'INSERT INTO sync_rows (user_id, kind, id, payload, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const replace = (kind: string, id: string, payload: string | null, updatedAt: string, deletedAt?: string) => {
    remove.run(userId, kind, id)
    insert.run(userId, kind, id, payload, updatedAt, deletedAt ?? null)
  }
  const tx = db.transaction((changes: unknown[]) => {
    const sources = new Set<string>()
    const withdrawn = new Set<string>()
    const removedEntries = new Set<string>()
    const media = new Map<string, SyncChange | null>()
    const collectParts = (parts: unknown) => {
      if (!Array.isArray(parts)) return
      for (const part of parts) {
        if (!isMediaRef(part?.ref)) continue
        withdrawn.add(part.ref)
        if (!media.has(part.ref)) media.set(part.ref, null)
      }
    }
    const now = new Date().toISOString()
    for (const ch of changes) {
      if (!isSyncChange(ch)) {
        const raw = isRecord(ch) ? ch : {}
        rejected.push({
          kind: typeof raw.kind === 'string' ? raw.kind : '',
          id: typeof raw.id === 'string' ? raw.id : '',
        })
        continue
      }
      if (ch.kind === 'media') {
        if (media.get(ch.id)) rejected.push({ kind: ch.kind, id: ch.id })
        else media.set(ch.id, ch)
        continue
      }
      const existing = find.get(userId, ch.kind, ch.id) as SyncRow | undefined
      const prior = existing?.payload ? JSON.parse(existing.payload) : undefined
      const p = isRecord(ch.payload) ? ch.payload : {}
      const reject = () => rejected.push({ kind: ch.kind, id: ch.id })
      if (ch.kind === 'entry' && (p.deleteMode === 'expire' || p.deleteMode === 'permanent')) {
        if (!entryDeleteAllowed(p, existing)) { reject(); continue }
        replace('entry', ch.id, null, now, now)
        removedEntries.add(ch.id)
        collectParts(prior?.entry?.parts)
        continue
      }
      if (ch.kind === 'draft' && p.deleteMode === 'discard') {
        if (existing?.deleted_at || (existing && prior?.updatedAt !== p.expectedUpdatedAt &&
            (!isTimestamp(p.baseUpdatedAt) || prior?.updatedAt !== p.baseUpdatedAt))) {
          reject()
          continue
        }
        replace('draft', ch.id, null, now, now)
        collectParts(prior?.parts)
        continue
      }
      // The envelope timestamp is the sender's queue time, not the version
      // they saw. Guard both directions, including legacy edits to trash.
      // A first import can create a trashed row without replacing anything.
      if (ch.kind === 'entry' && prior?.entry && isRecord(p.entry)) {
        const trash = prior.entry.deletedAt || p.entry.deletedAt
        // Reclassifying an entry on older clients changed only EntryAi.
        // Applying an independent star/project update must not roll it back.
        if (p.libraryOnly === true) {
          if (trash || prior.entry.privateAt || p.entry.privateAt || prior.entry.updatedAt !== p.baseUpdatedAt) {
            reject()
            continue
          }
          Object.assign(p, { entry: { ...prior.entry, updatedAt: p.entry.updatedAt,
            favoriteAt: p.entry.favoriteAt, projects: p.entry.projects }, ai: prior.ai })
        }
        // Legacy clients can send full stale snapshots when only the analysis
        // changed. Never let those writes unlock or strip curated records.
        const protectedChange = prior.entry.privateAt !== p.entry.privateAt ||
          prior.entry.favoriteAt !== p.entry.favoriteAt ||
          JSON.stringify(prior.entry.projects ?? []) !== JSON.stringify(p.entry.projects ?? [])
        if ((trash || protectedChange || p.baseUpdatedAt !== undefined) &&
            (!isTimestamp(p.baseUpdatedAt) || p.baseUpdatedAt !== prior.entry.updatedAt)) {
          reject()
          continue
        }
      }
      if (ch.kind === 'draft' && prior && p.baseUpdatedAt !== undefined && p.baseUpdatedAt !== prior.updatedAt) {
        reject()
        continue
      }
      if (ch.kind === 'reminder' && ch.deletedAt && prior?.entryId && p.standalone !== true) {
        const parent = find.get(userId, 'entry', prior.entryId) as SyncRow | undefined
        if (parent && !parent.deleted_at) { reject(); continue }
      }
      if (existing) {
        const existTs = new Date(existing.updated_at).getTime()
        const inTs = new Date(ch.updatedAt).getTime()
        const inTomb = !!ch.deletedAt
        const existTomb = !!existing.deleted_at
        const incomingWins = inTomb !== existTomb ? inTomb : inTs > existTs
        if (!incomingWins) {
          rejected.push({ kind: ch.kind, id: ch.id })
          continue
        }
      }
      if (ch.kind === 'draft') collectParts(prior?.parts)
      if (ch.kind === 'entry') collectParts(prior?.entry?.parts)
      const parts = ch.kind === 'entry' && isRecord(p.entry) ? p.entry.parts : ch.kind === 'draft' ? p.parts : undefined
      if (Array.isArray(parts)) for (const part of parts) if (isMediaRef(part?.ref)) sources.add(part.ref)
      const payload = ch.deletedAt ? null : JSON.stringify(cleanAudioMetadata(ch.kind, cleanPayload(ch)))
      replace(ch.kind, ch.id, payload, ch.updatedAt, ch.deletedAt)
    }
    if (removedEntries.size) {
      const linked = db.prepare(`SELECT id, json_extract(payload, '$.entryId') AS entryId FROM sync_rows
        WHERE user_id = ? AND kind = 'reminder' AND deleted_at IS NULL`).all(userId) as { id: string; entryId: string }[]
      for (const row of linked) if (removedEntries.has(row.entryId)) replace('reminder', row.id, null, now, now)
    }
    for (const ref of sources) {
      const pending = find.get(userId,'media',ref) as SyncRow | undefined
      if (!pending?.deleted_at || !pending.payload) continue
      const data = JSON.parse(pending.payload)
      if (data.retired !== true) continue
      delete data.retired
      replace('media', ref, JSON.stringify(data), now)
    }
    if (!media.size) return
    const live = db.prepare(liveMediaRefs).all(userId) as { ref: string }[]
    const refs = new Set(live.map(row => row.ref))
    for (const [ref, request] of media) {
      const current = find.get(userId, 'media', ref) as SyncRow | undefined
      if (refs.has(ref) || current?.deleted_at) {
        if (request) rejected.push({ kind: 'media', id: ref })
        continue
      }
      if (withdrawn.has(ref) && current?.payload) {
        replace('media', ref, JSON.stringify({ ...JSON.parse(current.payload), retired: true }), now, now)
      } else {
        replace('media', ref, null, now, now)
        if (current || request) mediaToDelete.add(storedMediaPath(userId, ref, current?.payload ?? null))
      }
    }
  })
  tx.immediate(body.changes)
  for (const path of mediaToDelete) removeMediaFile(path)
  return c.json({ applied: body.changes.length - rejected.length, rejected })
})

// GET /api/sync/pull?since=<seq>&limit=200 — 游标增量拉取（含 tombstone 与 kind='media' 行）。
sync.get('/pull', (c) => {
  const userId = c.get('userId') as string
  if (!getAccount(userId)) return errorJson(c, 401, 'AUTH_401', '账号不存在')
  const since = Number(c.req.query('since') ?? '0')
  const requestedLimit = Number(c.req.query('limit') ?? '200')
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
    return errorJson(c, 400, 'AUTH_400', 'since 或 limit 非法')
  }
  const limit = Math.min(requestedLimit, 500)
  const db = getDb()
  const rows = db
    .prepare(`SELECT * FROM sync_rows WHERE user_id = ? AND seq > ?
      AND NOT (kind='media' AND deleted_at IS NOT NULL AND payload IS NOT NULL)
      ORDER BY seq ASC LIMIT ?`)
    .all(userId, since, limit + 1) as SyncRow[]
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const changes = page.map((r) => ({
    seq: r.seq,
    kind: r.kind as SyncChange['kind'],
    id: r.id,
    payload: r.payload ? cleanAudioMetadata(r.kind, JSON.parse(r.payload)) : undefined,
    updatedAt: r.updated_at,
    deletedAt: r.deleted_at ?? undefined,
  }))
  const cursor = page.length > 0 ? page[page.length - 1].seq : since
  return c.json({ changes, cursor, hasMore })
})

// GET /api/sync/status — 存储用量（kind='media' 未 tombstone 行 payload.size 求和）+ 套餐上限。
sync.get('/status', (c) => {
  const userId = c.get('userId') as string
  const db = getDb()
  try { reapMedia(db,userId) } catch { console.warn('[sync] cleanup retry pending') }
  const row = {u: mediaUsage(db,userId)}
  const account = getAccount(userId)
  if (!account) return errorJson(c, 401, 'AUTH_401', '账号不存在')
  return c.json({ usedBytes: row.u, limitBytes: resolveLimits(account).storageLimitBytes })
})

// PUT /api/sync/media/:ref — raw body 直传。配额按套餐 storageLimitBytes；覆盖同 ref 只计增量。
sync.put('/media/:ref', limitBody, async (c) => {
  const userId = c.get('userId') as string
  const ref = c.req.param('ref')
  if (!isMediaRef(ref)) return errorJson(c, 400, 'AUTH_400', 'ref 非法')
  const mime = c.req.header('content-type') ?? 'application/octet-stream'
  const buf = Buffer.from(await c.req.arrayBuffer())
  if (buf.length === 0) return errorJson(c, 400, 'AUTH_400', '空文件')
  if (buf.length > MAX_MEDIA_BYTES) return errorJson(c, 400, 'AUTH_400', '单文件最大 20MB')
  const db = getDb()
  const storageKey = randomUUID()
  const path = join(MEDIA_ROOT, userId, '@versions', storageKey)
  const now = new Date().toISOString()
  let previousPath: string | undefined
  let rejection: { status: number; message: string } | undefined
  try {
    // Lock before checking account, tombstone and quota. Multiple server
    // processes cannot both admit uploads against the same remaining capacity.
    db.transaction(() => {
      const account = getAccount(userId)
      if (!account) { rejection = { status: 401, message: '账号不存在' }; return }
      const existing = db
        .prepare(`SELECT payload, deleted_at FROM sync_rows WHERE user_id = ? AND kind = 'media' AND id = ?`)
        .get(userId, ref) as Pick<SyncRow, 'payload' | 'deleted_at'> | undefined
      // An orphaned late PUT stays fenced. A device which has since published
      // a new reference (e.g. offline draft promotion) may repair its original.
      if (existing?.deleted_at && !db.prepare(`SELECT 1 FROM (${liveMediaRefs}) WHERE ref = ?`).get(userId, ref)) {
        rejection = { status: 410, message: '媒体已删除' }
        return
      }
      const limit = resolveLimits(account).storageLimitBytes
      const oldSize = existing?.payload ? (JSON.parse(existing.payload) as { size?: number }).size ?? 0 : 0
      if (limit >= 0 && mediaUsage(db, userId) - oldSize + buf.length > limit) {
        rejection = { status: 403, message: '云存储空间不足，请升级套餐' }
        return
      }
      previousPath = existing && !existing.deleted_at ? storedMediaPath(userId, ref, existing.payload) : undefined
      mkdirSync(join(MEDIA_ROOT, userId, '@versions'), { recursive: true, mode: 0o700 })
      writeFileSync(path, buf, { flag: 'wx', mode: 0o600, flush: true })
      db.prepare(`DELETE FROM sync_rows WHERE user_id = ? AND kind = 'media' AND id = ?`).run(userId, ref)
      db.prepare(
        `INSERT INTO sync_rows (user_id, kind, id, payload, updated_at, deleted_at) VALUES (?, 'media', ?, ?, ?, NULL)`,
      ).run(userId, ref, JSON.stringify({ ref, mime, size: buf.length, storageKey }), now)
    }).immediate()
  } catch (error) {
    removeMediaFile(path)
    throw error
  }
  if (rejection) return errorJson(c, rejection.status, `AUTH_${rejection.status}`, rejection.message)
  if (previousPath) removeMediaFile(previousPath)
  return c.json({ ok: true, size: buf.length })
})

// GET /api/sync/media/:ref — 按行存在且未 tombstone 才发文件。
sync.get('/media/:ref', (c) => {
  const userId = c.get('userId') as string
  const ref = c.req.param('ref')
  if (!isMediaRef(ref)) return errorJson(c, 400, 'AUTH_400', 'ref 非法')
  if (!getAccount(userId)) return errorJson(c, 401, 'AUTH_401', '账号不存在')
  const db = getDb()
  const row = db
    .prepare(`SELECT payload FROM sync_rows WHERE user_id = ? AND kind = 'media' AND id = ? AND deleted_at IS NULL`)
    .get(userId, ref) as { payload: string } | undefined
  if (!row) return errorJson(c, 404, 'AUTH_404', '媒体不存在')
  let buf: Buffer
  try {
    buf = readFileSync(storedMediaPath(userId, ref, row.payload))
  } catch {
    return errorJson(c, 404, 'AUTH_404', '媒体文件缺失')
  }
  const mime = (JSON.parse(row.payload) as { mime?: string }).mime ?? 'application/octet-stream'
  return c.body(new Uint8Array(buf), 200, { 'Content-Type': mime })
})

export default sync
