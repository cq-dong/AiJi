import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import type { ChatMessage, Entry } from '@/domain/types'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { useUiStore } from '@/app/store'
import { AiBubble } from './AiBubble'
import { bubbleEn, bubbleZh } from './bubbleStrings'

vi.mock('@/app/di', () => ({ di: { llm: {}, storage: {} } }))
vi.mock('@/ui/quoteCard', () => ({
  QuoteCard: ({ entry, onClose }: { entry: Entry; onClose: () => void }) => (
    <div role="dialog">
      <time>{entry.createdAt}</time>
      <p>{entry.parts[0].type === 'text' && entry.parts[0].content}</p>
      <button onClick={onClose}>关闭</button>
    </div>
  ),
}))

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const original = useUiStore.getState()
const language = getCurrentLang()
const createdAt = '2025-02-06T12:35:00'
const entry: Entry = {
  id: 'note-a', title: '下周的展览', createdAt, updatedAt: createdAt, status: 'ready',
  parts: [
    { type: 'text', content: '约小周看版画。' },
    { type: 'audio', ref: 'clip', durationSec: 5, transcript: '说好先去北门取票，再沿着运河往南走。' },
  ],
}
const save = vi.fn<(text: string) => Promise<string>>()
const retry = vi.fn<(id: string, mode?: 'retry' | 'continue') => Promise<void>>()
const suggest = vi.fn()
const copy = vi.fn<(text: string) => Promise<void>>()
const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
let container: HTMLDivElement
let root: Root

function Destination() {
  const { pathname, state } = useLocation()
  return <output>{JSON.stringify({ pathname, state })}</output>
}

async function render(patch: Partial<ChatMessage>, isLatest = true) {
  const msg: ChatMessage = { id: 'answer', role: 'assistant', content: '去看版画。', createdAt, ...patch }
  await act(async () => {
    root.render(
      <MemoryRouter>
        <AiBubble key={msg.id} msg={msg} fresh={false} isLatest={isLatest} onSuggest={suggest} />
        <Destination />
      </MemoryRouter>,
    )
  })
}

function button(label: string) {
  const result = Array.from(container.querySelectorAll('button')).find(el => el.textContent === label)
  expect(result, label).toBeDefined()
  return result!
}

async function click(target: string | HTMLElement) {
  await act(async () => { (typeof target === 'string' ? button(target) : target).click() })
}

beforeEach(() => {
  setCurrentLang('zh')
  save.mockReset().mockResolvedValue('saved-note')
  retry.mockReset().mockResolvedValue(undefined)
  suggest.mockReset()
  copy.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } })
  useUiStore.setState({
    entries: [entry], aiByEntry: {}, online: true, chatLoading: 'idle', saveChatNote: save, retryChat: retry,
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  setCurrentLang(language)
  useUiStore.setState(original, true)
  if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
})

