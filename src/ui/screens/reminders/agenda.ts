import { reminderSources } from '@/domain/reminders'
import type { Entry, Reminder } from '@/domain/types'

export const periods = ['overdue', 'today', 'tomorrow', 'later'] as const
export type Period = typeof periods[number]

export function isPending(r: Reminder) {
  return r.status === 'pending' || r.status === 'snoozed'
}

// 软删除会保留提醒供恢复。只认普通列表里仍可见的来源，不能把来源消失当成独立提醒。
export function visibleReminders(reminders: Reminder[], entries: Entry[], owner: string) {
  const belongs = (item: Reminder | Entry) => !item.ownerId || item.ownerId === owner
  const sources = new Set(entries.filter(e => belongs(e) && !e.privateAt && !e.deletedAt).map(e => e.id))
  return reminders.filter(r => belongs(r) && reminderSources(r).every(id => sources.has(id)))
}

export function groupReminders(reminders: Reminder[], now: number) {
  const groups: Record<Period, Reminder[]> = { overdue: [], today: [], tomorrow: [], later: [] }
  const history: Reminder[] = []
  // 用本地零点作界，跨年和夏令时切换日都按日历分组。
  const day = new Date(now)
  const tomorrow = day.setHours(24, 0, 0, 0)
  const afterTomorrow = day.setDate(day.getDate() + 1)
  let nextChange = tomorrow
  let missed = 0
  for (const r of reminders) {
    if (!isPending(r)) {
      history.push(r)
      if (r.status === 'missed') missed++
      continue
    }
    const due = Date.parse(r.dueAt)
    if (due <= now) groups.overdue.push(r)
    else if (due < tomorrow) {
      groups.today.push(r)
      nextChange = Math.min(nextChange, due)
    } else if (due < afterTomorrow) groups.tomorrow.push(r)
    else groups.later.push(r)
  }
  const due = (r: Reminder) => Date.parse(r.dueAt)
  for (const period of periods) {
    groups[period].sort((a, b) => due(a) - due(b))
  }
  history.sort((a, b) => due(b) - due(a))
  return { groups, history, missed, nextChange, tomorrow }
}
