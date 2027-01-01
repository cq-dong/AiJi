import 'fake-indexeddb/auto'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { di } from '@/app/di'
import { clearScheduledTimeout } from '@/app/reminderScheduler'
import { useUiStore } from '@/app/store'
import { taskReminderKey } from '@/domain/chatTasks'
import type { ChatMessage, Entry, Reminder } from '@/domain/types'
import { AiBubble } from './AiBubble'
import { answerText } from './bubbleContent'

vi.mock('@/ui/quoteCard', () => ({ QuoteCard: () => null }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const initial = useUiStore.getState()
const language = getCurrentLang()
const createdAt = '2026-10-08T10:30:00Z'
const note: Entry = {
  id: 'note-a', title: '评审会', createdAt, updatedAt: createdAt, status: 'ready',
  parts: [{ type: 'text', content: '发出初稿' }],
}
const url = 'https://example.org/draft'
const reply: ChatMessage = {
  id: 'answer', role: 'assistant', createdAt, citedEntryIds: [note.id],
  content: '安排\n\n- [ ] **发出**[初稿](' + url + ')（见 note-a）\n- [x] 归档',
  webSources: [{ url, title: '初稿' }],
}
const create = vi.fn<typeof initial.createTaskReminder>()
const check = vi.fn<typeof initial.setChatTask>()
const tool = vi.fn<typeof initial.resolveChatAction>()
let host: HTMLDivElement
let root: Root
const bells = () => host.querySelectorAll<HTMLButtonElement>('.reply-markdown button[aria-haspopup="dialog"]')
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const body = () => host.querySelector<HTMLElement>('.reply-markdown')!
const title = () => dialog()!.querySelector<HTMLInputElement>('input[type="text"]')!
const option = (text: string) => Array.from(dialog()!.querySelectorAll('button')).find(b => b.textContent === text)!

async function render(msg = reply, focusEntryIds?: string[]) {
  await act(async () => {
    useUiStore.setState({ conversation: { id: 'thread', updatedAt: createdAt, messages: [msg], focusEntryIds } })
    root.render(<MemoryRouter><AiBubble msg={msg} fresh={false} isLatest onSuggest={vi.fn()} /></MemoryRouter>)
  })
}

async function click(element: HTMLElement) {
  await act(async () => { element.click() })
}

async function change(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  setCurrentLang('zh')
  useUiStore.setState({
    entries: [note], reminders: [], aiByEntry: {}, createTaskReminder: create.mockReset().mockResolvedValue(),
    setChatTask: check.mockReset().mockResolvedValue(), resolveChatAction: tool.mockReset(),
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useUiStore.setState(initial, true)
  setCurrentLang(language)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('指定笔记清单保留勾选、链接与引用，点铃铛只打开确认面板，取消不创建', async () => {
  await render(reply, [note.id])
  expect(bells()).toHaveLength(1)
  expect(body().querySelector('a[target="_blank"]')?.getAttribute('href')).toBe(url)
  expect(body().querySelector('.reply-citation')?.getAttribute('href')).toBe('/detail/note-a')
  const original = answerText(body())
  expect(original).toMatch(/☐ 发出初稿《评审会》\n+☑ 归档/)
  await click(body().querySelector<HTMLInputElement>('input')!)
  expect(check).toHaveBeenCalledExactlyOnceWith(reply, 3, true)
  expect(dialog()).toBeNull()
  await click(bells()[0])
  expect(title().value).toBe('发出初稿')
  expect(answerText(body())).toBe(original)
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(dialog()).toBeNull()
  expect(create).not.toHaveBeenCalled()
  expect(tool).not.toHaveBeenCalled()
  expect(check).toHaveBeenCalledTimes(1)
})

it('只有点创建才按原消息对象、行号、用户选定的时间和内容保存一次', async () => {
  let finish!: () => void
  create.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await render(reply, [note.id])
  await click(bells()[0])
  await change(title(), '发送修订稿')
  await click(option('自定义'))
  const time = '2099-03-02T15:40'
  await change(dialog()!.querySelector<HTMLInputElement>('input[type="datetime-local"]')!, time)
  expect(create).not.toHaveBeenCalled()
  const submit = option('创建提醒')
  await click(submit)
  expect(submit.disabled).toBe(true)
  await click(submit)
  expect(create).toHaveBeenCalledExactlyOnceWith(reply, 3, new Date(time).toISOString(), '发送修订稿')
  expect(create.mock.calls[0][0]).toBe(reply)
  await act(async () => finish())
  expect(dialog()).toBeNull()
  expect(check).not.toHaveBeenCalled()
  expect(tool).not.toHaveBeenCalled()
})

it('纯对话没有来源时，经用户确认保存独立提醒，不关联笔记', async () => {
  const msg: ChatMessage = { id: 'free', role: 'assistant', createdAt, content: '- [ ] **给花浇水**' }
  const taskKey = taskReminderKey(msg, 1)
  const savedForTask = async () => (await di.storage.listReminders()).filter(r => r.taskKey === taskKey)
  const permission = vi.spyOn(di.localNotifications, 'requestPermission').mockResolvedValue(true)
  const schedule = vi.spyOn(di.localNotifications, 'schedule').mockResolvedValue()
  vi.spyOn(di.localNotifications, 'cancel').mockResolvedValue()
  useUiStore.setState({ entries: [], createTaskReminder: initial.createTaskReminder })
  await render(msg)
  await di.storage.saveConversation(useUiStore.getState().conversation!)
  try {
    await click(bells()[0])
    expect(title().value).toBe('给花浇水')
    await click(option('明天 09:00'))
    expect(permission).not.toHaveBeenCalled()
    expect(await savedForTask()).toHaveLength(0)
    await act(async () => {
      option('创建提醒').click()
      await vi.waitFor(() => expect(schedule).toHaveBeenCalledTimes(1))
    })
    const saved = await savedForTask()
    expect(saved).toHaveLength(1)
    expect(saved[0].label).toBe('给花浇水')
    expect(saved[0].entryId).toBeUndefined()
    expect(saved[0].sourceEntryIds).toBeUndefined()
    expect(dialog()).toBeNull()
    expect(bells()).toHaveLength(0)
    expect(body().textContent).toContain('已设提醒')
    expect(fetch).not.toHaveBeenCalled()
  } finally {
    for (const reminder of useUiStore.getState().reminders) clearScheduledTimeout(reminder.id)
  }
})

it('英文面板失败后可重试，任务变化时不沿用旧面板', async () => {
  setCurrentLang('en')
  create.mockRejectedValueOnce(new Error('STORAGE_ERROR'))
  await render()
  expect(bells()[0].getAttribute('aria-label')).toBe('Set a reminder for the task on line 3')
  await click(bells()[0])
  await change(title(), 'Send a draft')
  await click(option('Tomorrow 09:00'))
  await click(option('Create reminder'))
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain('Could not save')
  expect(title().value).toBe('Send a draft')
  await click(option('Create reminder'))
  expect(create).toHaveBeenCalledTimes(2)
  expect(dialog()).toBeNull()
  await click(bells()[0])
  await render({ ...reply, taskChecks: { 3: true } })
  expect(dialog()).toBeNull()
  expect(bells()).toHaveLength(0)
})

it('引用块、松散有序列表和嵌套清单只提取本项文本，不带引用编码、图片、子任务或代码块', async () => {
  const content = [
    '> 1. [ ] **整理** `v2` &amp; ~~旧稿~~  ', '>    [核对][doc]（见 <note-a>）',
    '>    - [ ] 给小林发信 [note-a]', '>', '> 2. [ ] 订票 ![插图](https://example.org/img) aji_ref16 [aji_ref17]',
    '', '[doc]: ' + url, '', '~~~md', '- [ ] 示例', '~~~',
  ].join('\n')
  await render({ ...reply, content })
  expect(bells()).toHaveLength(3)
  for (const [i, text] of ['整理 v2 & 旧稿 核对', '给小林发信', '订票'].entries()) {
    await click(bells()[i])
    expect(title().value).toBe(text)
    await click(dialog()!.querySelector<HTMLButtonElement>('button[aria-label="关闭"]')!)
  }
  expect(create).not.toHaveBeenCalled()
})

it('指定笔记未逐项引用时仍可确认，长待办完整展示，替换为同 ID 新消息时收起面板', async () => {
  const text = '把下周会议的附件和所有需要事先确认的各组材料发到项目群'
  const msg = { ...reply, citedEntryIds: [], content: '- [ ] **' + text + '**' }
  await render(msg, [note.id])
  await click(bells()[0])
  expect(title().value).toBe(text)
  expect(dialog()?.textContent).toContain(text)
  await render({ ...msg, content: '- [ ] 另一项任务' }, [note.id])
  expect(dialog()).toBeNull()
  await click(bells()[0])
  expect(title().value).toBe('另一项任务')
  await act(async () => useUiStore.setState({ conversation: null }))
  expect(dialog()).toBeNull()
  expect(bells()).toHaveLength(0)
  expect(create).not.toHaveBeenCalled()
})

it('匹配原消息和行号，已设提醒与完成进度独立，复制正文不带提醒状态', async () => {
  const reminder: Reminder = {
    id: 'r', taskKey: taskReminderKey(reply, 3), dueAt: '2035-01-01T09:00:00Z',
    label: '编辑过的标题', createdAt, status: 'pending',
  }
  useUiStore.setState({ reminders: [reminder] })
  await render()
  expect(bells()).toHaveLength(0)
  expect(body().textContent).toContain('已设提醒')
  expect(answerText(body())).not.toMatch(/提醒|编辑过/)
  await render({ ...reply, taskChecks: { 3: true, 4: false } })
  expect(bells()).toHaveLength(1)
  expect(bells()[0].closest('li')?.textContent).toContain('归档')
  expect(body().textContent).toContain('已设提醒')
  await act(async () => useUiStore.setState({ reminders: [{ ...reminder, status: 'snoozed' }] }))
  expect(body().textContent).toContain('已稍后')
  expect(bells()).toHaveLength(1)
  await render({ ...reply, id: 'another' })
  expect(bells()).toHaveLength(1)
  expect(body().textContent).not.toContain('已设提醒')
  expect(create).not.toHaveBeenCalled()
})

it('来源转私密、删除、缺失或不属于当前账户时立即关闭入口和已打开的面板', async () => {
  for (const entries of [[{ ...note, privateAt: createdAt }], [{ ...note, deletedAt: createdAt }],
    [{ ...note, ownerId: 'another' }], []]) {
    await act(async () => useUiStore.setState({ entries: [note] }))
    await render()
    await click(bells()[0])
    expect(dialog()).toBeTruthy()
    await act(async () => useUiStore.setState({ entries }))
    expect(dialog()).toBeNull()
    expect(bells()).toHaveLength(0)
  }
  expect(create).not.toHaveBeenCalled()
})

it('不向残缺回答、系统回执和含失效来源的回答提供提醒', async () => {
  const unavailable: Partial<ChatMessage>[] = [
    { role: 'user' }, { streaming: true }, { interrupted: 'network' }, { error: true },
    { actionReceiptFor: 'card' }, { kind: 'memoryConfirm' },
    { trace: { recalled: [{ id: 'missing', label: '原题' }] } }, { sources: [{ id: 'missing', excerpt: '' }] },
  ]
  for (const patch of unavailable) {
    await render({ ...reply, ...patch })
    expect(bells()).toHaveLength(0)
  }
  await render(reply, [note.id, 'missing'])
  expect(bells()).toHaveLength(0)
  expect(create).not.toHaveBeenCalled()
})
