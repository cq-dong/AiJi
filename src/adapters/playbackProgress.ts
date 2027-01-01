// Device-only history. Keep identifiers and whole seconds, never a part or its text.
const STORAGE_KEY = 'aiji:playback:v1'
const MAX_AGE = 30 * 24 * 60 * 60 * 1000
const MAX_CLIPS = 50
export const LONG_RECORDING_SECONDS = 60

type EntryKey = { ownerId: string; entryId: string }
type ClipKey = EntryKey & { mediaRef: string }
type Progress = ClipKey & { second: number; updatedAt: number }

export function resumeSecond(time: number, duration: number): number | undefined {
  if (!Number.isFinite(duration) || duration < LONG_RECORDING_SECONDS || duration - time <= 10) return
  const second = Math.floor(time)
  if (Number.isSafeInteger(second) && second > 0) return second
}

function matches(row: Progress, key: EntryKey & { mediaRef?: string }) {
  return row.ownerId === key.ownerId && row.entryId === key.entryId
    && (key.mediaRef === undefined || row.mediaRef === key.mediaRef)
}

// Newest first. Prune on reads too, without refreshing the age just for opening a note.
function history(change: (rows: Progress[]) => Progress[]): Progress[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    let parsed: unknown
    try { parsed = raw && JSON.parse(raw) } catch { /* discard corrupt history */ }
    const now = Date.now()
    const rows: Progress[] = []
    if (Array.isArray(parsed)) {
      for (const row of parsed) {
        if (!row || typeof row !== 'object') continue
        const { ownerId, entryId, mediaRef, second, updatedAt } = row
        if (![ownerId, entryId, mediaRef].every(id => typeof id === 'string' && id.length > 0)
          || !Number.isSafeInteger(second) || second <= 0 || !Number.isSafeInteger(updatedAt)
          || updatedAt > now || now - updatedAt >= MAX_AGE) continue
        rows.push({ ownerId, entryId, mediaRef, second, updatedAt })
      }
    }
    const next = change(rows).slice(0, MAX_CLIPS)
    const serialized = next.length ? JSON.stringify(next) : null
    if (serialized !== raw) {
      if (serialized === null) localStorage.removeItem(STORAGE_KEY)
      else localStorage.setItem(STORAGE_KEY, serialized)
    }
    return next
  } catch {
    // Blocked storage or quota exhaustion must never interrupt playback.
    return []
  }
}

export function readPlaybackProgress(key: ClipKey, duration: number) {
  const rows = history(list => list.filter(row => !matches(row, key) || resumeSecond(row.second, duration) !== undefined))
  return rows.find(row => matches(row, key))?.second
}

export function savePlaybackProgress(key: ClipKey, time: number, duration: number) {
  const { ownerId, entryId, mediaRef } = key
  if (!ownerId || !entryId || !mediaRef) return
  const second = resumeSecond(time, duration)
  history(rows => {
    const others = rows.filter(row => !matches(row, key))
    if (second !== undefined) others.unshift({ ownerId, entryId, mediaRef, second, updatedAt: Date.now() })
    return others
  })
}

export function clearEntryPlayback({ ownerId, entryId }: EntryKey) {
  history(rows => rows.filter(row => !matches(row, { ownerId, entryId })))
}

// Account removal and pulls that withdraw a note also invalidate progress,
// even if the user never visits that detail view again.
export function prunePlayback(ownerId: string, publicIds?: ReadonlySet<string>) {
  history(rows => rows.filter(row => row.ownerId !== ownerId || publicIds?.has(row.entryId)))
}
