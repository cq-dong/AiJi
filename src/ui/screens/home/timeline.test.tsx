import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLang } from '@/app/currentLang'
import { useUiStore } from '@/app/store'
import type { Entry, EntryAi, VideoPart } from '@/domain/types'
import Home from './index'

const { acquire } = vi.hoisted(() => ({
  acquire: vi.fn(async (ref: string) => ({ url: 'blob:' + ref, mime: '', release: vi.fn() })),
}))
vi.mock('@/app/mediaCache', () => ({ acquireMediaUrl: acquire, useMediaRevision: () => '0' }))
vi.mock('@/app/di', () => ({ di: { storage: {}, llm: {} } }))
vi.mock('@/app/proactive', () => ({ maybeGreeting: async () => null }))
vi.mock('@/app/weeklyReview', () => ({
  lastWeekRange: () => '2026-W01', WR_SEEN_PREFIX: 'weekly.', maybeRunWeeklyReview: async () => {},
}))
vi.mock('@/app/storageQuota', () => ({ refreshStorageQuota: async () => {} }))
vi.mock('@/ui/quoteCard', () => ({
  QuoteCard: ({ entry }: { entry: Entry }) => <div role="dialog">{entry.id}</div>,
}))

const photo = (ref: string): VideoPart => ({ type: 'video', ref, durationSec: 0, mediaType: 'image' })
const clip: VideoPart = { type: 'video', ref: 'clip', durationSec: 0, mime: 'video/webm' }
const entry = (id: string, parts: Entry['parts'], status: Entry['status'] = 'ready'): Entry => {
  const createdAt = new Date().toISOString()
  return { id, createdAt, updatedAt: createdAt, status, parts, title: id }
}

let main: HTMLElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setCurrentLang('zh')
  acquire.mockClear()
  main = document.createElement('main')
  document.body.append(main)
  root = createRoot(main)
})

afterEach(async () => {
  await act(async () => root.unmount())
  main.remove()
  vi.unstubAllGlobals()
})

async function render(entries: Entry[], aiByEntry: Record<string, EntryAi> = {}) {
  useUiStore.setState({
    entries, aiByEntry, online: true, justSaved: false, storageQuota: null,
    categories: [{ slug: 'print', label: '版画', usageCount: 1, aliases: [], createdAt: new Date().toISOString() }],
  })
  await act(async () => {
    root.render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/detail/:id" element={<div data-detail />} />
        </Routes>
      </MemoryRouter>,
    )
  })
}

async function click(label: string) {
  const button = [...main.querySelectorAll('button')].find((el) =>
    el.getAttribute('aria-label') === label || el.textContent === label,
  )
  expect(button, label).toBeDefined()
  await act(async () => button!.click())
}

