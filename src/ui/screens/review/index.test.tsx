import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearReviewHistory, reviewHistory } from '@/adapters/reviewHistory'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { useUiStore, type UiState } from '@/app/store'
import { rankRediscoveries, type ReviewPick } from '@/domain/rediscovery'
import type { Entry } from '@/domain/types'
import Review from './index'

vi.mock('@/app/di', () => ({ di: { storage: {}, llm: {} } }))
vi.mock('@/domain/rediscovery', () => ({ rankRediscoveries: vi.fn() }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const initial = useUiStore.getState()
const owner = getCurrentOwner()
const lang = getCurrentLang()
const fixtureOwner = 'review-ui-fixture'
const date = '2026-06-10T20:30:00Z'
const start = vi.fn(initial.startFocusChat)
const send = vi.fn<UiState['sendMessage']>()
const favorite = vi.fn<UiState['setFavorite']>()
const note = (id: string, patch: Partial<Entry> = {}): Entry => ({
  id, createdAt: date, updatedAt: date, ownerId: fixtureOwner, status: 'ready',
  title: '标题' + id, parts: [{ type: 'text', content: '摘录' + id }], ...patch,
})
const pick = (id: string, patch: Partial<ReviewPick> = {}): ReviewPick => ({
  entry: note(id), days: 90, reason: 'resurface', ...patch,
})

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  setCurrentOwner(fixtureOwner)
  setCurrentLang('zh')
  clearReviewHistory(fixtureOwner)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  favorite.mockImplementation(async (id, on) => {
    useUiStore.setState(s => ({
      entries: s.entries.map(e => e.id === id ? { ...e, favoriteAt: on ? date : undefined } : e),
    }))
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.clearAllMocks()
  clearReviewHistory(fixtureOwner)
  setCurrentOwner(owner)
  setCurrentLang(lang)
  useUiStore.setState(initial, true)
})

function LocationProbe() {
  const { pathname, state } = useLocation()
  const navigate = useNavigate()
  return <button type="button" data-path={pathname} data-state={JSON.stringify(state)}
    onClick={() => navigate(-1)}>测试返回</button>
}

async function mount(picks: ReviewPick[]) {
  // Supply deterministic picks while using the real daily read/snooze history.
  vi.mocked(rankRediscoveries).mockImplementation(({ entries, excludeIds }) => picks.flatMap(p => {
    const entry = entries.find(e => e.id === p.entry.id)
    return entry && !excludeIds?.has(entry.id) ? [{ ...p, entry }] : []
  }))
  useUiStore.setState({
    hydrated: true, entries: picks.flatMap(p => p.related ? [p.entry, p.related] : [p.entry]),
    startFocusChat: start, sendMessage: send, setFavorite: favorite,
  })
  await act(async () => root.render(
    <MemoryRouter initialEntries={['/review']}>
      <LocationProbe />
      <Routes>
        <Route path="/review" element={<main><Review /></main>} />
        <Route path="*" element={<div />} />
      </Routes>
    </MemoryRouter>,
  ))
}

function button(label: string) {
  const result = Array.from(host.querySelectorAll('button')).find(b =>
    b.getAttribute('aria-label') === label || b.textContent?.trim() === label)
  if (!result) throw new Error('Missing button ' + label)
  return result
}
function click(label: string) {
  return act(async () => button(label).click())
}
const page = () => host.querySelector('article')?.textContent
const path = () => button('测试返回').dataset.path
const state = () => JSON.parse(button('测试返回').dataset.state!)
const scroll = () => host.querySelector<HTMLDivElement>('.review-scroll')!

describe('智能回顾', () => {
  it('手动翻页不写进度，读过后按顺序找未读并回绕，重读不重复记账', async () => {
    await mount([pick('A'), pick('B'), pick('C')])
    expect(button('上一条').disabled).toBe(true)
    await click('下一条')
    await click('下一条')
    expect(page()).toContain('摘录C')
    expect(button('下一条').disabled).toBe(true)
    expect(reviewHistory(fixtureOwner).events).toEqual([])
    await click('标为读过')
    expect(page()).toContain('标题A')
    expect(host.textContent).toContain('今日已读 1 / 3')
    await click('标为读过')
    expect(page()).toContain('标题B')
    await click('上一条')
    await click('下一条未读')
    expect(page()).toContain('标题B')
    await click('标为读过')
    expect(host.textContent).toContain('今日已读 3 / 3')
    expect(page()).toBeUndefined()
    await click('再读一遍')
    await click('下一条')
    expect(page()).toContain('标题B')
    await click('完成回顾')
    expect(page()).toBeUndefined()
    expect(reviewHistory(fixtureOwner).events.map(e => e.id)).toEqual(['C', 'A', 'B'])
  })

  it('延后后恢复原来的 ID，最后一条延后后仍能在完成页和空页撤销', async () => {
    await mount([pick('A'), pick('B'), pick('C')])
    await click('下一条')
    await click('30 天不再推荐')
    expect(page()).toContain('摘录C')
    expect(host.textContent).toContain('今日已读 0 / 2')
    await click('撤销')
    expect(page()).toContain('摘录B')
    await click('30 天不再推荐')
    await click('标为读过')
    await click('30 天不再推荐')
    expect(host.textContent).toContain('今日已读 1 / 1')
    await click('撤销')
    expect(page()).toContain('摘录A')
    await click('30 天不再推荐')
    await click('再读一遍')
    await click('30 天不再推荐')
    expect(host.textContent).toContain('今天暂无推荐')
    expect(host.textContent).not.toContain('标题')
    await click('撤销')
    expect(page()).toContain('标题C')
    expect(host.textContent).toContain('今日已读 1 / 1')
  })

  it('从原文、近期对照与空对话返回时保留所读页及其滚动位置，不发送消息', async () => {
    const related = note('近期/#')
    await mount([pick('A'), pick('B', { related, reason: 'thread', topic: '木版画' }), pick('C')])
    await click('下一条')
    expect(page()).toContain('木版画')
    expect(page()).toContain('摘录近期/#')
    scroll().scrollTop = 73
    await act(async () => host.querySelector<HTMLElement>('article time')!.click())
    expect(path()).toBe('/detail/B')
    expect(state()).toEqual({ fromLibrary: true })
    await click('测试返回')
    expect(page()).toContain('标题B')
    expect(scroll().scrollTop).toBe(73)
    expect(JSON.stringify(state())).not.toMatch(/标题|摘录|木版画/)
    await act(async () => host.querySelector<HTMLButtonElement>('.review-related')!.click())
    expect(path()).toBe('/detail/' + encodeURIComponent(related.id))
    expect(state()).toEqual({ fromLibrary: true })
    await click('测试返回')
    expect(page()).toContain('标题B')
    start.mockReturnValueOnce(false)
    await click('一起问 AI')
    expect(path()).toBe('/review')
    expect(host.querySelector('[role="alert"]')).toBeTruthy()
    await click('一起问 AI')
    expect(start).toHaveBeenLastCalledWith(['B', related.id])
    expect(path()).toBe('/chat')
    const conversation = useUiStore.getState().conversation!
    expect(conversation.messages).toEqual([])
    expect(state()).toEqual({ reviewId: conversation.id })
    await click('测试返回')
    expect(page()).toContain('标题B')
    await click('下一条')
    await click('问 AI')
    expect(start).toHaveBeenLastCalledWith(['C'])
    expect(state().reviewId).toBe(useUiStore.getState().conversation?.id)
    expect(state().reviewId).not.toBe(conversation.id)
    await click('测试返回')
    expect(page()).toContain('标题C')
    expect(send).not.toHaveBeenCalled()
    expect(reviewHistory(fixtureOwner).events).toEqual([])
  })

  it('返回时丢弃已移除或过期的页码，即使翌日仍推荐同一 ID', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await mount([pick('A'), pick('B'), pick('C')])
    await click('下一条')
    await click('问 AI')
    useUiStore.setState(s => ({ entries: s.entries.filter(e => e.id !== 'B') }))
    await click('测试返回')
    expect(page()).toContain('标题A')
    await click('下一条')
    expect(page()).toContain('标题C')
    await click('问 AI')
    vi.setSystemTime(Date.now() + 86400000)
    await click('测试返回')
    expect(page()).toContain('标题A')
  })

  it('页面跨日唤醒时按 hook 的新日序回到首条未读，并清除旧撤销', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 9, 10, 23, 58))
    await mount([pick('A'), pick('B'), pick('C')])
    await click('下一条')
    await click('30 天不再推荐')
    expect(page()).toContain('标题C')
    vi.setSystemTime(new Date(2026, 9, 11, 0, 2))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(page()).toContain('标题A')
    expect(host.textContent).not.toContain('撤销')
  })

  it('不展示私密、回收站或其他账号的候选及其关联话题', async () => {
    await mount([
      pick('私密', { entry: note('私密', { privateAt: date }) }),
      pick('回收', { entry: note('回收', { deletedAt: date }) }),
      pick('A', { reason: 'thread', topic: '隐去话题', related: note('其他', { ownerId: 'other' }) }),
    ])
    expect(host.textContent).not.toMatch(/隐去话题|私密|回收|其他/)
    await click('问 AI')
    expect(start).toHaveBeenCalledExactlyOnceWith(['A'])
  })

  it('收藏状态随原始记录刷新，失败保留原值且不在下一页显示旧错误', async () => {
    await mount([pick('A'), pick('B')])
    await click('收藏')
    expect(favorite).toHaveBeenCalledWith('A', true)
    expect(button('取消收藏').getAttribute('aria-pressed')).toBe('true')
    favorite.mockRejectedValueOnce(new Error('write failed'))
    await click('取消收藏')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('未能更新收藏')
    expect(button('取消收藏').getAttribute('aria-pressed')).toBe('true')
    await click('下一条')
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(button('收藏').getAttribute('aria-pressed')).toBe('false')
    await click('上一条')
    await click('取消收藏')
    expect(favorite).toHaveBeenLastCalledWith('A', false)
    expect(button('收藏').getAttribute('aria-pressed')).toBe('false')
  })

  it('英文页保留原始图注和转写顺序，使用本地日期，按实际原因说明', async () => {
    setCurrentLang('en')
    const entry = note('A', { title: undefined, parts: [
      { type: 'video', ref: 'a', durationSec: 0, caption: 'First print' },
      { type: 'audio', ref: 'b', durationSec: 5, transcript: 'Second print' },
    ] })
    await mount([
      pick('A', { entry, reason: 'anniversary' }),
      pick('B', { reason: 'milestone', days: 100 }),
      pick('C', { reason: 'favorite' }),
    ])
    expect(page()).toContain('First print\nSecond print')
    expect(page()).toContain(new Date(date).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }))
    expect(page()).toContain('same day')
    await click('Next note')
    expect(page()).toContain('100 days')
    await click('Next note')
    expect(page()).toContain('favorite')
  })

  it('只在下方仍有内容时显示纸面渐隐提示', async () => {
    await mount([pick('A')])
    const pane = scroll()
    Object.defineProperties(pane, { clientHeight: { value: 300 }, scrollHeight: { value: 458 } })
    pane.dispatchEvent(new Event('scroll'))
    expect(pane.hasAttribute('data-more')).toBe(true)
    pane.scrollTop = 158
    pane.dispatchEvent(new Event('scroll'))
    expect(pane.hasAttribute('data-more')).toBe(false)
  })

  it('没有候选时不暴露失效动作', async () => {
    await mount([])
    expect(host.textContent).toContain('今天暂无推荐')
    expect(host.textContent).not.toMatch(/问 AI|标为读过|再读一遍|撤销/)
  })
})
