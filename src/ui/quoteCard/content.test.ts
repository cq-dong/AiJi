import { describe, expect, it } from 'vitest'
import type { Entry } from '@/domain/types'
import { dateLine, excerpts, MAX_LENGTH, fragments, joinSelected } from './content'

describe('quote card excerpts', () => {
  it('picks individual sentences from text and transcripts, ignoring location, title and media references', () => {
    const entry: Entry = {
      id: 'private', title: 'Private title', createdAt: '', updatedAt: '', status: 'ready',
      location: { lat: 1, lng: 2, address: 'Private address' },
      parts: [
        { type: 'text', content: ' 海风吹过。下一句。\n\n   ' },
        { type: 'audio', ref: 'private-audio', durationSec: 10, transcript: 'Fresh air. New ideas!' },
        { type: 'video', ref: 'private-photo', durationSec: 0 },
        { type: 'video', ref: 'private-video', durationSec: 2, transcript: '晚安。' },
      ],
    }
    const original = structuredClone(entry)
    expect(excerpts(entry)).toEqual(['海风吹过。', '下一句。', 'Fresh air.', 'New ideas!', '晚安。'])
    expect(entry).toEqual(original)
  })

  it('keeps an untranscribed entry editable without inventing content', () => {
    const entry = { parts: [{ type: 'audio' as const, ref: 'secret', durationSec: 6 }] }
    expect(excerpts(entry)).toEqual([])
    expect(excerpts({ ...entry, title: '  风声  ' })).toEqual(['风声'])
  })

  it('preserves joined emoji when splitting unpunctuated transcripts', () => {
    const full = '海'.repeat(MAX_LENGTH - 1) + '👩🏽‍💻' + '天'.repeat(MAX_LENGTH + 2)
    const parts = excerpts({ parts: [{ type: 'text', content: full }] })
    expect(parts).toHaveLength(3)
    expect(parts[0].endsWith('👩🏽‍💻')).toBe(true)
    expect(parts.join('')).toBe(full)
  })

  it('formats the local calendar date without the time and omits invalid dates', () => {
    expect(dateLine('2026-01-03T00:08:09')).toBe('2026  /  01  /  03')
    expect(dateLine('')).toBe('')
  })
})

it('全文还原原段落、重复句、英文空格和长转写，乱序点选仍按原文输出', () => {
  const source = '风来。风来。\n\nWe met. Twice!\n' + '👩🏽‍💻'.repeat(365)
  const pieces = fragments({ parts: [{ type: 'text', content: source }] })
  expect(joinSelected(pieces)).toBe(source)
  expect(joinSelected(pieces, new Set([3, 2, 0]))).toBe('风来。\nWe met. Twice!')
  expect(joinSelected(pieces, new Set([1, 0]))).toBe('风来。风来。')
  expect(joinSelected(pieces, new Set())).toBe('')
})
