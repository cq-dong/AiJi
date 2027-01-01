import { normalizeBookmarks } from '@/domain/audioBookmarks'
import { normalizeMeeting } from '@/domain/meeting'
import type { Draft, Entry, EntryPart } from '@/domain/types'
import {
  deleteRecordingCheckpoint,
  listRecordingCheckpoints,
  readRecordingCheckpointAudio,
  type RecordingCheckpointMeta,
} from '@/adapters/recordingCheckpoint'

export interface RecordingRecoveryStorage {
  saveMedia(ref: string, blob: Blob): Promise<void>
  getMedia(ref: string): Promise<Blob | undefined>
  listEntries(): Promise<Entry[]>
  getDraft(id: string): Promise<Draft | undefined>
  saveDraft(draft: Draft): Promise<unknown>
}

function transcriptOf(meta: RecordingCheckpointMeta): string {
  return `${meta.finalized}${meta.interim}`.trim()
}

function recoveredPartOf(
  meta: RecordingCheckpointMeta,
  previous?: Exclude<EntryPart, { type: 'text' }>,
  durationLimitSec?: number,
): EntryPart {
  const bookmarks = meta.bookmarks ?? (previous?.type === 'audio' ? previous.bookmarks : undefined)
  // Match normal capture: a tap in the last fractional second is still valid.
  const round = bookmarks?.length ? Math.ceil : Math.round
  const fullDuration = Math.max(1, round(meta.durationSec), previous?.durationSec ?? 0)
  const durationSec = durationLimitSec === undefined
    ? fullDuration : Math.min(fullDuration, Math.max(1, round(durationLimitSec)))
  // The next capture may already hold a corrected transcript for this clip.
  // Keep it even if a gap invalidates the accompanying turn timestamps.
  const meetingText = previous?.type === 'audio' && previous.meeting ? previous.transcript : undefined
  return {
    // A later capture snapshot can already contain a result for this ref.
    ...(meta.meeting && { meeting: meta.meeting }),
    ...(previous ?? { type: 'audio', ref: meta.ref }),
    durationSec,
    ...(bookmarks && { bookmarks }),
    transcript: meetingText || transcriptOf(meta) || previous?.transcript || '',
    mime: meta.mime || previous?.mime || 'audio/webm',
    mediaType: 'audio',
  }
}

async function recoverGroup(storage: RecordingRecoveryStorage, group: RecordingCheckpointMeta[]): Promise<Draft | undefined> {
  const ordered = [...group].sort((a, b) => a.startedAt - b.startedAt)
  const latest = ordered[ordered.length - 1]
  if (!latest) return undefined
  // A kill between saveEntry() and checkpoint cleanup is already committed; never
  // resurrect it as a second draft. Only the newest recording ref is decisive.
  const entries = await storage.listEntries()
  if (entries.some((entry) => entry.parts.some((part) =>
    (part.type === 'audio' || part.type === 'video') && part.ref === latest.ref,
  ))) {
    await Promise.all(ordered.map((meta) => deleteRecordingCheckpoint(meta.sessionId)))
    return undefined
  }
  const parts: EntryPart[] = [...latest.baseParts]

  // The newest checkpoint contains the capture state at the start of its recording,
  // including refs of earlier recordings from the same capture. Persist every
  // cluster-backed ref that snapshot actually references.
  for (const meta of ordered) {
    const index = parts.findIndex(part => part.type !== 'text' && part.ref === meta.ref)
    if (index < 0 && meta.sessionId !== latest.sessionId) continue
    const previous = parts[index]
    const audio = await readRecordingCheckpointAudio(meta)
    // The full recording may already be durable if the process died during
    // saveDraft. Never replace it with a shorter prefix (or text alone).
    const savedSize = (await storage.getMedia(meta.ref))?.size ?? 0
    if (audio && audio.blob.size > savedSize) await storage.saveMedia(meta.ref, audio.blob)
    if (!audio && !savedSize && !previous) {
      const transcript = transcriptOf(meta)
      if (transcript) parts.push({ type: 'text', content: transcript, mediaType: 'text' })
      continue
    }
    const limit = audio && savedSize <= audio.blob.size ? audio.durationLimitSec : undefined
    const part = recoveredPartOf(meta, previous?.type === 'text' ? undefined : previous, limit)
    if (index < 0) parts.push(part)
    else parts[index] = part
  }

  // This also covers audio from a resumed draft without its own checkpoint.
  for (const part of parts) {
    if ('meeting' in part) {
      const meeting = part.type === 'audio' ? normalizeMeeting(part.meeting, part.durationSec) : undefined
      if (meeting) part.meeting = meeting
      else delete part.meeting
    }
    if ('bookmarks' in part) {
      const bookmarks = part.type === 'audio' ? normalizeBookmarks(part.bookmarks, part.durationSec) : []
      if (bookmarks.length) part.bookmarks = bookmarks
      else delete part.bookmarks
    }
  }

  if (parts.length === 0) {
    await Promise.all(ordered.map((meta) => deleteRecordingCheckpoint(meta.sessionId)))
    return undefined
  }

  const existing = await storage.getDraft(latest.draftId)
  const latestUpdatedAt = new Date(latest.updatedAt)
  // A kill between saving the draft and removing the manifest must not overwrite
  // edits made to that already-persisted draft on a later launch.
  if (existing && Date.parse(existing.updatedAt) > latest.updatedAt) {
    await Promise.all(ordered.map((meta) => deleteRecordingCheckpoint(meta.sessionId)))
    return existing
  }

  const draft: Draft = {
    id: latest.draftId,
    parts,
    reflectionOf: latest.reflectionOf,
    title: latest.title ?? existing?.title,
    location: latest.location ?? existing?.location,
    createdAt: existing?.createdAt ?? new Date(ordered[0]!.startedAt).toISOString(),
    updatedAt: latestUpdatedAt.toISOString(),
  }
  await storage.saveDraft(draft)
  await Promise.all(ordered.map((meta) => deleteRecordingCheckpoint(meta.sessionId)))
  return draft
}

/**
 * Rebuild interrupted or not-yet-committed recordings for the active owner.
 * Checkpoints belonging to another account stay untouched until that account
 * returns. Every failure is isolated per draft so a damaged checkpoint cannot
 * block app hydration or other recoverable drafts.
 */
export async function recoverInterruptedRecordings(
  storage: RecordingRecoveryStorage,
  ownerId: string,
): Promise<Draft[]> {
  if (!ownerId) return []
  const groups = new Map<string, RecordingCheckpointMeta[]>()
  for (const meta of listRecordingCheckpoints(ownerId)) {
    const bucket = groups.get(meta.draftId)
    if (bucket) bucket.push(meta)
    else groups.set(meta.draftId, [meta])
  }

  const recovered: Draft[] = []
  for (const group of groups.values()) {
    try {
      const draft = await recoverGroup(storage, group)
      if (draft) recovered.push(draft)
    } catch (error) {
      console.error('[recordingRecovery] checkpoint recovery failed; keeping it for retry', error)
    }
  }
  return recovered
}
