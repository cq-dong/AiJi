import type { Draft, Entry, EntryPart } from '@/domain/types'
import {
  deleteRecordingCheckpoint,
  listRecordingCheckpoints,
  readRecordingCheckpointBlob,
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

function audioPartOf(meta: RecordingCheckpointMeta, transcript: string): EntryPart {
  return {
    type: 'audio',
    ref: meta.ref,
    durationSec: Math.max(1, Math.round(meta.durationSec)),
    transcript,
    mime: meta.mime || 'audio/webm',
    mediaType: 'audio',
  }
}

function updateRecoveredPart(parts: EntryPart[], meta: RecordingCheckpointMeta): void {
  const transcript = transcriptOf(meta)
  const index = parts.findIndex((part) => (part.type === 'audio' || part.type === 'video') && part.ref === meta.ref)
  if (index < 0) return
  const part = parts[index]
  if (!part || part.type === 'text') return
  parts[index] = {
    ...part,
    durationSec: Math.max(part.durationSec, Math.max(1, Math.round(meta.durationSec))),
    transcript: transcript || part.transcript,
    mime: meta.mime || part.mime,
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
  const latestTranscript = transcriptOf(latest)
  let latestHasBlob = false

  // The newest checkpoint contains the capture state at the start of its recording,
  // including refs of earlier recordings from the same capture. Persist every
  // cluster-backed ref that snapshot actually references.
  for (const meta of ordered) {
    const isLatest = meta.sessionId === latest.sessionId
    const referenced = isLatest || parts.some((part) =>
      (part.type === 'audio' || part.type === 'video') && part.ref === meta.ref,
    )
    if (!referenced) continue
    const blob = await readRecordingCheckpointBlob(meta)
    if (blob?.size) {
      await storage.saveMedia(meta.ref, blob)
      if (isLatest) latestHasBlob = true
    }
    if (!isLatest) updateRecoveredPart(parts, meta)
  }

  const latestAlreadyPresent = parts.some((part) =>
    (part.type === 'audio' || part.type === 'video') && part.ref === latest.ref,
  )
  if (!latestAlreadyPresent) {
    if (latestHasBlob) {
      parts.push(audioPartOf(latest, latestTranscript))
    } else if (latestTranscript) {
      parts.push({ type: 'text', content: latestTranscript, mediaType: 'text' })
    } else if (await storage.getMedia(latest.ref)) {
      parts.push(audioPartOf(latest, latestTranscript))
    }
  } else if (latestHasBlob) {
    updateRecoveredPart(parts, latest)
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
