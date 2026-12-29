import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import type { Entry, EntryAi } from '@/domain/types'

// 回归（2026-10-05 用户报 bug）：搜索结果卡的相对时间曾锚最新条目日期——
// 最新条目是 3 天前时，结果卡错显「今天 HH:mm」（而日期过滤器早已用真实时钟，自相矛盾）。
// 修复：结果卡与过滤器统一锚真实系统时钟。

vi.mock('@/app/di', () => ({
  di: { llm: {}, storage: {} },
}))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

import { useUiStore } from '@/app/store'
import { setCurrentLang } from '@/app/currentLang'
import Search from '@/ui/screens/search'

const pad = (n: number) => String(n).padStart(2, '0')

function entryDaysAgo(daysAgo: number, i: number): Entry {
  const d = new Date()
  d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() - daysAgo)
  const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T12:00:00`
  return {
    id: `old${i}`,
    createdAt: iso,
    updatedAt: iso,
    parts: [{ type: 'text', content: `桂花拿铁 ${i}` }],
    status: 'ready',
  }
}

// React controlled input：走原生 setter + input 事件。
function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('search 结果卡「今天」锚定真实系统时钟', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    setCurrentLang('zh')
    localStorage.clear() // useRecentSearches
    document.body.innerHTML = ''
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('finds and highlights a user-written title', async () => {
    const entry = { ...entryDaysAgo(0, 0), title: '实验备忘' }
    useUiStore.setState({ entries: [entry], aiByEntry: {}, categories: [], tags: [] })
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Routes>
            <Route path="/" element={<Search />} />
            <Route path="/detail/:id" element={<p>条目详情</p>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    const input = container.querySelector('input[type="text"]') as HTMLInputElement
    await act(async () => typeInto(input, '实验'))
    const result = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('实验备忘'))
    expect(result).toBeDefined()
    expect(result?.querySelector('mark')?.textContent).toBe('实验')
  })

  it('filters by date with an empty search field and can clear the selection', async () => {
    useUiStore.setState({
      entries: [entryDaysAgo(0, 0), entryDaysAgo(3, 1)],
      aiByEntry: {}, categories: [], tags: [],
    })
    await act(async () => root.render(<MemoryRouter><Search /></MemoryRouter>))
    const button = (label: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
    expect(button('筛选')).toBeDefined()
    await act(async () => button('筛选')?.click())
    expect(button('今天')).toBeDefined()
    await act(async () => button('今天')?.click())
    expect(button('今天')?.getAttribute('aria-pressed')).toBe('true')
    expect(container.textContent).toContain('桂花拿铁 0')
    expect(container.textContent).not.toContain('桂花拿铁 1')
    await act(async () => button('清除筛选')?.click())
    expect(container.textContent).not.toContain('桂花拿铁 0')
  })

  it('restores the query, filters and expanded result list when returning from detail', async () => {
    const entries = Array.from({ length: 32 }, (_, i) => entryDaysAgo(0, i))
    useUiStore.setState({ entries, aiByEntry: {}, categories: [], tags: [] })

    function Detail() {
      const navigate = useNavigate()
      return <button onClick={() => navigate(-1)}>从详情返回</button>
    }

    await act(async () => {
      root.render(
        <MemoryRouter>
          <Routes>
            <Route path="/" element={<main><Search /></main>} />
            <Route path="/detail/:id" element={<Detail />} />
          </Routes>
        </MemoryRouter>,
      )
    })
    const button = (text: string) =>
      [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(text))!
    await act(async () => typeInto(container.querySelector('input[type="text"]')!, '桂花'))
    await act(async () => button('筛选').click())
    await act(async () => button('今天').click())
    await act(async () => button('查看更多结果').click())
    const result = button('桂花拿铁 31')
    container.querySelector('main')!.scrollTop = 450
    await act(async () => result.click())
    await act(async () => button('从详情返回').click())

    expect(container.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('桂花')
    expect(button('筛选').getAttribute('aria-expanded')).toBe('true')
    expect(button('今天').getAttribute('aria-pressed')).toBe('true')
    expect(button('桂花拿铁 31')).toBe(document.activeElement)
    expect(container.querySelector('main')?.scrollTop).toBe(450)
  })

  it('previews a match in a late transcript when the AI summary has no match', async () => {
    const entry: Entry = {
      ...entryDaysAgo(0, 0),
      title: '旧会议录音',
      parts: [{ type: 'audio', ref: 'audio-1', durationSec: 50, transcript: '会议开始。'.repeat(60) + '预算上限定为两万元。' }],
    }
    const ai: EntryAi = {
      id: 'ai-1', entryId: entry.id, version: 1, category: 'meeting', tags: [],
      facets: {}, summary: '同事讨论了下周的安排。', modelUsed: 'test', createdAt: entry.createdAt,
    }
    useUiStore.setState({ entries: [entry], aiByEntry: { [entry.id]: ai }, categories: [], tags: [] })
    await act(async () => root.render(<MemoryRouter><Search /></MemoryRouter>))
    await act(async () => typeInto(container.querySelector('input[type="text"]')!, '预算上限'))
    const result = [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(entry.title!))
    expect(result?.querySelector('mark')?.textContent).toBe('预算上限')
    expect(result?.textContent).toContain('两万元')
    expect(result?.textContent).not.toContain('会议开始。'.repeat(10))
  })

  it('matches and highlights punctuation in a literal, case-insensitive query', async () => {
    const entries = [
      { ...entryDaysAgo(0, 0), title: 'C++ 读书笔记' },
      { ...entryDaysAgo(0, 1), title: 'C 读书笔记' },
    ]
    useUiStore.setState({ entries, aiByEntry: {}, categories: [], tags: [] })
    await act(async () => root.render(<MemoryRouter><Search /></MemoryRouter>))
    await act(async () => typeInto(container.querySelector('input[type="text"]')!, 'c++'))
    expect(container.querySelector('mark')?.textContent).toBe('C++')
    expect(container.textContent).not.toContain('C 读书笔记')
  })

  it('最新条目为 3 天前 → 结果卡显 M/D 而非「今天 HH:mm」', async () => {
    useUiStore.setState({ entries: [entryDaysAgo(3, 0)], aiByEntry: {}, categories: [], tags: [] })
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Search />
        </MemoryRouter>,
      )
    })
    const input = container.querySelector('input[type="text"]') as HTMLInputElement
    expect(input).toBeTruthy()
    await act(async () => {
      typeInto(input, '桂花')
    })

    // 结果卡时间 span：「{相对时间} · {模态}」。过滤器区另有「今天」chip，须锚到卡片。
    const timeSpan = [...container.querySelectorAll('span')].find((s) => s.textContent?.includes(' · '))
    expect(timeSpan).toBeDefined()
    expect(timeSpan!.textContent).not.toContain('今天')
    const threeDaysAgo = new Date()
    threeDaysAgo.setDate(threeDaysAgo.getDate() - 3)
    expect(timeSpan!.textContent).toContain(`${threeDaysAgo.getMonth() + 1}/${threeDaysAgo.getDate()}`)
  })
})
