import { describe, expect, it } from 'vitest'
import { highlightParts } from './helpers'

describe('search highlighting', () => {
  it('merges overlapping terms without repeating source characters', () => {
    const text = '武汉大学城'
    const segments = highlightParts(text, '武汉大学 大学城')
    expect(segments).toEqual([{ text, match: true }])
  })

  it('keeps the original character offsets when lowercasing expands a character', () => {
    const text = 'İA'
    expect(highlightParts(text, 'a')).toEqual([
      { text: 'İ', match: false },
      { text: 'A', match: true },
    ])
  })
})
