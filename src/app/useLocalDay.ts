import { useSyncExternalStore } from 'react'

// Compare calendar dates, including across DST changes and on wake after midnight.
export function localDay(date = new Date()) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
}
function subscribeDay(fn: () => void) {
  let timer: number
  function refresh() {
    window.clearTimeout(timer)
    const now = new Date()
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    timer = window.setTimeout(refresh, tomorrow.getTime() - now.getTime() + 100)
    fn()
  }
  refresh()
  document.addEventListener('visibilitychange', refresh)
  window.addEventListener('focus', refresh)
  return () => {
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('focus', refresh)
  }
}

export function useLocalDay() {
  return useSyncExternalStore(subscribeDay, localDay)
}

export function localDayKey(day: number) {
  return new Date(day * 86400000).toISOString().slice(0, 10)
}
