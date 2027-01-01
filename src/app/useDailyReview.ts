import { localDay, localDayKey, useLocalDay } from './useLocalDay'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { reviewHistory, saveHistory, watchHistory } from '@/adapters/reviewHistory'
import { rankRediscoveries } from '@/domain/rediscovery'
import { getCurrentOwner, getOwnerRevision, onOwnerChange } from './currentOwner'
import { useUiStore } from './store'

const ownerListeners = new Set<() => void>()
onOwnerChange(() => ownerListeners.forEach(fn => fn()))
function subscribeOwner(fn: () => void) {
  ownerListeners.add(fn)
  return () => { ownerListeners.delete(fn) }
}

export function useDailyReview(preview = false) {
  const revision = useSyncExternalStore(subscribeOwner, getOwnerRevision)
  const owner = getCurrentOwner()
  const day = useLocalDay()
  const history = useSyncExternalStore(watchHistory, () => reviewHistory(owner))
  const entries = useUiStore(s => s.entries)
  const aiByEntry = useUiStore(s => s.aiByEntry)
  const tags = useUiStore(s => s.tags)
  const hydrated = useUiStore(s => s.hydrated)
  const [undo, setUndo] = useState<{ revision: number; day: number; id: string }>()
  const { picks, readIds } = useMemo(() => {
    const readIds = new Set<string>()
    const excludeIds = new Set<string>()
    for (const e of history.events) {
      const age = day - e.day
      if (age < 0) continue
      if (e.kind === 'read' && age === 0) readIds.add(e.id)
      else if (age < (e.kind === 'later' ? 30 : 7)) excludeIds.add(e.id)
    }
    const order = history.day === day ? history.selection : []
    const picks = hydrated ? rankRediscoveries({
      entries, aiByEntry, ownerId: owner, excludeIds, limit: 3,
      labels: new Map(tags.filter(t => !t.ownerId || t.ownerId === owner).map(t => [t.slug, t.label])),
      today: new Date(localDayKey(day) + 'T12:00:00'),
      onlyIds: order.length ? new Set(order) : undefined,
    }) : []
    // Freeze only the order. Re-resolve both notes and their reason from the
    // live public data on every edit, privacy change or sync.
    if (order.length) picks.sort((a, b) => order.indexOf(a.entry.id) - order.indexOf(b.entry.id))
    return { picks, readIds }
  }, [entries, aiByEntry, tags, owner, day, history, hydrated])

  useEffect(() => {
    if (preview || !picks.length || getOwnerRevision() !== revision || localDay() !== day) return
    const current = reviewHistory(owner)
    if (current.day === day && current.selection.length) return
    saveHistory(owner, {
      day, selection: picks.map(p => p.entry.id),
      events: current.events.filter(e => e.day <= day && day - e.day < (e.kind === 'later' ? 30 : 7)),
    })
  }, [day, owner, picks, preview, revision])

  function record(id: string, action: 'read' | 'later' | 'undo') {
    if (getOwnerRevision() !== revision || day !== localDay()) return
    const current = reviewHistory(owner)
    if (current.day !== day || !current.selection.includes(id)) return
    if (action !== 'undo' && !picks.some(p => p.entry.id === id)) return
    const events = current.events.filter(e => !(e.day === day && e.id === id &&
      e.kind === (action === 'read' ? 'read' : 'later')))
    if (action !== 'undo') events.push({ day, id, kind: action })
    saveHistory(owner, { ...current, events: events.slice(-120) })
    if (action !== 'read') setUndo(action === 'later' ? { revision, day, id } : undefined)
  }
  const paused = useMemo(() => {
    const until = new Map(history.events.filter(e => e.kind === 'later' && day >= e.day && day - e.day < 30)
      .map(e => [e.id, e.day + 30]))
    return until.size ? entries.flatMap(entry => {
      const end = until.get(entry.id)
      return end ? [{ entry, remaining: end - day }] : []
    }) : []
  }, [entries, history, day])
  function restore(id: string) {
    if (getOwnerRevision() !== revision || localDay() !== day || !paused.some(row => row.entry.id === id)) return
    const current = reviewHistory(owner)
    saveHistory(owner, { ...current, events: current.events.filter(e => e.id !== id || e.kind !== 'later') })
    if (undo?.id === id) setUndo(undefined)
  }
  const canUndo = !!undo && undo.day === day && undo.revision === revision &&
    history.events.some(e => e.id === undo.id && e.day === day && e.kind === 'later')
  return {
    picks, readIds, canUndo, day, paused, restore,
    markRead: (id: string) => record(id, 'read'),
    snooze: (id: string) => record(id, 'later'),
    undoSnooze: () => { if (canUndo) record(undo.id, 'undo') },
  }
}
