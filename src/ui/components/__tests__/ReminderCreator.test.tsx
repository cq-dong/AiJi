import { act, StrictMode, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { ReminderCreator } from '../ReminderCreator'

// 只替换读写边界，保留真实组件、双语词典及本地时间转换。
const actions = vi.hoisted(() => ({
  confirmReminder: vi.fn(async (_entryId: string, _dueAt: string, _label: string) => {}),
  editReminder: vi.fn(async (_id: string, _dueAt: string, _label: string) => {}),
  updateEntryAi: vi.fn(async (_entryId: string, _patch: unknown) => {}),
}))
vi.mock('@/app/store', () => ({
  useUiStore: Object.assign(
    (select: (state: unknown) => unknown) => select({ settings: { language: getCurrentLang() } }),
    { getState: () => actions },
  ),
}))

type Props = ComponentProps<typeof ReminderCreator>
const language = getCurrentLang()
const onDone = vi.fn()
const onCreate = vi.fn<(dueAt: string, label: string) => Promise<void>>()
const suggestion = { dueAt: '2027-01-05T16:27:35+08:00', label: '送材料' }
const existing = { ...suggestion, id: 'r1', status: 'pending' as const, createdAt: '2026-12-30T00:00:00Z' }
let el: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2027, 0, 2, 8, 30)) // 周六，本地时间
  setCurrentLang('zh')
  vi.resetAllMocks()
  onCreate.mockResolvedValue(undefined)
  el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
})

