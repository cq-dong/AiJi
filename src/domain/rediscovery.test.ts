import { describe, expect, it } from 'vitest'
import type { Entry, EntryAi } from '@/domain/types'
import { rankRediscoveries } from './rediscovery'

const today = new Date(2026, 5, 18, 12)
const ownerId = 'test-owner'

function ago(days: number, hour = 9) {
  return new Date(2026, 5, 18 - days, hour).toISOString()
}

function note(id: string, days: number, fields: Partial<Entry> = {}): Entry {
  return {
    id, ownerId, createdAt: ago(days), updatedAt: ago(days), status: 'ready',
    parts: [{ type: 'text', content: id }], ...fields,
  }
}

function analysis(entryId: string, fields: Partial<EntryAi> = {}): EntryAi {
  return {
    id: 'ai-' + entryId, entryId, category: 'same', tags: [], facets: {},
    createdAt: ago(0), version: 1, modelUsed: 'test', ...fields,
  }
}

function rank(entries: Entry[], options: Partial<Parameters<typeof rankRediscoveries>[0]> = {}) {
  return rankRediscoveries({ entries, ownerId, today, aiByEntry: {}, ...options })
}

describe('rankRediscoveries', () => {
  it('prefers a real shared project to weaker evidence and uses the newest matching note', () => {
    const old = note('old', 41, { projects: ['Other', '  Ｏrbit   Lab '] })
    const recent = note('recent', 1, { projects: ['Orbit Lab'] })
    const entries = [old, note('earlier', 6, { projects: ['orbit lab'] }), recent, note('tag', 0)]
    const aiByEntry = { old: analysis('old', { tags: ['声呐标定'] }), tag: analysis('tag', { tags: ['声呐标定'] }) }
    expect(rank(entries, { aiByEntry })).toEqual([
      { entry: old, days: 41, reason: 'thread', related: recent, topic: 'Orbit Lab' },
    ])
  })

  it('onlyIds keeps the recent pool live, while excludeIds removes either side', () => {
    const old = note('old', 83, { projects: ['青瓦窑'] })
    const fresh = note('fresh', 0, { projects: old.projects })
    const previous = note('previous', 2, { projects: old.projects })
    const entries = [note('anniversary', 365), old, fresh, previous]
    const onlyIds = new Set([old.id])
    expect(rank(entries, { onlyIds })[0]?.related).toBe(fresh)
    expect(rank(entries, { onlyIds, excludeIds: new Set([fresh.id]) })[0]?.related).toBe(previous)
    expect(rank([old, { ...fresh, projects: [] }], { onlyIds })).toEqual([
      { entry: old, days: 83, reason: 'resurface' },
    ])
    expect(rank(entries, { onlyIds, excludeIds: onlyIds })).toEqual([])
    expect(rank(entries, { onlyIds: new Set() })).toEqual([])
  })

  it('filters unavailable rows before reading analysis, for picks and recent evidence alike', () => {
    function hidden(days: number) {
      return [
        note('private', days, { privateAt: ago(0) }), note('deleted', days, { deletedAt: ago(0) }),
        note('foreign', days, { ownerId: 'someone-else' }), note('unknown', days, { ownerId: undefined }),
        note('bad', days, { createdAt: 'bad' }), note('rollover', days, { createdAt: '2026-02-30T09:12:00Z' }),
        note('excluded', days), note('draft-42', days), note('future', -1),
        { ...note('draft', days), status: undefined } as unknown as Entry,
      ].map(e => ({ ...e, projects: ['青瓦窑'] }))
    }
    const old = note('old', 40, { projects: ['青瓦窑'] })
    const aiByEntry = new Proxy<Record<string, EntryAi>>({}, {
      get(_, key) {
        if (key !== old.id) throw new Error('looked at ' + String(key))
      },
    })
    const options = { aiByEntry, excludeIds: new Set(['excluded']) }
    expect(rank(hidden(50), options)).toEqual([])
    expect(rank([old, ...hidden(1)], options)).toEqual([{ entry: old, days: 40, reason: 'resurface' }])
    expect(rank([note('legacy', 9, { ownerId: undefined })], { ownerId: 'local' })).toHaveLength(1)
  })

  it('rejects stale analyses on either side without losing the underlying note', () => {
    const old = note('old', 40, { aiId: 'ai-old' })
    const recent = note('new', 2, { aiId: 'ai-new' })
    const aiByEntry = {
      old: analysis('old', { tags: ['声呐标定'] }),
      new: analysis('new', { tags: ['声呐标定'] }),
    }
    expect(rank([old, recent], { aiByEntry })[0]).toMatchObject({
      reason: 'thread', topic: '声呐标定', related: recent,
    })
    for (const entries of [
      [{ ...old, aiId: 'new-version' }, recent],
      [old, { ...recent, aiId: 'other' }],
      [old, { ...recent, status: 'failed' as const }],
      [old, { ...recent, mediaChangedAt: ago(0, 10) }],
    ]) expect(rank(entries, { aiByEntry })[0].reason).toBe('resurface')
    expect(rank([old, recent], { aiByEntry: { ...aiByEntry, new: { ...aiByEntry.new, entryId: 'wrong' } } })[0])
      .toEqual({ entry: old, days: 40, reason: 'resurface' })
  })

  it('does not turn broad tags, generic phrases, categories, summaries or substrings into a thread', () => {
    const old = note('old', 90, { title: '今天下午的工作计划 Orbit Calibration' })
    const recent = note('new', 0, { title: '今天下午的工作记录 Orbital recalibration' })
    const fields = { tags: ['记录', '工作', '#工作', '设计', '设计', 'daily-notes', 'Notes', '1234'], summary: '天文望远镜',
      facets: { person: ['同事'], project: '项目', event: '会议' } }
    const aiByEntry = { old: analysis('old', fields), new: analysis('new', fields) }
    expect(rank([old, recent], { aiByEntry })).toEqual([{ entry: old, days: 90, reason: 'resurface' }])
  })

  it('connects original phrases in titles, transcripts and captions without reading whole recordings', () => {
    const old = note('old', 80, { title: '水下声呐标定' })
    const recent = note('new', 0, {
      parts: [{ type: 'audio', ref: 'a', durationSec: 400, transcript: '声呐标定结果。' + '其他'.repeat(100_000) }],
    })
    expect(rank([old, recent])[0]).toMatchObject({ reason: 'thread', related: recent, topic: '声呐标定' })
    const photo = note('photo', 6, { parts: [{ type: 'video', ref: 'v', durationSec: 0, caption: 'Orbit Calibration' }] })
    expect(rank([{ ...old, title: 'ＯＲＢＩＴ calibration notes' }, photo])[0])
      .toMatchObject({ reason: 'thread', related: photo, topic: 'Orbit Calibration' })
  })

  it('uses local calendar days, exact anniversaries across leap years and real day milestones', () => {
    const leapYear = new Date(2024, 2, 1, 0, 1)
    const anniversary = note('anniversary', 0, { createdAt: new Date(2023, 2, 1, 23).toISOString() })
    expect(rank([anniversary], { today: leapYear })).toEqual([{ entry: anniversary, reason: 'anniversary', days: 366 }])
    for (const days of [7, 30, 100]) {
      const entry = note('then', days, { createdAt: ago(days, 23) })
      expect(rank([entry], { today: new Date(2026, 5, 18, 0, 1) })).toEqual([{ entry, days, reason: 'milestone' }])
    }
    expect(rank([note('bad-clock', 90)], { today: new Date(NaN) })).toEqual([])
  })

  it('counts seven local days across the spring and autumn clock changes', () => {
    for (const end of [new Date(2026, 2, 9, 0, 1), new Date(2026, 10, 2, 23, 59)]) {
      const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 7, 12)
      const entry = note('dst', 0, { createdAt: start.toISOString() })
      expect(rank([entry], { today: end })).toEqual([{ entry, days: 7, reason: 'milestone' }])
    }
  })

  it('keeps an original hashtag as evidence after AI fails and ignores withdrawn sources on reopen', () => {
    const old = note('old', 91, { status: 'failed', parts: [{ type: 'text', content: '书封 #木刻套色' }] })
    const latest = note('related', 0, { status: 'offline-pending', parts: [{ type: 'text', content: '#木刻套色 印版' }] })
    const onlyIds = new Set([old.id])
    expect(rank([old, latest], { onlyIds })[0]).toMatchObject({ reason: 'thread', topic: '木刻套色', related: latest })
    expect(rank([old, { ...latest, privateAt: ago(0) }], { onlyIds })).toEqual([
      { entry: old, days: 91, reason: 'resurface' },
    ])
    expect(rank([{ ...old, deletedAt: ago(0) }, latest, note('other', 40)], { onlyIds })).toEqual([])
  })

  it('mixes reasons, avoids repeating a topic or either note and never includes today as a pick', () => {
    const projects = ['青瓦窑']
    const recent = note('today', 0, { projects: [...projects, '木刻展'] })
    const entries = [recent, note('A', 40, { projects }), note('B', 50, { projects }),
      note('C', 60, { projects: ['木刻展'] }), note('saved', 45, { favoriteAt: ago(1) }), note('year', 365)]
    const picks = rank([...entries, ...entries])
    expect(picks.map(p => p.reason)).toEqual(['anniversary', 'thread', 'favorite'])
    const all = rank([...entries, ...entries], { limit: 20 })
    const ids = all.flatMap(p => p.related ? [p.entry.id, p.related.id] : [p.entry.id])
    expect(new Set(ids).size).toBe(ids.length)
    expect(all.filter(p => p.reason === 'thread')).toHaveLength(1)
  })

  it('keeps independent connections and can use another shared topic if the first witness is taken', () => {
    const first = note('old-a', 25, { projects: ['青瓦窑'], favoriteAt: ago(3) })
    const second = note('old-b', 45, { projects: ['木刻展'] })
    const common = note('new', 0, { projects: ['青瓦窑', '木刻展'] })
    const other = note('other', 1)
    const aiByEntry = {
      'old-a': analysis('old-a', { facets: { project: '窑址发掘' } }),
      'old-b': analysis('old-b', { facets: { project: '海报印刷' } }),
      other: analysis('other', { facets: { project: '海报印刷', event: '窑址发掘' } }),
    }
    const picks = rank([first, second, common, other], { aiByEntry })
    expect(picks.map(p => p.reason)).toEqual(['thread', 'thread'])
    expect(picks.map(p => p.related)).toEqual([common, other])
    expect(picks[1].topic).toBe(picks[1].entry === first ? '窑址发掘' : '海报印刷')
  })

  it('avoids resurfacing duplicate copies and prioritizes a separate project over a repeated one', () => {
    const parts: Entry['parts'] = [{ type: 'text', content: '窑火熄灭后，釉色渐渐从深蓝变成了青绿。' }]
    const copies = [note('copy', 69, { parts }), note('original', 71, { parts })]
    expect(rank(copies)).toHaveLength(1)
    const projects = ['庐山']
    const entries = [note('year', 365, { projects }), note('saved', 69, { favoriteAt: ago(1), projects }),
      note('different', 51, { projects: ['窑址发掘'] })]
    expect(rank(entries, { limit: 2 }).map(p => p.entry.id)).toEqual(['year', 'different'])
  })

  it('bounds the number of analysis reads when every note shares the same term', () => {
    const many = Array.from({ length: 600 }, (_, i) => note(String(i), i % 2 ? 42 : 0))
    let reads = 0
    const aiByEntry = new Proxy<Record<string, EntryAi>>({}, {
      get(_, id: string) {
        reads++
        return analysis(id, { tags: ['大漆工艺'] })
      },
    })
    const picks = rank(many, { aiByEntry })
    expect(picks.filter(p => p.reason === 'thread')).toHaveLength(1)
    expect(reads).toBeLessThanOrEqual(many.length * 2)
  })

  it('rotates deterministically by day without depending on input order or touching inputs', () => {
    const entries = Array.from({ length: 16 }, (_, i) => note('row-' + i, 70 + i))
    const picks = rank(entries)
    expect(picks).toHaveLength(3)
    expect(rank([...entries].reverse(), { today: new Date(2026, 5, 18, 23, 59) })).toEqual(picks)
    expect(rank(entries, { today: new Date(2026, 5, 19) }).map(p => p.entry.id))
      .not.toEqual(picks.map(p => p.entry.id))
    expect(entries.map(e => e.id)).toEqual(Array.from({ length: 16 }, (_, i) => 'row-' + i))
    expect(rank(entries, { limit: 1 })).toEqual(picks.slice(0, 1))
    expect(rank(entries, { limit: 0 })).toEqual([])
  })

  it('stays sparse, stops at yesterday and does not use another week-old note as recent evidence', () => {
    expect(rank([note('today', 0), note('future', -1)])).toEqual([])
    const yesterday = note('yesterday', 1, { favoriteAt: ago(0) })
    expect(rank([yesterday, note('other', 3)])).toEqual([{ entry: yesterday, reason: 'favorite', days: 1 }])
    const projects = ['夜航']
    const week = note('week', 7, { projects })
    const entries = [week, yesterday, note('older', 51, { projects, favoriteAt: 'bad' })]
    expect(rank(entries).map(p => p.reason)).toEqual(['milestone', 'resurface'])
    expect(rank(entries, { onlyIds: new Set([yesterday.id]) })[0].entry).toBe(yesterday)
  })
})

it('explains a tag connection using its readable label and never presents a bare database ID', () => {
  const entries = [note('old', 45), note('new', 2)]
  const tag = '2c64f47f-3792-4abe-8db3-96f3cfeeb4b1'
  const aiByEntry = { old: analysis('old', { tags: [tag] }), new: analysis('new', { tags: [tag] }) }
  expect(rankRediscoveries({ entries, aiByEntry, today, ownerId })[0].topic).toBeUndefined()
  expect(rankRediscoveries({ entries, aiByEntry, today, ownerId, labels: new Map([[tag, '木刻版画']]) })[0].topic).toBe('木刻版画')
})
