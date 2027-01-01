import { normalizeBookmarks } from '@/domain/audioBookmarks'
import type { EntryPart, GeoPoint } from '@/domain/types'
import type { AudioRecordingCheckpointOptions } from '@/ports'

// Durable recording checkpoints.
//
// MediaRecorder emits a small WebM cluster every second. The capture screen used to
// keep those clusters only in a module-level array, so Android killing the WebView
// discarded the whole recording before stopAudio() ran. Each cluster is now copied
// to OPFS as it arrives (O(n), no growing-snapshot rewrites), while a tiny manifest
// in localStorage points at the contiguous cluster range. A forced kill can lose at
// most the one cluster currently being written.

const META_VERSION = 1
const META_PREFIX = 'aiji:recording-checkpoint:v1:'
const RECOVERY_DIR = 'aiji-recording-recovery-v1'

export interface RecordingCheckpointInput extends AudioRecordingCheckpointOptions {
  mime: string
  bookmarks?: number[]
}

export interface RecordingCheckpointMeta extends RecordingCheckpointInput {
  version: 1
  ref: string
  startedAt: number
  updatedAt: number
  durationSec: number
  // stopAudio can report a later time even after the chunk writer failed.
  committedDurationSec?: number
  chunkCount: number
  finalized: string
  interim: string
}

export interface RecordingCheckpointPatch {
  durationSec?: number
  chunkCount?: number
  finalized?: string
  interim?: string
  bookmarks?: number[]
  title?: string
  location?: GeoPoint
  updatedAt?: number
}

// Mirrors of the currently alive JS realm. A recording whose session is still in
// this set must not be treated as an orphan during a live rehydrate(); after a
// process kill the module reloads with an empty set and the checkpoint is recovered.
const inProcessSessions = new Set<string>()

function metaKey(sessionId: string): string {
  return `${META_PREFIX}${sessionId}`
}

function isEntryPart(value: unknown): value is EntryPart {
  if (!value || typeof value !== 'object') return false
  const part = value as Record<string, unknown>
  if (part.type === 'text') return typeof part.content === 'string'
  return (part.type === 'audio' || part.type === 'video') &&
    typeof part.ref === 'string' &&
    typeof part.durationSec === 'number'
}

// A tap can precede the OPFS write for its second. Apply the real duration
// only on recovery, once the contiguous audio prefix is known.
function pendingBookmarks(raw: unknown): number[] | undefined {
  return Array.isArray(raw) ? normalizeBookmarks(raw, Number.MAX_VALUE) : undefined
}

// The first manifest has duration zero. Only the recording mode and optional
// hint belong here, never a recognition result from an earlier clip.
function pendingMeeting(raw: unknown): AudioRecordingCheckpointOptions['meeting'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || 'turns' in raw) return
  if (!('speakerCount' in raw) || raw.speakerCount === undefined) return {}
  const count = raw.speakerCount
  if (typeof count === 'number' && Number.isInteger(count) && count >= 2 && count <= 100) {
    return { speakerCount: count }
  }
}