afterEach(() => {
  act(() => root.unmount())
  el.remove()
  setCurrentLang(language)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function render(props: Partial<Props>) {
  act(() => root.render(<StrictMode><ReminderCreator title="买书" onDone={onDone} {...props} /></StrictMode>))
}

function button(text: string) {
  const found = Array.from(el.querySelectorAll('button')).find(b => b.textContent === text)
  expect(found, text).toBeDefined()
  return found!
}

const content = () => el.querySelector<HTMLInputElement>('input[type="text"]')!
const dateTime = () => el.querySelector<HTMLInputElement>('input[type="datetime-local"]')!
const selected = () => el.querySelector('button[aria-pressed="true"]')?.textContent
async function click(text: string) {
  await act(async () => button(text).click())
}

function change(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('ReminderCreator 创建与编辑', () => {
  it('独立弹层只保留一组有标注的输入和创建按钮，按本地时间提交', async () => {
    render({ compact: true, onCreate, title: '' })
    expect(el.textContent).not.toMatch(/AI|忽略|新建提醒/)
    expect(content().labels?.[0]?.textContent).toContain('提醒内容')
    expect(button('创建提醒').disabled).toBe(true)
    change(content(), '  还书  ')
    await click('自定义')
    expect(dateTime().getAttribute('aria-label') ?? dateTime().labels?.[0]?.textContent).toContain('时间')
    expect(dateTime().min).toBe('2027-01-02T08:31')
    change(dateTime(), '2027-01-04T09:15')
    await click('创建提醒')
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(new Date(2027, 0, 4, 9, 15).toISOString(), '还书')
    expect(actions.confirmReminder).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('onCreate 优先于条目确认且不暴露忽略操作', async () => {
    render({ entryId: 'e1', suggestion, onCreate })
    expect(el.textContent).not.toContain('忽略')
    await click('创建提醒')
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(suggestion.dueAt, suggestion.label)
    expect(actions.confirmReminder).not.toHaveBeenCalled()
    expect(actions.updateEntryAi).not.toHaveBeenCalled()
  })

  it('建议保留精确时间和偏移，只确认对应的条目', async () => {
    render({ entryId: 'e1', suggestion })
    expect(selected()).toContain('AI')
    change(content(), '  送两份材料 ')
    await click('创建待办')
    expect(actions.confirmReminder).toHaveBeenCalledExactlyOnceWith('e1', suggestion.dueAt, '送两份材料')
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('编辑永远按原提醒 id 保存，不显示 AI 建议和忽略', async () => {
    render({ existing, onCreate, entryId: 'e1', suggestion: { ...suggestion, label: '其他建议' } })
    expect(el.textContent).not.toMatch(/AI|忽略/)
    expect(content().value).toBe(existing.label)
    await click('保存修改')
    expect(actions.editReminder).toHaveBeenCalledExactlyOnceWith('r1', existing.dueAt, existing.label)
    expect(actions.confirmReminder).not.toHaveBeenCalled()
    expect(onCreate).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('编辑失败保留手动选择的时间和内容，重试不改成创建', async () => {
    actions.editReminder.mockRejectedValueOnce(new Error('storage'))
    render({ existing, compact: true, onCreate })
    await click('自定义')
    change(dateTime(), '2027-01-05T19:30')
    change(content(), ' 送三份材料 ')
    await click('保存修改')
    expect(onDone).not.toHaveBeenCalled()
    expect(el.querySelector('[role=alert]')).toBeTruthy()
    expect(dateTime().value).toBe('2027-01-05T19:30')
    expect(content().value).toBe(' 送三份材料 ')
    await click('保存修改')
    expect(actions.editReminder).toHaveBeenLastCalledWith('r1', new Date(2027, 0, 5, 19, 30).toISOString(), '送三份材料')
    expect(onCreate).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('忽略不受空内容限制，失败不关闭，重试只清除当前条目的建议', async () => {
    actions.updateEntryAi.mockRejectedValueOnce(new Error('storage'))
    render({ entryId: 'e2', title: '' })
    await click('忽略')
    expect(onDone).not.toHaveBeenCalled()
    expect(el.querySelector('[role=alert]')).toBeTruthy()
    await click('忽略')
    expect(actions.updateEntryAi).toHaveBeenLastCalledWith('e2', { reminderSuggestion: undefined, todoDismissed: true })
    expect(actions.confirmReminder).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledOnce()
  })

  it.each([undefined, '   '])('无回调且条目 id 为 %s 时不能误写或忽略', async entryId => {
    render({ entryId })
    expect(el.textContent).not.toContain('忽略')
    expect(button('创建提醒').disabled).toBe(true)
    await click('创建提醒')
    expect(actions.confirmReminder).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('编辑目标缺失时，即使传入创建回调也不写入', async () => {
    render({ existing: { ...existing, id: '' }, onCreate, entryId: 'e1' })
    await click('保存修改')
    expect(actions.editReminder).not.toHaveBeenCalled()
    expect(onCreate).not.toHaveBeenCalled()
    expect(actions.confirmReminder).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('独立保存失败保留草稿，允许重试，错误提示随语言切换', async () => {
    onCreate.mockRejectedValueOnce(new Error('storage'))
    render({ onCreate })
    change(content(), ' 修改后 ')
    await click('明天 18:00')
    await click('创建提醒')
    expect(onDone).not.toHaveBeenCalled()
    expect(el.querySelector('[role=alert]')?.textContent).toContain('重试')
    setCurrentLang('en')
    render({ onCreate })
    expect(el.querySelector('[role=alert]')?.textContent).toContain('try again')
    expect(content().value).toBe(' 修改后 ')
    expect(selected()).toBe('Tomorrow 18:00')
    await click('Create reminder')
    expect(onCreate).toHaveBeenLastCalledWith(new Date(2027, 0, 3, 18).toISOString(), '修改后')
    expect(onDone).toHaveBeenCalledOnce()
    expect(el.querySelector('[role=alert]')).toBeNull()
  })

  it('同一轮连点只写一次，完成前锁定内容、时间和忽略操作', async () => {
    let finish!: () => void
    actions.confirmReminder.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    render({ entryId: 'e1' })
    const save = button('创建待办')
    act(() => {
      save.click()
      save.click()
      button('忽略').click()
    })
    expect(actions.confirmReminder).toHaveBeenCalledOnce()
    expect(actions.updateEntryAi).not.toHaveBeenCalled()
    expect(content().matches(':disabled')).toBe(true)
    expect(button('自定义').matches(':disabled')).toBe(true)
    expect(onDone).not.toHaveBeenCalled()
    await act(async () => finish())
    expect(el.querySelector('[aria-busy=true]')).toBeNull()
    await click('创建待办')
    expect(actions.confirmReminder).toHaveBeenCalledOnce()
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('切换条目重置草稿，上一条目的异步完成不能关闭新编辑器', async () => {
    let finish!: () => void
    actions.confirmReminder.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    render({ entryId: 'e1' })
    change(content(), '第一条')
    await click('创建待办')
    render({ entryId: 'e2', title: '第二条' })
    await act(async () => finish())
    expect(onDone).not.toHaveBeenCalled()
    expect(content().value).toBe('第二条')
    await click('创建待办')
    expect(actions.confirmReminder).toHaveBeenLastCalledWith('e2', new Date(2027, 0, 2, 23, 59).toISOString(), '第二条')
    expect(onDone).toHaveBeenCalledOnce()
  })
})

describe('ReminderCreator 时间与校验', () => {
  it('拒绝空白内容和空、当前或已过期的自定义时间，不回填 23:59', async () => {
    render({ entryId: 'e1' })
    change(content(), '   ')
    await click('创建待办')
    expect(button('创建待办').disabled).toBe(true)
    change(content(), '带伞')
    await click('自定义')
    for (const value of ['', '2027-01-02T08:29', '2027-01-02T08:30']) {
      change(dateTime(), value)
      expect(button('创建待办').disabled).toBe(true)
      await click('创建待办')
    }
    expect(actions.confirmReminder).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it.each(['invalid', '2027-02-30T09:00:00Z', new Date(2027, 0, 2, 8, 30).toISOString()])(
    '不预选无效或过期的建议 %s，保留内容', dueAt => {
      render({ entryId: 'e1', suggestion: { ...suggestion, dueAt } })
      expect(selected()).toBe('今天 23:59')
      expect(el.textContent).not.toContain('AI · ')
      expect(content().value).toBe(suggestion.label)
    },
  )

  it('过期的已有提醒必须重新选时间，不能自动顺延', async () => {
    render({ existing: { ...existing, dueAt: existing.createdAt } })
    expect(button('保存修改').disabled).toBe(true)
    expect(selected()).toBe('自定义')
    expect(dateTime().getAttribute('aria-invalid')).toBe('true')
    await click('明天 09:00')
    await click('保存修改')
    expect(actions.editReminder).toHaveBeenCalledExactlyOnceWith('r1', new Date(2027, 0, 3, 9).toISOString(), existing.label)
  })

  it('精确到秒的建议到期时同步撤下，不擅自替用户改选其他时间', async () => {
    const dueAt = new Date(2027, 0, 2, 8, 30, 5).toISOString()
    render({ suggestion: { ...suggestion, dueAt }, entryId: 'e1' })
    expect(selected()).toContain('AI')
    act(() => { vi.advanceTimersByTime(5000) })
    expect(el.textContent).not.toContain('AI · ')
    expect(button('创建待办').disabled).toBe(true)
    await click('创建待办')
    expect(actions.confirmReminder).not.toHaveBeenCalled()
  })

  it('周六 09:00 到期后禁用旧选择，改选下周六才可以保存', async () => {
    vi.setSystemTime(new Date(2027, 0, 2, 8, 59, 59))
    render({ onCreate })
    await click('周六 09:00')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(button('创建提醒').disabled).toBe(true)
    expect(selected()).toBeUndefined()
    await click('下周六 09:00')
    await click('创建提醒')
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(new Date(2027, 0, 9, 9).toISOString(), '买书')
  })

  it('深夜不再展示已过期的今天，跨午夜后原选明天保持同一个时间点', async () => {
    vi.setSystemTime(new Date(2027, 0, 2, 23, 59, 59))
    render({ onCreate })
    expect(el.textContent).not.toContain('今天 23:59')
    expect(selected()).toBe('明天 09:00')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(selected()).toBe('今天 09:00')
    expect(button('今天 23:59')).toBeTruthy()
    await click('创建提醒')
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(new Date(2027, 0, 3, 9).toISOString(), '买书')
  })

  it('后台计时器没有触发时，点击保存仍按实时时钟拦截过期时间', async () => {
    render({ entryId: 'e1' })
    vi.setSystemTime(new Date(2027, 0, 3, 0, 1))
    await click('创建待办')
    expect(actions.confirmReminder).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    expect(button('创建待办').disabled).toBe(true)
  })
})
