import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prunePlayback, clearEntryPlayback, readPlaybackProgress, savePlaybackProgress } from '../playbackProgress'

const clip = { ownerId: 'local', entryId: 'a:b', mediaRef: 'c' }
const storageKey = 'aiji:playback:v1'

describe('local playback progress', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    localStorage.clear()
  })

  it('isolates all three identifiers, rejects extra fields and clears only the chosen entry', () => {
    const otherOwner = { ...clip, ownerId: 'other' }
    const otherEntry = { ...clip, entryId: 'a', mediaRef: 'b:c' }
    const sharedMedia = { ...clip, entryId: 'other' }
    const otherClip = { ...clip, mediaRef: 'another' }
    const keys = [clip, otherOwner, otherEntry, sharedMedia, otherClip]
    keys.forEach((key, index) => {
      const withText = { ...key, transcript: 'PRIVATE TEXT', title: 'BODY' }
      savePlaybackProgress(withText, 134.9 + index, 600)
    })
    expect(keys.map(key => readPlaybackProgress(key, 600))).toEqual([134, 135, 136, 137, 138])
    expect(JSON.parse(localStorage.getItem(storageKey)!)[0]).toEqual({ ...otherClip, second: 138, updatedAt: expect.any(Number) })
    expect(localStorage.getItem(storageKey)).not.toMatch(/PRIVATE TEXT|BODY/)
    clearEntryPlayback(clip)
    expect(keys.map(key => readPlaybackProgress(key, 600))).toEqual([undefined, 135, 136, 137, undefined])
  })

  it('removes progress for withdrawn entries and deleted accounts without touching other owners', () => {
    const other = { ...clip, ownerId: 'second' }
    const hidden = { ...clip, entryId: 'hidden' }
    for (const key of [clip, hidden, other]) savePlaybackProgress(key, 24, 80)
    prunePlayback(clip.ownerId, new Set([clip.entryId]))
    expect(readPlaybackProgress(hidden, 80)).toBeUndefined()
    expect(readPlaybackProgress(clip, 80)).toBe(24)
    prunePlayback(clip.ownerId)
    expect(readPlaybackProgress(clip, 80)).toBeUndefined()
    expect(readPlaybackProgress(other, 80)).toBe(24)
  })

  it('prunes the oldest clips, refreshes on progress only and expires on read after 30 days', () => {
    vi.useFakeTimers()
    const key = (i: number) => ({ ...clip, mediaRef: String(i) })
    for (let i = 0; i < 50; i++) savePlaybackProgress(key(i), 20, 300)
    savePlaybackProgress(key(0), 42, 300)
    savePlaybackProgress(key(50), 25, 300)
    expect(readPlaybackProgress(key(1), 300)).toBeUndefined()
    expect(JSON.parse(localStorage.getItem(storageKey)!)).toHaveLength(50)
    vi.advanceTimersByTime(29 * 86400000)
    expect(readPlaybackProgress(key(0), 300)).toBe(42)
    vi.advanceTimersByTime(86400000)
    expect(readPlaybackProgress(key(0), 300)).toBeUndefined()
    expect(localStorage.getItem(storageKey)).toBeNull()
  })

  it('drops invalid stops, short clips and the final ten seconds including corrected durations', () => {
    for (const time of [0, -1, NaN, Infinity, 290, 300, 500]) {
      savePlaybackProgress(clip, 134, 300)
      savePlaybackProgress(clip, time, 300)
      expect(readPlaybackProgress(clip, 300)).toBeUndefined()
    }
    for (const duration of [0, 59.9, NaN, Infinity]) {
      savePlaybackProgress(clip, 20, duration)
      expect(readPlaybackProgress(clip, 300)).toBeUndefined()
    }
    savePlaybackProgress(clip, 49, 60)
    expect(readPlaybackProgress(clip, 60)).toBe(49)
    savePlaybackProgress(clip, 140, 300)
    expect(readPlaybackProgress(clip, 150)).toBeUndefined()
    expect(readPlaybackProgress(clip, 300)).toBeUndefined()
  })

  it('recovers from damaged or unavailable storage without throwing', () => {
    for (const malformed of ['{', '{}', '[null, {}, 1]', JSON.stringify([{ ...clip, second: '14', updatedAt: Date.now() }])]) {
      localStorage.setItem(storageKey, malformed)
      expect(readPlaybackProgress(clip, 300)).toBeUndefined()
      expect(localStorage.getItem(storageKey)).toBeNull()
    }
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    expect(() => savePlaybackProgress(clip, 134, 300)).not.toThrow()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('disabled') })
    expect(readPlaybackProgress(clip, 300)).toBeUndefined()
    expect(() => clearEntryPlayback(clip)).not.toThrow()
  })
})