function parseMeta(raw: string | null): RecordingCheckpointMeta | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<RecordingCheckpointMeta> | null
    if (!value || value.version !== META_VERSION) return null
    if (
      typeof value.sessionId !== 'string' ||
      typeof value.draftId !== 'string' ||
      typeof value.ref !== 'string' ||
      typeof value.ownerId !== 'string' ||
      typeof value.mime !== 'string' ||
      typeof value.startedAt !== 'number' ||
      typeof value.updatedAt !== 'number' ||
      typeof value.durationSec !== 'number' ||
      typeof value.chunkCount !== 'number' ||
      !Array.isArray(value.baseParts) ||
      !value.baseParts.every(isEntryPart)
    ) return null
    return {
      version: META_VERSION,
      sessionId: value.sessionId,
      draftId: value.draftId,
      ref: value.ref,
      ownerId: value.ownerId,
      mime: value.mime,
      startedAt: value.startedAt,
      updatedAt: value.updatedAt,
      durationSec: Math.max(0, value.durationSec),
      committedDurationSec: typeof value.committedDurationSec === 'number' && value.committedDurationSec > 0
        ? value.committedDurationSec : undefined,
      chunkCount: Math.max(0, Math.floor(value.chunkCount)),
      baseParts: value.baseParts,
      reflectionOf: typeof value.reflectionOf === 'string' ? value.reflectionOf : undefined,
      title: typeof value.title === 'string' ? value.title : undefined,
      location: value.location && typeof value.location === 'object' ? value.location : undefined,
      finalized: typeof value.finalized === 'string' ? value.finalized : '',
      interim: typeof value.interim === 'string' ? value.interim : '',
      bookmarks: pendingBookmarks(value.bookmarks),
      meeting: pendingMeeting(value.meeting),
    }
  } catch {
    return null
  }
}

function readMeta(sessionId: string): RecordingCheckpointMeta | null {
  try {
    return parseMeta(localStorage.getItem(metaKey(sessionId)))
  } catch {
    return null
  }
}

function writeMeta(meta: RecordingCheckpointMeta): boolean {
  try {
    localStorage.setItem(metaKey(meta.sessionId), JSON.stringify(meta))
    return true
  } catch (error) {
    console.error('[recordingCheckpoint] manifest write failed', error)
    return false
  }
}

function chunkName(seq: number): string {
  return `${String(seq).padStart(8, '0')}.webm`
}

async function recoveryRoot(create: boolean): Promise<FileSystemDirectoryHandle | undefined> {
  try {
    const root = await navigator.storage?.getDirectory?.()
    if (!root) return undefined
    return create ? root.getDirectoryHandle(RECOVERY_DIR, { create: true }) : await root.getDirectoryHandle(RECOVERY_DIR)
  } catch {
    return undefined
  }
}

async function sessionDir(sessionId: string, create: boolean): Promise<FileSystemDirectoryHandle | undefined> {
  const root = await recoveryRoot(create)
  if (!root) return undefined
  try {
    return create
      ? root.getDirectoryHandle(sessionId, { create: true })
      : await root.getDirectoryHandle(sessionId)
  } catch {
    return undefined
  }
}

export function beginRecordingCheckpoint(input: RecordingCheckpointInput): boolean {
  const now = Date.now()
  const meta: RecordingCheckpointMeta = {
    version: META_VERSION,
    sessionId: input.sessionId,
    draftId: input.draftId,
    ref: `audio-${input.sessionId}`,
    ownerId: input.ownerId,
    mime: input.mime || 'audio/webm',
    startedAt: now,
    updatedAt: now,
    durationSec: 0,
    chunkCount: 0,
    baseParts: input.baseParts,
    title: input.title,
    reflectionOf: input.reflectionOf,
    location: input.location,
    finalized: input.finalized ?? '',
    interim: input.interim ?? '',
    bookmarks: pendingBookmarks(input.bookmarks),
    meeting: pendingMeeting(input.meeting),
  }
  const ok = writeMeta(meta)
  if (ok) inProcessSessions.add(input.sessionId)
  return ok
}

export function updateRecordingCheckpoint(sessionId: string, patch: RecordingCheckpointPatch): void {
  const meta = readMeta(sessionId)
  if (!meta) return
  const chunkCount = patch.chunkCount === undefined ? meta.chunkCount : Math.max(0, Math.floor(patch.chunkCount))
  writeMeta({
    ...meta,
    durationSec: patch.durationSec !== undefined ? Math.max(0, patch.durationSec) : meta.durationSec,
    committedDurationSec: chunkCount === meta.chunkCount ? meta.committedDurationSec : patch.durationSec,
    chunkCount,
    finalized: patch.finalized ?? meta.finalized,
    interim: patch.interim ?? meta.interim,
    bookmarks: pendingBookmarks(patch.bookmarks) ?? meta.bookmarks,
    title: patch.title ?? meta.title,
    location: patch.location ?? meta.location,
    updatedAt: patch.updatedAt ?? Date.now(),
  })
}

