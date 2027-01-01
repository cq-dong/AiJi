import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLang } from '@/app/currentLang'
import { setCurrentOwner } from '@/app/currentOwner'
import { useUiStore } from '@/app/store'
import type { ChatMessage, Conversation, Entry } from '@/domain/types'
import { shellEn, shellZh } from './chatShellStrings'
import Chat from './index'

vi.mock('@/app/di', () => ({ di: { storage: {}, llm: {} } }))
// 只挂载外壳，回答内容与回答内部交互由独立测试覆盖。
vi.mock('./AiBubble', () => ({ AiBubble: () => null }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const initial = useUiStore.getState()
const stamp = '2026-10-08T10:30:00'
const send = vi.fn(async (_text: string) => {})
const stop = vi.fn()
const resolve = vi.fn(async () => {})
const conversation = (id: string, title: string): Conversation => ({
  id, updatedAt: stamp, messages: [{ id: 'u-' + id, role: 'user', content: title, createdAt: stamp }],
})
const first = conversation('a', '第一段对话')
const second = conversation('b', '第二段对话')
const note = (title: string, createdAt: string): Entry => ({
  id: title, title, createdAt, updatedAt: createdAt, status: 'ready', parts: [],
})
const reminder: ChatMessage = {
  id: 'r', role: 'assistant', content: '', createdAt: stamp, kind: 'actionConfirm',
  action: {
    op: 'createReminder', status: 'pending', entryHint: '寄信', reminderLabel: '寄信',
    reminderDueAt: '2030-02-01T12:30:20', candidates: [], toCategorySlug: '', toCategoryLabel: '',
  },
}
const pending = { ...first, messages: [...first.messages, reminder] }

let container: HTMLDivElement
let root: Root
const input = () => container.querySelector('textarea')!
const buttons = () => Array.from(container.querySelectorAll('button'))
function button(text: string) {
  const found = buttons().find((b) => b.getAttribute('aria-label') === text || b.textContent?.trim() === text)
  expect(found, text).toBeDefined()
  return found!
}
async function click(el: HTMLElement) {
  await act(async () => { el.click() })
}
async function change(value: string, el: HTMLInputElement | HTMLTextAreaElement = input()) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function enter(init: KeyboardEventInit = {}) {
  await act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', ...init }))
  })
}
type Patch = Partial<typeof initial>
async function patch(values: Patch) {
  await act(async () => { useUiStore.setState(values) })
}
async function mount(values: Patch = {}) {
  useUiStore.setState({
    conversation: null, chatList: [], chatLoading: 'idle', online: true, entries: [], aiByEntry: {},
    sendMessage: send, stopChat: stop, resolveChatAction: resolve, refreshChatList: vi.fn(async () => {}),
    ...values,
  })
  await act(async () => { root.render(<MemoryRouter><Chat /></MemoryRouter>) })
}

beforeEach(() => {
  vi.clearAllMocks()
  setCurrentLang('zh')
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  setCurrentOwner('local')
  setCurrentLang('zh')
  useUiStore.setState(initial, true)
})