describe('回答正文和来源', () => {
  it('中英文并列引用归并成一张来源卡，定位到转写原文，忽略已删除或臆造的来源', async () => {
    const excerpt = '先去北门取票，再沿着运河往南走。'
    useUiStore.setState({ entries: [
      entry,
      { ...entry, id: 'gone', deletedAt: createdAt },
      { ...entry, id: 'other', ownerId: 'other-account', title: '他人的记录' },
    ] })
    await render({
      content: '**北门取票（见 note-a、fake）**，沿河走。(See note-a, gone) [note-a]',
      citedEntryIds: ['note-a', 'note-a', 'gone', 'other'],
      sources: [{ id: 'note-a', excerpt }, { id: 'note-a', excerpt }, { id: 'missing', excerpt: '旧账号记录' }],
      trace: { recalled: [{ id: 'note-a', label: '别显示摘要' }] },
    })
    expect(container.querySelector('strong')?.textContent).toBe('北门取票')
    const notes = container.querySelectorAll<HTMLButtonElement>('.reply-note')
    expect(notes).toHaveLength(1)
    expect(notes[0].textContent).toContain('下周的展览')
    expect(notes[0].textContent).toContain(excerpt)
    expect(notes[0].querySelector('time')?.dateTime).toBe(createdAt)
    await click(bubbleZh['chat.bubble.evidence'])
    expect(container.textContent).not.toMatch(/note-a|fake|gone|旧账号记录|别显示摘要|他人的记录/)
    await click(notes[0])
    expect(JSON.parse(container.querySelector('output')!.textContent!)).toEqual({
      pathname: '/detail/note-a', state: { highlight: excerpt },
    })
  })

  it('兼容没有 sources 的旧内联引用，原文已编辑则不再引用过时的快照', async () => {
    await render({ content: '周末看展（见 note-a）' })
    expect(container.querySelector('.reply-note')?.textContent).toContain('约小周看版画。')
    await render({ sources: [{ id: 'note-a', excerpt: '过期的原文' }] })
    expect(container.textContent).not.toContain('过期的原文')
    expect(container.querySelector('.reply-note')?.textContent).toContain('约小周看版画。')
  })

  it('多条来源按引用顺序折叠，保留跨段落的原文和空白', async () => {
    const ids = ['note-a', 'note-b', 'note-c']
    const excerpt = '约小周看版画。\n说好先去北门取票'
    useUiStore.setState({ entries: ids.toReversed().map(id => ({ ...entry, id })) })
    await render({
      content: '安排（见 <note-a>、`note-b`、[note-c]）。',
      sources: ids.map(id => ({ id, excerpt })),
    })
    expect(container.querySelector('.reply-markdown')?.textContent).toBe('安排。')
    expect(container.querySelectorAll('.reply-note')).toHaveLength(2)
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    await click(toggle)
    const notes = container.querySelectorAll<HTMLButtonElement>('.reply-note')
    expect(notes).toHaveLength(3)
    await click(notes[2])
    expect(JSON.parse(container.querySelector('output')!.textContent!)).toEqual({
      pathname: '/detail/note-c', state: { highlight: excerpt },
    })
  })

  it('支持 GFM 和代码块，屏蔽 HTML、图片、伪造 URL 和危险协议，真实链接不重复列出', async () => {
    const official = 'https://example.org/print?day=1&lang=zh'
    const other = 'https://example.org/tickets'
    const bad = ['javascript:alert', 'data:text/html,hi', 'file:///local', '//example.org/print', 'https://user@example.org/']
    await render({
      content: [
        '### 开放时间', '', '|日期|时间|', '|---|---|', '|周末|9:00|', '',
        '~~闭馆~~ **开馆** [公告][web] [假链接](https://example.org/print?day=2)',
        '', '[web]: ' + official, '', '![隐私](https://example.org/tickets)',
        '![隐私2](https://tracker.invalid/)', '<img src="https://tracker.invalid/pixel">',
        '<script>alert(1)</script>', '', '~~~ts', 'const x = 1', '~~~', '',
        ...bad.map(url => '[外链](' + url + ')'),
      ].join('\n'),
      webSources: [
        { title: '重复公告', url: official }, { title: '购票', url: other }, { title: '重复购票', url: other },
        ...bad.map(url => ({ title: '危险', url })),
      ],
    })
    expect(container.querySelector('h3')?.textContent).toBe('开放时间')
    expect(container.querySelector('tbody')?.textContent).toContain('9:00')
    expect(container.querySelector('pre code')?.textContent).toContain('const x = 1')
    expect(container.querySelector('del')?.textContent).toBe('闭馆')
    expect(container.querySelector('img, script, iframe')).toBeNull()
    const anchors = Array.from(container.querySelectorAll('a'))
    expect(anchors.map(a => a.href)).toEqual([official, other])
    expect(anchors.every(a => a.rel.includes('noreferrer') && a.rel.includes('noopener'))).toBe(true)
    expect(container.textContent).not.toMatch(/危险|重复公告|重复购票|tracker|alert\(1\)/)
    await render({ content: 'https://example.org/tickets [公告](' + official + ')' })
    expect(container.querySelector('a')).toBeNull()
  })

  it('流式未闭合引用与推理块不泄漏，也不在生成时提供导出或追问', async () => {
    await render({
      streaming: true, content: '<think>内部过程</think>去北门（见 note-a，note-b',
      followUps: ['来得及吗？'], trace: { reasoning: '内部推理' },
    })
    expect(container.textContent).toContain('去北门')
    expect(container.textContent).not.toMatch(/note-|内部|来得及|复制|存为记录|卡片/)
    await render({ content: '<think>未闭合内容', streaming: true })
    expect(container.textContent).not.toContain('未闭合内容')
  })
})

