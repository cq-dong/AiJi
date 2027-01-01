import type { Reminder } from './types'

// A task made while comparing notes must disappear when ANY source is withdrawn.
export function reminderSources(r: Reminder): string[] {
  const ids = Array.isArray(r.sourceEntryIds) ? r.sourceEntryIds : []
  return r.entryId ? [r.entryId, ...ids] : ids
}

export function linkedTo(r: Reminder, id: string): boolean {
  return reminderSources(r).includes(id)
}

export function reminderValues(dueAt: string, label: string) {
  const time = Date.parse(dueAt)
  if (!Number.isFinite(time) || time <= Date.now() || !label.trim()) throw new Error('Invalid reminder')
  return { dueAt: new Date(time).toISOString(), label: label.trim() }
}
