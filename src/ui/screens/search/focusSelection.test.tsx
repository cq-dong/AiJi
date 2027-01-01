import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { useUiStore } from '@/app/store'
import type { Entry, EntryAi } from '@/domain/types'
import Search from './index'

vi.mock('@/app/di', () => ({ di: { storage: {}, llm: {} } }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const original = useUiStore.getState()
const owner = getCurrentOwner()
const lang = getCurrentLang()
const start = vi.fn(original.startFocusChat)
const send = vi.fn(original.sendMessage)
const date = '2026-06-10T09:30:00Z'
const note = (id: string, patch: Partial<Entry> = {}): Entry => ({
  id, ownerId: 'local', title: id, createdAt: date, updatedAt: date, status: 'ready',
  parts: [{ type: 'text', content: '会议记录' }], ...patch,
})
let root: Root
let container: HTMLDivElement

beforeEach(() => {
  setCurrentOwner('local')
  setCurrentLang('zh')
  start.mockClear()
  send.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  setCurrentOwner(owner)
  setCurrentLang(lang)
  useUiStore.setState(original, true)
})

async function mount(entries: Entry[]) {
  useUiStore.setState({ entries, startFocusChat: start, sendMessage: send })
  await act(async () => root.render(
    <MemoryRouter initialEntries={['/search']}>
      <Routes>
        <Route path="/search" element={<Search />} />
        <Route path="/detail/:id" element={<p>详情页</p>} />
        <Route path="/chat" element={<p>对话页</p>} />
      </Routes>
    </MemoryRouter>,
  ))
}

async function search(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="text"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function button(label: string, scope: ParentNode = container) {
  const found = [...scope.querySelectorAll('button')].find(b =>
    b.getAttribute('aria-label') === label || b.textContent?.includes(label))
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}

const click = (label: string, scope?: ParentNode) => act(async () => button(label, scope).click())
const sheet = () => document.querySelector('[role="dialog"]')!
const enter = '选择记录，一起问 AI'

describe('搜索页一起问 AI', () => {
  it('仅在有结果时显示入口，按选取顺序跨词保留，打开空对话且不发消息', async () => {
    await mount([note('方案'), note('预算')])
    expect(container.textContent).not.toContain(enter)
    await search('缺席')
    expect(container.textContent).not.toContain(enter)
    await search('预算')
    await click(enter)
    expect(button('一起问 AI').disabled).toBe(true)
    await click('预算')
    await search('')
    expect(button('已选 1/8')).toBeDefined()
    await search('方案')
    await click('方案')
    await search('缺席')
    await click('已选 2/8')
    expect(sheet().textContent).toMatch(/预算.*方案/)
    expect(start).not.toHaveBeenCalled()
    await click('一起问 AI', sheet())
    expect(start).toHaveBeenCalledExactlyOnceWith(['预算', '方案'])
    expect(container.textContent).toBe('对话页')
    expect(useUiStore.getState().conversation).toMatchObject({ focusEntryIds: ['预算', '方案'], messages: [] })
    expect(send).not.toHaveBeenCalled()
  })

  it('筛选结果也能选，清除筛选和换词后可逐个取消、清空或退出，恢复点击打开详情', async () => {
    await mount([note('方案'), note('预算')])
    await click('筛选')
    await click('文本')
    await click(enter)
    await click('方案')
    await click('预算')
    await click('清除筛选')
    await search('方案')
    expect(button('方案').getAttribute('aria-pressed')).toBe('true')
    await click('已选 2/8')
    await click('取消选择「预算」', sheet())
    expect(sheet().textContent).not.toContain('预算')
    await click('清空选择', sheet())
    expect(sheet()).toBeNull()
    expect(button('方案').getAttribute('aria-pressed')).toBe('false')
    expect(button('一起问 AI').disabled).toBe(true)
    await click('方案')
    await click('退出选择')
    await click(enter)
    expect(button('已选 0/8')).toBeDefined()
    await click('退出选择')
    await click('方案')
    expect(container.textContent).toBe('详情页')
    expect(start).not.toHaveBeenCalled()
  })

  it('第九条不可选，取消一条后可补选，拒绝创建时保留选择', async () => {
    await mount(Array.from({ length: 9 }, (_, i) => note(`议题${i}`)))
    await search('议题')
    await click(enter)
    for (let i = 0; i < 8; i++) await click(`议题${i}`)
    expect(button('议题8').disabled).toBe(true)
    await click('议题8')
    await click('议题1')
    await click('议题8')
    start.mockReturnValueOnce(false)
    await click('一起问 AI')
    expect(start).toHaveBeenCalledExactlyOnceWith(['议题0', '议题2', '议题3', '议题4', '议题5', '议题6', '议题7', '议题8'])
    expect(container.querySelector('[role="alert"]')).toBeTruthy()
    expect(button('已选 8/8')).toBeDefined()
    expect(send).not.toHaveBeenCalled()
  })

  it('隐藏私密、已删和异账号记录及其筛选项，已选记录失效后不再带入对话', async () => {
    const hidden = [note('私密', { privateAt: date }), note('已删', { deletedAt: date }), note('他人', { ownerId: 'other' })]
    const ai: EntryAi = {
      id: 'ai', entryId: '私密', version: 1, category: 'cat', tags: ['tag'], facets: { mood: '秘密心情' },
      summary: '秘密摘要', modelUsed: 'test', createdAt: date,
    }
    const tag = { slug: 'tag', label: '秘密标签', usageCount: 1, createdAt: date }
    useUiStore.setState({
      aiByEntry: { 私密: ai }, tags: [tag], categories: [{ ...tag, slug: 'cat', aliases: [], label: '秘密分类' }],
    })
    await mount([...hidden, note('公开'), note('转移')])
    await click('筛选')
    expect(container.textContent).not.toContain('秘密')
    await search('会议')
    expect(container.textContent).not.toMatch(/私密|已删|他人/)
    await click(enter)
    await click('转移')
    await click('公开')
    await click('已选 2/8')
    await act(async () => useUiStore.setState({ entries: [note('转移', { privateAt: date }), note('公开')] }))
    expect(document.body.textContent).not.toContain('转移')
    await act(async () => useUiStore.setState({ entries: [note('转移'), note('公开')] }))
    await click('一起问 AI', sheet())
    expect(start).toHaveBeenCalledExactlyOnceWith(['公开'])
  })

  it('账号切换时立即关闭清单并清除选择，同 ID 也不沿用', async () => {
    await mount([note('原记录')])
    await search('原记录')
    await click(enter)
    await click('原记录')
    await click('已选 1/8')
    await act(async () => {
      setCurrentOwner('other')
      useUiStore.setState({ entries: [note('原记录', { ownerId: 'other', title: '新记录' })] })
    })
    expect(sheet()).toBeNull()
    expect(container.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('')
    await search('新记录')
    await click(enter)
    expect(button('新记录').getAttribute('aria-pressed')).toBe('false')
    expect(start).not.toHaveBeenCalled()
  })

  it('单条展开可读原转写，删除最后一条后关闭清单且不随下次勾选重开', async () => {
    const recording = note('访谈', {
      parts: [{ type: 'audio', ref: 'sample', durationSec: 12, transcript: '原文里的预算是两万元' }],
    })
    const ai: EntryAi = {
      id: 'analysis', entryId: recording.id, version: 1, category: 'meeting', tags: [], facets: {},
      summary: '讨论预算', modelUsed: 'test', createdAt: date,
    }
    useUiStore.setState({ aiByEntry: { [recording.id]: ai } })
    await mount([recording, note('访谈提纲')])
    await search('访谈')
    await click(enter)
    await click('讨论预算')
    await click('已选 1/8')
    expect(sheet().textContent).toContain('讨论预算')
    await click('查看「访谈」', sheet())
    expect(sheet().textContent).toContain('原文里的预算是两万元')
    await act(async () => useUiStore.setState({ entries: [{ ...recording, deletedAt: date }, note('访谈提纲')] }))
    expect(sheet()).toBeNull()
    expect(button('一起问 AI').disabled).toBe(true)
    await click('访谈提纲')
    expect(sheet()).toBeNull()
    expect(button('已选 1/8')).toBeDefined()
  })
})