export async function writeRecordingChunk(sessionId: string, seq: number, blob: Blob): Promise<void> {
  if (!Number.isInteger(seq) || seq < 0) throw new Error('invalid recording chunk index')
  const dir = await sessionDir(sessionId, true)
  if (!dir) throw new Error('recording checkpoint storage unavailable')
  const handle = await dir.getFileHandle(chunkName(seq), { create: true })
  const writable = await handle.createWritable()
  try {
    await writable.write(blob)
    await writable.close()
  } catch (error) {
    await writable.abort().catch(() => { /* noop */ })
    throw error
  }
}

export function listRecordingCheckpoints(
  ownerId?: string,
  options: { includeInProcess?: boolean } = {},
): RecordingCheckpointMeta[] {
  const rows: RecordingCheckpointMeta[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(META_PREFIX)) continue
      const meta = parseMeta(localStorage.getItem(key))
      if (!meta) continue
      if (ownerId !== undefined && meta.ownerId !== ownerId) continue
      if (!options.includeInProcess && inProcessSessions.has(meta.sessionId)) continue
      rows.push(meta)
    }
  } catch {
    return []
  }
  return rows.sort((a, b) => a.startedAt - b.startedAt)
}

export async function readRecordingCheckpointAudio(
  meta: RecordingCheckpointMeta,
): Promise<{ blob: Blob; durationLimitSec?: number } | undefined> {
  const total = Math.min(Math.max(0, Math.floor(meta.chunkCount)), 100_000)
  if (total === 0) return undefined
  const dir = await sessionDir(meta.sessionId, false)
  if (!dir) return undefined
  const parts: Blob[] = []
  for (let seq = 0; seq < total; seq++) {
    try {
      const handle = await dir.getFileHandle(chunkName(seq))
      const file = await handle.getFile()
      if (file.size === 0) break
      parts.push(file)
    } catch {
      // Never splice across a missing cluster: later WebM clusters depend on the
      // contiguous stream before them. Recover the longest safe prefix instead.
      break
    }
  }
  if (!parts.length) return undefined
  // webCapture requests one-second clusters. Estimate the duration by count
  // only when a gap makes the end time of the last committed chunk unusable.
  const durationLimitSec = parts.length < meta.chunkCount ? parts.length : meta.committedDurationSec
  return { blob: new Blob(parts, { type: meta.mime || 'audio/webm' }), durationLimitSec }
}

export async function readRecordingCheckpointBlob(meta: RecordingCheckpointMeta): Promise<Blob | undefined> {
  return (await readRecordingCheckpointAudio(meta))?.blob
}

export async function deleteRecordingCheckpoint(sessionId: string): Promise<void> {
  try {
    localStorage.removeItem(metaKey(sessionId))
  } catch {
    // Best effort — an unavailable localStorage has no manifest to remove.
  }
  inProcessSessions.delete(sessionId)
  // Remove the per-session directory itself through its parent. If any stray chunk
  // was left after a kill, recursive deletion clears it too.
  const root = await recoveryRoot(false)
  if (root) await root.removeEntry(sessionId, { recursive: true }).catch(() => {})
}

export async function deleteRecordingCheckpointsForDraft(
  draftId: string,
  ownerId?: string,
): Promise<void> {
  const matches = listRecordingCheckpoints(ownerId, { includeInProcess: true })
    .filter((meta) => meta.draftId === draftId)
  await Promise.all(matches.map((meta) => deleteRecordingCheckpoint(meta.sessionId)))
}

// Test-only: simulate a process restart without deleting durable manifests/chunks.
export function __resetRecordingCheckpointRuntimeForTests(): void {
  inProcessSessions.clear()
}
