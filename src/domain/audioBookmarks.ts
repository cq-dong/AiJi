export const MAX_BOOKMARKS = 60

// Markers are whole seconds from the start of this clip, not wall-clock dates.
// Invalid or truncated markers never prevent the recording itself being played.
export function normalizeBookmarks(raw: unknown, durationSec: number): number[] {
  if (!Array.isArray(raw) || !Number.isFinite(durationSec) || durationSec <= 0) return []
  const seconds = new Set<number>()
  for (const mark of raw) {
    if (Number.isSafeInteger(mark) && mark >= 0 && mark < durationSec) seconds.add(mark)
    if (seconds.size === MAX_BOOKMARKS) break
  }
  return [...seconds].sort((a, b) => a - b)
}