describe('聊天外壳', () => {
  it('双语键一致，隐私说明可展开和收起，无记录时不声称有记录', async () => {
    expect(Object.keys(shellZh).sort()).toEqual(Object.keys(shellEn).sort())
    expect(Object.keys(shellZh).every((key) => key.startsWith('chat.'))).toBe(true)
    setCurrentLang('en')
    await mount()
    const disclosure = container.querySelector<HTMLButtonElement>('header [aria-expanded]')!
    const details = document.getElementById(disclosure.getAttribute('aria-controls')!)!
    expect(details.hidden).toBe(true)
    expect(container.textContent).toContain(shellEn['chat.shell.prompt'])
    expect(container.textContent).not.toContain('This week')
    await click(disclosure)
    expect(details.hidden).toBe(false)
    expect(details.textContent).toContain('enabled memories')
    await click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
  })

  it('只用当前账号的有效记录，按本地自然周计数，点建议只填入并聚焦', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(stamp))
    await mount({ entries: [
      note('周一开工', '2026-10-05T00:01:00'),
      { ...note('已删', stamp), deletedAt: stamp },
      { ...note('他人笔记', stamp), ownerId: 'other' },
      note('下周计划', '2026-10-15T00:01:00'),
      note('真实标题', '2026-10-08T09:30:00'),
      note('上周', '2026-10-04T23:59:00'),
    ] })
    expect(container.textContent).toContain('本周 · 2 条记录')
    expect(container.textContent).not.toMatch(/已删|他人笔记|下周计划/)
    await click(buttons().find((b) => b.textContent?.includes('真实标题'))!)
    expect(input().value).toBe('「真实标题」里写了什么？')
    expect(document.activeElement).toBe(input())
    expect(send).not.toHaveBeenCalled()
  })

  it('保留换行，中文组合期间及 229 不发，离线快捷键不能绕过禁用', async () => {
    await mount()
    await change('  去看海  ')
    await enter()
    await enter({ ctrlKey: true, shiftKey: true })
    await enter({ metaKey: true, isComposing: true })
    await enter({ ctrlKey: true, keyCode: 229 })
    input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await enter({ ctrlKey: true })
    input().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await patch({ online: false })
    await enter({ metaKey: true })
    expect(send).not.toHaveBeenCalled()
    expect(input().value).toBe('  去看海  ')
    await patch({ online: true })
    await enter({ ctrlKey: true })
    expect(send).toHaveBeenCalledExactlyOnceWith('去看海')
    expect(input().value).toBe('')
  })

  it('等待时可写下一条，停止生成无参数且不发送或清空草稿', async () => {
    await mount({ conversation: first, chatLoading: 'answer' })
    expect(input().disabled).toBe(false)
    await change('下一个问题')
    await enter({ metaKey: true })
    await click(button('停止生成'))
    expect(stop).toHaveBeenCalledExactlyOnceWith()
    expect(send).not.toHaveBeenCalled()
    await patch({ chatLoading: 'idle' })
    expect(input().value).toBe('下一个问题')
    await click(button('发送'))
    expect(send).toHaveBeenCalledExactlyOnceWith('下一个问题')
  })

  it('老 WebView 按折行增高，五行封顶，清空后恢复单行', async () => {
    await mount()
    let height = 72
    Object.defineProperty(input(), 'scrollHeight', { get: () => height })
    await change('一\n二\n三')
    expect(input().style.height).toBe('92px')
    height = 212
    await change('一\n二\n三\n四\n五\n六\n七\n八')
    expect(input().style.height).toBe('140px')
    height = 24
    await change('')
    expect(input().style.height).toBe('44px')
  })

  it('实时转写接在原草稿后，断网仍可停录，不自动发送', async () => {
    const startChatVoice = vi.fn(async () => {
      useUiStore.setState({ chatVoice: { recording: true, interim: '呀', finalized: '你好', micDenied: false } })
    })
    const stopChatVoice = vi.fn(async () => {
      useUiStore.setState({ chatVoice: initial.chatVoice })
      return '你好呀'
    })
    await mount({ startChatVoice, stopChatVoice })
    await change('开场')
    await click(button('语音输入'))
    expect(input().readOnly).toBe(true)
    expect(input().value).toBe('开场 你好呀')
    await patch({ online: false })
    await click(button('停止语音'))
    expect(stopChatVoice).toHaveBeenCalledOnce()
    expect(input().readOnly).toBe(false)
    expect(input().value).toBe('开场 你好呀')
    expect(send).not.toHaveBeenCalled()
  })

  it('切换账号时不显示上个账号的实时转写，也不接收迟到的最终转写', async () => {
    let finish!: (value: string) => void
    const late = new Promise<string>((resolveSpeech) => { finish = resolveSpeech })
    const startChatVoice = vi.fn(async () => {
      useUiStore.setState({ chatVoice: { ...initial.chatVoice, recording: true, interim: '旧账号' } })
    })
    const stopChatVoice = vi.fn(async () => {
      const speech = await late
      useUiStore.setState({ chatVoice: initial.chatVoice })
      return speech
    })
    await mount({ startChatVoice, stopChatVoice })
    await click(button('语音输入'))
    expect(input().value).toBe('旧账号')
    await click(button('停止语音'))
    await act(async () => setCurrentOwner('other'))
    expect(input().value).toBe('')
    await change('新账号')
    await act(async () => { finish('迟到的内容') })
    expect(stopChatVoice).toHaveBeenCalledOnce()
    expect(input().value).toBe('新账号')
  })

  it('记忆回执仍能撤销', async () => {
    const deleteMemory = vi.fn(async () => {})
    const receipt: ChatMessage = {
      role: 'assistant', createdAt: stamp, content: '记忆回执', id: 'm', kind: 'memoryConfirm', memoryId: 'memory',
    }
    await mount({ conversation: { ...first, messages: [receipt] }, deleteMemory })
    await click(button('撤销记忆'))
    expect(deleteMemory).toHaveBeenCalledExactlyOnceWith('memory')
    expect(container.textContent).toContain('已从记忆中删除')
  })

  it('新会话、历史会话各自恢复草稿，账号来回切换时连空会话草稿也会清掉', async () => {
    const load = vi.fn(async () => { useUiStore.setState({ conversation: first }) })
    await mount({ conversation: first, chatList: [first, second], loadConversation: load })
    await change('只属于甲')
    await click(button('新会话'))
    expect(input().value).toBe('')
    await change('未发的新问题')
    await click(button('历史'))
    const row = buttons().find((b) => b.textContent?.includes('第一段对话'))!
    expect(row.textContent).toContain('草稿')
    await click(row)
    expect(load).toHaveBeenCalledWith('a')
    expect(container.querySelector('[role=dialog]')).toBeNull()
    expect(input().value).toBe('只属于甲')
    await patch({ conversation: second })
    expect(input().value).toBe('')
    await patch({ conversation: null })
    expect(input().value).toBe('未发的新问题')
    await act(async () => setCurrentOwner('B'))
    expect(input().value).toBe('')
    await act(async () => setCurrentOwner('local'))
    await patch({ conversation: first })
    expect(input().value).toBe('')
  })

  it('删除历史需要二次确认，取消不删，删除后不恢复旧草稿', async () => {
    const remove = vi.fn(async () => { useUiStore.setState({ chatList: [], conversation: null }) })
    await mount({ conversation: first, chatList: [first], deleteChatConversation: remove })
    await change('这条将被删除')
    await click(button('历史'))
    expect(container.querySelector('button button, [role="button"] button')).toBeNull()
    await click(button('删除'))
    await click(button('取消'))
    expect(remove).not.toHaveBeenCalled()
    await click(button('删除'))
    await click(button('删除'))
    expect(remove).toHaveBeenCalledExactlyOnceWith('a')
    await patch({ conversation: first })
    expect(input().value).toBe('')
  })

  it('上翻可跳回底部，之后继续跟随', async () => {
    await mount({ conversation: first })
    const scroller = container.querySelector<HTMLElement>('[role="region"]')!
    Object.defineProperties(scroller, { scrollHeight: { value: 980 }, clientHeight: { value: 450 } })
    scroller.scrollTop = 80
    await act(async () => { scroller.dispatchEvent(new Event('scroll')) })
    await click(button('跳至最新'))
    expect(scroller.scrollTop).toBe(980)
    expect(container.querySelector('[aria-label="跳至最新"]')).toBeNull()
  })

  it('提醒编辑校验空标题，按本地时间转 ISO，失败后保留修改可重试', async () => {
    resolve.mockRejectedValueOnce(new Error('failed'))
    await mount({ conversation: pending })
    await click(button('编辑'))
    const title = container.querySelector<HTMLInputElement>('input[type="text"]')!
    const time = container.querySelector<HTMLInputElement>('input[type="datetime-local"]')!
    expect(time.value).toBe('2030-02-01T12:30')
    await change(' ', title)
    expect(button('确认').disabled).toBe(true)
    await change('  到邮局寄信 ', title)
    await change('', time)
    expect(button('确认').disabled).toBe(true)
    await change('2030-03-05T08:10', time)
    expect(resolve).not.toHaveBeenCalled()
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('r', {
      reminderLabel: '到邮局寄信', reminderDueAt: new Date('2030-03-05T08:10').toISOString(),
    })
    expect(title.value.trim()).toBe('到邮局寄信')
    expect(button('确认').disabled).toBe(false)
    await click(button('还原'))
    await click(button('确认'))
    expect(resolve).toHaveBeenLastCalledWith('r', 'confirm')
  })

  it('仅改标题不截断原时间，编辑后未改则沿用 confirm', async () => {
    await mount({ conversation: pending })
    await click(button('编辑'))
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('r', 'confirm')
    await change('买邮票', container.querySelector<HTMLInputElement>('input[type="text"]')!)
    await click(button('确认'))
    expect(resolve).toHaveBeenLastCalledWith('r', { reminderLabel: '买邮票', reminderDueAt: '2030-02-01T12:30:20' })
  })
})