describe('已完成回答的操作', () => {
  it('复制、保存和制卡使用同一份无标记正文，保存成功后直接打开记录', async () => {
    await render({
      content: '### 行程\n\n1. **北门**取票（见 note-a）\n2. 沿河走 (see note-a)\n\n[公告](https://example.org/)',
      webSources: [{ url: 'https://example.org/', title: '官网' }, { url: 'https://example.org/map', title: '地图' }],
    })
    await click('复制')
    const text = copy.mock.calls[0][0]
    expect(text).toMatch(/^行程\n+北门取票\n+沿河走\n+公告$/)
    expect(container.textContent).toContain('已复制')
    await click('存为记录')
    expect(save).toHaveBeenCalledWith(text)
    await click('做成卡片')
    expect(container.querySelector('[role="dialog"] p')?.textContent).toBe(text)
    expect(container.querySelector('[role="dialog"] time')?.textContent).toBe(createdAt)
    await click('关闭')
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    await click('查看记录')
    expect(save).toHaveBeenCalledTimes(1)
    expect(container.querySelector('output')?.textContent).toContain('/detail/saved-note')
  })

  it('复制和保存失败有反馈，保存中防止重复，失败后可重新保存', async () => {
    copy.mockRejectedValueOnce(new Error('copy denied'))
    let reject!: (err: Error) => void
    save.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    await render({})
    await click('复制')
    expect(container.textContent).toContain('复制失败')
    await click('存为记录')
    expect(button('保存中…').disabled).toBe(true)
    await click('保存中…')
    expect(save).toHaveBeenCalledTimes(1)
    await act(async () => { reject(new Error('SAVE_FAILED')) })
    expect(container.textContent).not.toContain('SAVE_FAILED')
    expect(container.textContent).toContain('记录没能保存')
    await click('存为记录')
    expect(save).toHaveBeenCalledTimes(2)
    expect(button('查看记录')).toBeDefined()
  })

  it('只在末条回答显示去重的追问，并调用 onSuggest', async () => {
    const msg = { followUps: [' 开放到几点？ ', '开放到几点？', ' ', '怎么走？（见 note-a）'] }
    await render(msg, false)
    expect(container.textContent).not.toContain('开放到几点')
    await render(msg)
    expect(container.querySelectorAll('.reply-followups button')).toHaveLength(2)
    await click('怎么走？')
    expect(suggest).toHaveBeenCalledWith('怎么走？')
  })

  it('仅含外链图片时不清空剪贴板、不创建空记录或空白卡片', async () => {
    await render({ content: '![像素](https://example.org/pixel.png)' })
    await click('复制')
    await click('存为记录')
    await click('做成卡片')
    expect(container.textContent).toContain(bubbleZh['chat.bubble.noText'])
    expect(container.querySelector('img, [role="dialog"]')).toBeNull()
    expect(copy).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
})

describe('重试与续答', () => {
  it.each(['network', 'reload'] as const)('%s 中断保留部分回答，续答和重试只提供给末组', async interrupted => {
    const msg = { interrupted, content: '在北门', followUps: ['去吗？'] }
    await render(msg, false)
    expect(container.textContent).toContain('在北门')
    expect(container.textContent).toContain(bubbleZh[`chat.bubble.${interrupted}`])
    expect(container.querySelector('button')).toBeNull()
    await render(msg)
    expect(container.textContent).not.toMatch(/去吗|复制|存为记录|卡片/)
    await click('继续回答')
    expect(retry).toHaveBeenCalledWith('answer', 'continue')
    await click('重新回答')
    expect(retry).toHaveBeenLastCalledWith('answer', 'retry')
  })

  it('手动停止可重新生成，不可重试的失败不留操作', async () => {
    await render({ interrupted: 'stopped', content: '' })
    expect(container.textContent).toContain('已停止')
    expect(container.textContent).not.toContain('继续回答')
    await click('重新生成')
    expect(retry).toHaveBeenCalledWith('answer', 'retry')
    await render({ error: true, retryable: false })
    expect(container.querySelector('button')).toBeNull()
  })

  it('旧错误、内部推理、重试异常都不显示原文，离线禁用，联网后可重试', async () => {
    const msg = { error: true, content: 'LLM_PROVIDER_FAILED:IdleTimeout', trace: { reasoning: '内部推理', error: 'AUTH_502' } }
    useUiStore.setState({ online: false })
    await render(msg)
    expect(button('重新回答').disabled).toBe(true)
    await act(async () => useUiStore.setState({ online: true }))
    retry.mockRejectedValueOnce(new Error('RETRY_FAILED'))
    await click('重新回答')
    expect(container.textContent).not.toMatch(/内部推理|LLM_PROVIDER_FAILED|AUTH_502|RETRY_FAILED|IdleTimeout/)
    expect(container.textContent).toContain('稍后再试')
    await click('重新回答')
    expect(retry).toHaveBeenCalledTimes(2)
  })

  it('英文文案注册并保留与中文相同的键', async () => {
    expect(Object.keys(bubbleEn).sort()).toEqual(Object.keys(bubbleZh).sort())
    setCurrentLang('en')
    await render({ interrupted: 'network' })
    expect(button('Continue')).toBeDefined()
    expect(button('Try again')).toBeDefined()
    await render({})
    expect(button('Save as note')).toBeDefined()
  })

  it('只接受 store 的已知错误提示，切换语言时同步翻译', async () => {
    const msg = { error: true, content: '请先在设置中配置可用的 AI 服务。' }
    await render(msg)
    expect(container.textContent).toContain(msg.content)
    setCurrentLang('en')
    await render(msg)
    expect(container.textContent).toContain('Set up an AI service in Settings')
    await render({ ...msg, content: msg.content + ' AUTH_403' })
    expect(container.textContent).not.toContain('AUTH_403')
  })
})
