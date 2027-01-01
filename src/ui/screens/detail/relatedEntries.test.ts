import { describe, expect, it } from 'vitest'
import type { Entry, EntryAi, Tag } from '@/domain/types'
import { relatedEntries } from './relatedEntries'

const time = '2026-12-01T00:00:00Z'
function note(id: string, fields: Partial<Entry> = {}): Entry {
  return { id, ownerId: 'local', createdAt: time, updatedAt: time, status: 'ready', parts: [], ...fields }
}

function analysis(entryId: string, fields: Partial<EntryAi> = {}): EntryAi {
  return {
    id: 'ai-' + entryId, entryId, category: 'same', facets: {}, tags: [], createdAt: time,
    version: 1, modelUsed: 'test', ...fields,
  }
}

describe('related entries', () => {
  const source = note('source')
  const project = { project: '星河' }
  const people = { person: ['林晓'] }
  const tags = ['sound', 'editing']
  const labels: Tag[] = [
    { slug: 'sound', ownerId: 'other', label: '异账户标签', usageCount: 1, createdAt: time },
    { slug: 'sound', ownerId: 'local', label: '拟音', usageCount: 2, createdAt: time },
    { slug: 'editing', ownerId: 'local', label: '剪辑', usageCount: 2, createdAt: time },
  ]

  it('ranks multiple signals ahead of single ones and keeps at most three distinct notes', () => {
    const notes = [source, note('tags'), note('person'), note('project'), note('both'), note('both')]
    const ai = {
      source: analysis('source', { facets: { ...project, ...people }, tags }),
      both: analysis('both', { facets: { project: ' 星河 ', ...people }, tags }),
      project: analysis('project', { facets: project }),
      person: analysis('person', { facets: people }),
      tags: analysis('tags', { tags }),
    }
    const matches = relatedEntries(source, notes, ai, labels)
    expect(matches.map(m => m.id)).toEqual(['both', 'project', 'person'])
    expect(matches[0].reason).toEqual({ kind: 'project', value: '星河' })
    expect(matches[2].reason).toEqual({ kind: 'person', value: '林晓' })
    expect(relatedEntries(source, notes.slice(0, 2), ai, labels)[0].reason)
      .toEqual({ kind: 'tags', value: '#拟音 · #剪辑' })
  })

  it('uses shared title and original text, including transcripts and captions, without requiring AI', () => {
    const main = note('main', { title: '星光展览海报', parts: [{ type: 'text', content: '水下声呐标定' }] })
    const audio = note('audio', { parts: [{ type: 'audio', ref: 'secret', durationSec: 2, transcript: '声呐标定结果' }] })
    const photo = note('photo', { parts: [{ type: 'video', ref: 'private', durationSec: 0, caption: '展览海报印刷' }] })
    const matches = relatedEntries(main, [main, audio, photo], {}, [])
    expect(matches).toHaveLength(2)
    expect(matches.find(m => m.id === 'audio')).toMatchObject({
      title: '声呐标定结果', reason: { kind: 'text', value: expect.stringContaining('声呐') },
    })
    expect(matches.find(m => m.id === 'photo')?.reason.value).toContain('海报')
  })

  it('matches normalized English title terms without substring collisions', () => {
    const main = note('main', { title: 'Ｏｒｂｉｔ Calibration' })
    const hits = relatedEntries(main, [main, note('partial', { title: 'orbital recalibration' }), note('exact')], {
      exact: analysis('exact', { titleSuggestion: 'orbit calibration report' }),
    }, [])
    expect(hits.map(m => m.id)).toEqual(['exact'])
  })

  it('does not fill gaps with recent entries, broad wording, a repeated tag or AI-only summaries', () => {
    const main = note('main', { title: '今天下午的工作计划' })
    const other = note('other', { title: '今天下午的工作记录' })
    const fields = { tags: ['工作', '设计', '设计'], facets: { person: ['我', '同事'] }, summary: '星光展览海报' }
    expect(relatedEntries(main, [main, other, note('recent')], {
      main: analysis('main', fields), other: analysis('other', fields),
    }, [])).toEqual([])
  })

  it('filters before accessing analysis and never trusts stale or mismatched AI', () => {
    const hidden = [
      note('private', { privateAt: time }), note('deleted', { deletedAt: time }), note('foreign', { ownerId: 'other' }),
    ]
    const notes = [source, ...hidden, note('stale', { aiId: 'new' }), note('wrong')]
    const ai = {
      source: analysis('source', { facets: project }),
      stale: analysis('stale', { facets: project }),
      wrong: analysis('private', { facets: project }),
      get private(): EntryAi { throw new Error('read private AI') },
      get deleted(): EntryAi { throw new Error('read deleted AI') },
      get foreign(): EntryAi { throw new Error('read foreign AI') },
    }
    for (const current of [source, ...hidden]) expect(relatedEntries(current, notes, ai, [])).toEqual([])
  })
})

it('shows explicit reflection links in both directions before project matches and never resolves hidden notes', () => {
  const source = note('s', { projects: ['刊物'] })
  const reflection = note('r', { reflectionOf: source.id })
  const grouped = note('g', { projects: ['刊物'] })
  const entries = [source, reflection, grouped]
  expect(relatedEntries(source, entries, {}, []).map(v => v.reason.kind)).toEqual(['replyLink', 'project'])
  expect(relatedEntries(reflection, entries, {}, [])[0].reason.kind).toBe('originalLink')
  expect(relatedEntries(reflection, [{ ...source, privateAt: time }], {}, [])).toEqual([])
  expect(relatedEntries(source, [{ ...reflection, deletedAt: time }], {}, [])).toEqual([])
})