describe('图文时间线', () => {
  it('跨文字和视频收集整篇照片，只读前两张，保留独立视频 poster、正文和语音总时长', async () => {
    await render([entry('海的两种蓝', [
      { type: 'audio', ref: 'a', durationSec: 55, transcript: '转写' },
      photo('sunset'), { type: 'text', content: '把日落和入夜放在一起。' },
      clip, photo('night'), photo('stars'),
      { type: 'audio', ref: 'b', durationSec: 14 },
    ])])
    const card = main.querySelector('article')!
    expect(card.querySelector('p')?.textContent).toBe('把日落和入夜放在一起。')
    expect(card.textContent).toContain('01:09')
    expect([...card.querySelectorAll('[data-media-ref]')].map((el) => el.getAttribute('data-media-ref')))
      .toEqual(['sunset', 'night'])
    expect(card.querySelector('.folio-more')?.textContent).toBe('+1')
    expect(card.querySelectorAll('button, video')).toHaveLength(0)
    expect(acquire.mock.calls.map(([ref]) => ref).sort()).toEqual(['clip.poster', 'night', 'sunset'])
    await act(async () => card.querySelector('img')!.click())
    expect(main.querySelector('[data-detail]')).not.toBeNull()
  })

  it('按媒体和类别筛选全量数据，再按 30 条截取，清除后恢复首屏', async () => {
    const records = Array.from({ length: 31 }, (_, i) => entry('T' + i, [{ type: 'text', content: '正文' }]))
    const image = entry('I', [photo('pic')])
    const video = entry('V', [clip])
    // 刻意让图片落在下一页。
    image.createdAt = video.createdAt = new Date(Date.now() - 1000).toISOString()
    await render([...records, image, video], {
      I: { id: 'i', entryId: 'I', category: 'print', tags: [], facets: {}, version: 1, modelUsed: 'local', createdAt: image.createdAt },
    })
    expect(main.querySelectorAll('article')).toHaveLength(30)
    await click('筛选')
    await click('图片')
    expect(main.querySelectorAll('article')).toHaveLength(1)
    expect(main.querySelector('article h3')?.textContent).toBe('I')
    await click('视频')
    expect(main.querySelector('article h3')?.textContent).toBe('V')
    const select = main.querySelector('select')!
    await act(async () => {
      select.value = 'print'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(main.textContent).toContain('没有匹配的条目')
    await click('全部')
    expect(main.querySelectorAll('article')).toHaveLength(1)
    expect(main.querySelector('article h3')?.textContent).toBe('I')
    await click('清除筛选')
    expect(main.querySelectorAll('article')).toHaveLength(30)
  })

  it('空白文字不盖住后续转写，单图和无标题语音不重复生成标题', async () => {
    const record = entry('sound', [
      { type: 'text', content: '  ' },
      photo('single'),
      { type: 'audio', durationSec: 9, ref: 'sound', transcript: '先用两种纸各打一张样。' },
    ])
    await render([{ ...record, title: undefined }])
    expect(main.querySelector('article h3')).toBeNull()
    expect(main.querySelector('article p')?.textContent).toBe('先用两种纸各打一张样。')
    expect(main.querySelectorAll('article figure')).toHaveLength(1)
    expect(main.querySelector('article')?.textContent).toContain('00:09')
  })

  it('失败和离线记录仍可预览、筛选和制卡，分享不打开详情', async () => {
    await render([
      entry('F', [photo('failed')], 'failed'),
      entry('O', [photo('offline')], 'offline-pending'),
      entry('P', [photo('processing')], 'processing'),
    ])
    expect(main.querySelectorAll('[data-media-ref]')).toHaveLength(3)
    await click('待处理 · 2')
    expect(main.querySelectorAll('article')).toHaveLength(2)
    expect(main.textContent).toContain('处理失败')
    expect(main.textContent).toContain('离线·待补跑')
    await click('分享卡片')
    expect(main.querySelector('[role="dialog"]')?.textContent).toBe('F')
    expect(main.querySelector('[data-detail]')).toBeNull()
  })

  it('英文单数、回到今天和键盘打开详情', async () => {
    setCurrentLang('en')
    await render([entry('A', [{ type: 'text', content: 'A' }])])
    expect(main.querySelector('header')?.textContent).toContain('1 entry')
    expect(main.querySelector('article p')).toBeNull()
    expect(main.textContent).not.toContain('Back to today')
    await act(async () => {
      main.scrollTop = 300
      main.dispatchEvent(new Event('scroll'))
    })
    await click('Back to today')
    expect(main.scrollTop).toBe(0)
    await act(async () => {
      main.querySelector('article')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(main.querySelector('[data-detail]')).not.toBeNull()
  })

  it('拖动结束后额外派发的 click 不打开详情，下次点按仍有效', async () => {
    await render([entry('swipe', [{ type: 'text', content: '正文' }])])
    const card = main.querySelector('article')!
    async function press(x: number) {
      await act(async () => {
        card.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 280 }))
        card.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: x }))
      })
    }
    await press(140)
    expect(main.querySelector('[data-detail]')).toBeNull()
    await press(277)
    expect(main.querySelector('[data-detail]')).not.toBeNull()
  })
})
