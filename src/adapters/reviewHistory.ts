// Device-local reading position. No excerpts, project names, matches or scores.
type ReviewEvent = { id: string; day: number; kind: 'read' | 'later' }
export interface ReviewHistory {
  day: number
  selection: string[]
  events: ReviewEvent[]
}

const key = (owner: string) => 'aiji:review:v1:' + owner
const listeners = new Set<() => void>()
let cache: { owner: string; value: ReviewHistory } | undefined
function notify() {
  listeners.forEach(fn => fn())
}
export function watchHistory(fn: () => void) {
  listeners.add(fn)
  function changed(e: StorageEvent) {
    if (cache && (!e.key || e.key === key(cache.owner))) {
      cache = undefined
      notify()
    }
  }
  window.addEventListener('storage', changed)
  return () => {
    listeners.delete(fn)
    window.removeEventListener('storage', changed)
  }
}

function load(owner: string): ReviewHistory {
  try {
    const value = JSON.parse(localStorage.getItem(key(owner)) ?? 'null')
    if (value && Number.isSafeInteger(value.day) && Array.isArray(value.selection) && Array.isArray(value.events)) {
      return {
        day: value.day,
        selection: value.selection.filter((id: unknown) => typeof id === 'string').slice(0, 3),
        events: value.events.filter((e: ReviewEvent) => e && typeof e.id === 'string' &&
          Number.isSafeInteger(e.day) && (e.kind === 'read' || e.kind === 'later')).slice(-120),
      }
    }
  } catch { /* Storage unavailable or corrupt. Reading stays usable. */ }
  return { day: -1, selection: [], events: [] }
}

export function reviewHistory(owner: string) {
  if (owner !== cache?.owner) cache = { owner, value: load(owner) }
  return cache.value
}

export function saveHistory(owner: string, value: ReviewHistory) {
  cache = { owner, value }
  try { localStorage.setItem(key(owner), JSON.stringify(value)) } catch { /* session only */ }
  notify()
}

export function clearReviewHistory(owner: string) {
  try { localStorage.removeItem(key(owner)) } catch { /* unavailable */ }
  if (cache?.owner === owner) {
    cache = undefined
    notify()
  }
}
