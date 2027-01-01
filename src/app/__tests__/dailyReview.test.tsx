import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearReviewHistory, reviewHistory } from '@/adapters/reviewHistory'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { useDailyReview } from '@/app/useDailyReview'
import { useUiStore } from '@/app/store'
import type { Entry } from '@/domain/types'

vi.mock('@/app/di', () => ({ di: { storage: {}, llm: {} } }))
const initial = useUiStore.getState()
const originalOwner = getCurrentOwner()
const owner = 'review-owner'
function note(id: string, day: number): Entry {
  const date = new Date(2026, 5, 18 - day, 10).toISOString()
  return { id, ownerId: owner, status: 'ready', createdAt: date, updatedAt: date,
    title: '笔记' + id, parts: [{ type: 'text', content: '正文标记-' + id }] }
}

let snapshot: ReturnType<typeof useDailyReview>
let root: Root
function Screen({ preview }: { preview: boolean }) {
  const result = useDailyReview(preview)
  useLayoutEffect(() => { snapshot = result }, [result])
  return null
}
async function mount(preview = false) {
  await act(async () => root.render(<Screen preview={preview} />))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 5, 18, 23, 59, 59))
  root = createRoot(document.createElement('div'))
  setCurrentOwner(owner)
  clearReviewHistory(owner)
  useUiStore.setState({ hydrated: true, entries: [note('first', 30), note('next', 40), note('third', 111)] })
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  clearReviewHistory(owner)
  clearReviewHistory('second-owner')
  setCurrentOwner(originalOwner)
  useUiStore.setState(initial, true)
  vi.unstubAllGlobals()
})

it('opening a preview writes nothing, the reading page fixes order and privacy changes remove both sides immediately', async () => {
  const first = { ...note('first', 30), projects: ['渡口采集'] }
  const related = { ...note('related', 1), projects: ['渡口采集'] }
  const entries = [first, related, note('next', 40), note('third', 111)]
  useUiStore.setState({ entries })
  await mount(true)
  expect(reviewHistory(owner).selection).toEqual([])
  await mount()
  expect(snapshot.picks[0].related?.id).toBe(related.id)
  const ids = snapshot.picks.map(p => p.entry.id)
  expect(reviewHistory(owner).selection).toEqual(ids)
  await act(async () => useUiStore.setState({ entries: [
    { ...related, privateAt: related.updatedAt }, { ...first, favoriteAt: first.updatedAt }, ...entries.slice(2), note('added', 365),
  ] }))
  expect(snapshot.picks.map(p => p.entry.id)).toEqual(ids)
  expect(snapshot.picks[0].related).toBeUndefined()
  await act(async () => useUiStore.setState({ entries: entries.slice(2) }))
  expect(snapshot.picks.map(p => p.entry.id)).toEqual(ids.slice(1))
  expect(JSON.stringify(reviewHistory(owner))).not.toMatch(/正文标记|渡口采集|笔记/)
})

it('rolls at local midnight, keeping the 7-day read cooldown separate from the 30-day pause', async () => {
  await mount()
  await act(async () => snapshot.markRead('first'))
  await act(async () => snapshot.snooze('next'))
  expect(snapshot.readIds.has('first')).toBe(true)
  const day = snapshot.day
  await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
  expect(snapshot.day).toBe(day + 1)
  expect(snapshot.picks.map(p => p.entry.id)).toEqual(['third'])
  expect(snapshot.paused[0].remaining).toBe(29)
  expect(snapshot.canUndo).toBe(false)
  await act(async () => {
    vi.setSystemTime(new Date(2026, 5, 25, 11))
    window.dispatchEvent(new Event('focus'))
  })
  expect(snapshot.picks.map(p => p.entry.id)).toContain('first')
  expect(snapshot.picks.map(p => p.entry.id)).not.toContain('next')
  await act(async () => {
    vi.setSystemTime(new Date(2026, 6, 18, 11))
    window.dispatchEvent(new Event('focus'))
  })
  expect(snapshot.picks.map(p => p.entry.id)).toContain('next')
  expect(snapshot.paused).toHaveLength(0)
})

it('restores hidden choices after reopening, and rejects stale events when switching accounts', async () => {
  await mount()
  await act(async () => snapshot.snooze('first'))
  await act(async () => root.render(null))
  await mount()
  expect(snapshot.canUndo).toBe(false)
  expect(snapshot.paused[0].entry.id).toBe('first')
  await act(async () => snapshot.restore('first'))
  expect(snapshot.picks.map(p => p.entry.id)).toContain('first')
  const old = snapshot
  await act(async () => setCurrentOwner('second-owner'))
  await act(async () => old.snooze('next'))
  expect(snapshot.picks).toEqual([])
  expect(reviewHistory(owner).events).toEqual([])
  expect(reviewHistory('second-owner').events).toEqual([])
})