it('选笔记保留待发问题，整理、自测等快捷提问先填入输入框，不自动发送', async () => {
  await mount({ entries: [note('物理课复习', stamp), note('自测错题', stamp)] })
  await change('草稿')
  await click(button('选笔记'))
  const notes = container.querySelectorAll<HTMLButtonElement>('.focus-choice')
  await click(notes[0])
  await click(notes[1])
  await click(button('开始新对话 · 2'))
  expect(input().value).toBe('草稿')
  expect(useUiStore.getState().conversation?.focusEntryIds).toEqual(['物理课复习', '自测错题'])
  await click(button('考考我'))
  expect(input().value).toContain('先别告诉我答案')
  expect(send).not.toHaveBeenCalled()
})

it('纯录音无文字时给出转写指引，来源移入私密后收起整个限定会话', async () => {
  const entry: Entry = { ...note('未完成的采访', stamp), parts: [{ type: 'audio', ref: 'clip', durationSec: 10 }] }
  await mount({ entries: [entry], conversation: { ...first, focusEntryIds: [entry.id] } })
  expect(container.textContent).toContain('请先转写')
  expect(input()).toBeNull()
  await act(async () => useUiStore.setState({ entries: [] }))
  expect(container.textContent).toContain('有笔记已不可用')
  expect(container.textContent).not.toContain('第一段对话')
  expect(container.textContent).not.toContain('未完成的采访')
})
