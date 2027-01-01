import { describe, expect, it } from 'vitest'
import type { Entry, Reminder } from '@/domain/types'
import { groupReminders, visibleReminders } from './agenda'

const now = new Date(2026, 11, 31, 17).getTime()
const stamp = new Date(now).toISOString()
const note: Entry = { id: 'a', parts: [], createdAt: stamp, updatedAt: stamp, status: 'ready' }
function at(id: string, day: number, hour: number, status: Reminder['status'] = 'pending'): Reminder {
  return { id, label: id, dueAt: new Date(2026, 11, day, hour).toISOString(), createdAt: stamp, status }
}

describe('提醒日程', () => {
  it('按本地日历跨年分组，待提醒时间正序，历史倒序，原列表不变', () => {
    const items = [
      at('next', 32, 0), at('recent', 31, 11, 'fired'), at('last', 31, 23),
      at('snooze', 31, 18, 'snoozed'), at('old', 30, 8, 'missed'), at('late', 31, 15, 'snoozed'),
      at('due', 31, 17), at('later', 33, 0),
    ]
    const { groups, history, missed, nextChange, tomorrow } = groupReminders(items, now)
    expect(groups).toEqual({
      overdue: [items[5], items[6]], today: [items[3], items[2]], tomorrow: [items[0]], later: [items[7]],
    })
    expect(history).toEqual([items[1], items[4]])
    expect(missed).toBe(1)
    expect(nextChange).toBe(Date.parse(items[3].dueAt))
    expect(tomorrow).toBe(new Date(2027, 0, 1).getTime())
    expect(groupReminders([items[0]], now).nextChange).toBe(tomorrow)
    expect(items[0].id).toBe('next')
  })

  it('只保留独立提醒和来源仍可见的提醒，历史也不透露私密、回收站或缺失笔记', () => {
    const standalone = at('solo', 31, 19)
    const linked = { ...standalone, id: 'linked', entryId: 'a' }
    const hidden = ['private', 'deleted', 'missing', 'other'].map(id => ({ ...at(id, 30, 8, 'missed'), entryId: id }))
    const visible = visibleReminders([standalone, linked, ...hidden, { ...standalone, ownerId: 'other' }], [
      note, { ...note, id: 'private', privateAt: stamp }, { ...note, id: 'deleted', deletedAt: stamp },
      { ...note, id: 'other', ownerId: 'other' },
    ], 'local')
    expect(visible).toEqual([standalone, linked])
  })

  it('有其他来源时每一条都必须可见，即使缺少 entryId 也要校验 sourceEntryIds', () => {
    const multi = { ...at('multi', 31, 18), entryId: 'a', sourceEntryIds: ['b', 'c'] }
    const history = { ...at('history', 30, 7, 'fired'), sourceEntryIds: ['c'] }
    const rows = [multi, history]
    const first = [note, { ...note, id: 'b' }]
    const last = { ...note, id: 'c' }
    expect(visibleReminders(rows, [...first, last], 'local')).toEqual(rows)
    expect(visibleReminders(rows, first, 'local')).toEqual([])
    for (const change of [{ privateAt: stamp }, { deletedAt: stamp }, { ownerId: 'other' }]) {
      expect(visibleReminders(rows, [...first, { ...last, ...change }], 'local')).toEqual([])
    }
  })
})
