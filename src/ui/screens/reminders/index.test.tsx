import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang, type Lang } from '@/app/currentLang'
import { useUiStore } from '@/app/store'
import type { Entry, Reminder } from '@/domain/types'
import Reminders from './index'

vi.mock('@/app/store', async () => {
  const { create } = await import('zustand')
  return { useUiStore: create(() => ({ settings: { language: 'zh' } })) }
})

const initialLang = getCurrentLang()
const start = new Date(2026, 11, 31, 9)
const dueAt = new Date(2026, 11, 31, 16).toISOString()
const task: Reminder = { id: 'r', label: '还书', createdAt: start.toISOString(), status: 'pending', dueAt }
const entry: Entry = { id: 'a', title: '借阅清单', status: 'ready', createdAt: dueAt, updatedAt: dueAt, parts: [] }
const second = { ...entry, id: 'b', title: '书店路线' }
const multiple = { ...task, entryId: entry.id, sourceEntryIds: [second.id] }
const createReminder = vi.fn(async (_dueAt: string, _label: string) => {})
const editReminder = vi.fn(async (_id: string, _dueAt: string, _label: string) => {})
const snoozeReminder = vi.fn(async (_id: string, _minutes: number) => {})
const dismissReminder = vi.fn(async (_id: string) => {})
let root: Root
let host: HTMLDivElement
const query = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!
const click = async (selector: string) => act(async () => query(selector).click())
const button = (text: string) => [...host.querySelectorAll('button')]
  .find(el => !el.closest('[inert]') && el.textContent === text)!
const typeText = async (value: string) => act(async () => {
  const input = query<HTMLInputElement>('input[type="text"]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

function Location() {
  return <output>{useLocation().pathname}</output>
}

async function render(reminders: Reminder[], lang: Lang = 'zh') {
  setCurrentLang(lang)
  useUiStore.setState({
    reminders, entries: [entry, second], settings: { ...useUiStore.getState().settings, language: lang },
    createReminder, editReminder, snoozeReminder, dismissReminder,
  })
  await act(async () => root.render(
    <MemoryRouter initialEntries={['/reminders']}><Reminders /><Location /></MemoryRouter>,
  ))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(start)
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  setCurrentLang(initialLang)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('提醒主页面', () => {
  it('空态仅一处，右上角创建独立提醒，表单走真实共享编辑器', async () => {
    await render([])
    expect(host.querySelectorAll('section')).toHaveLength(0)
    expect(host.textContent).toContain('暂无待提醒事项')
    await click('header button')
    expect(query('[role="dialog"] h2').textContent).toBe('新建提醒')
    expect(query<HTMLInputElement>('input').value).toBe('')
    await typeText('  取快递  ')
    await act(async () => button('创建提醒').click())
    expect(createReminder).toHaveBeenCalledWith(new Date(2026, 11, 31, 23, 59).toISOString(), '取快递')
    expect(editReminder).not.toHaveBeenCalled()
  })

  it.each([task, { ...task, entryId: 'a', status: 'snoozed' as const }])('点开 $status 保留原提醒，改名不跳转', async r => {
    await render([r])
    expect(!!query('a')).toBe(!!r.entryId)
    await click('.reminder-edit')
    expect(query('[role="dialog"] h2').textContent).toBe('编辑提醒')
    expect(query<HTMLInputElement>('input').value).toBe('还书')
    await typeText('还书并续借')
    await act(async () => button('保存修改').click())
    expect(editReminder).toHaveBeenCalledWith(r.id, r.dueAt, '还书并续借')
    expect(createReminder).not.toHaveBeenCalled()
    expect(query('output').textContent).toBe('/reminders')
  })

  it('完成、稍后和回看相互独立，滑动按钮收起时不参加键盘导航', async () => {
    await render([{ ...task, entryId: 'a' }])
    expect(host.querySelectorAll('[inert] button')).toHaveLength(2)
    expect(query('.reminder-edit').getAttribute('aria-haspopup')).toBe('dialog')
    await act(async () => button('稍后 10 分钟').click())
    expect(snoozeReminder).toHaveBeenCalledWith(task.id, 10)
    await act(async () => button('完成').click())
    expect(dismissReminder).toHaveBeenCalledWith(task.id)
    expect(query('[role="dialog"]')).toBeNull()
    await click('a.reminder-note')
    expect(query('output').textContent).toBe('/detail/a')
  })

  it('失败可重试，保持原行，不触发其他动作', async () => {
    snoozeReminder.mockRejectedValueOnce(new Error('write failed'))
    await render([task])
    await act(async () => button('稍后 10 分钟').click())
    expect(query('[role="alert"]').textContent).toContain('请重试')
    await act(async () => button('稍后 10 分钟').click())
    expect(query('[role="alert"]')).toBeNull()
    expect(snoozeReminder).toHaveBeenCalledTimes(2)
    expect(dismissReminder).not.toHaveBeenCalled()
  })

  it('横滑释放后的鼠标点击不会编辑、完成或跳转，键盘激活仍然有效', async () => {
    await render([{ ...task, entryId: 'a' }])
    for (const target of [query('.reminder-edit'), button('完成'), query('a.reminder-note')]) {
      await act(async () => {
        target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 170 }))
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 90, detail: 1 }))
      })
    }
    expect(query('[role="dialog"]')).toBeNull()
    expect(query('output').textContent).toBe('/reminders')
    expect(dismissReminder).not.toHaveBeenCalled()
    await click('.reminder-edit')
    expect(query('[role="dialog"] h2').textContent).toBe('编辑提醒')
  })

  it('多来源分别可回看，任何来源转私密时关闭笔记选择，连历史数量也隐藏', async () => {
    await render([multiple, { ...multiple, id: 'old', status: 'fired' }])
    await click('.reminder-note')
    const links = [...host.querySelectorAll('[role="dialog"] a')]
    expect(links.map(a => a.getAttribute('href'))).toEqual(['/detail/a', '/detail/b'])
    expect(links.map(a => a.textContent)).toEqual([entry.title, second.title])
    await act(async () => useUiStore.setState({ entries: [entry, { ...second, privateAt: dueAt }] }))
    expect(query('[role="dialog"]')).toBeNull()
    expect(host.textContent).not.toContain(task.label)
    expect(host.textContent).not.toContain('历史记录')
  })

  it('打开编辑后次要来源进回收站，立即卸载表单，恢复来源也不重新打开', async () => {
    await render([multiple])
    await click('.reminder-edit')
    await act(async () => useUiStore.setState({ entries: [entry], trashed: [{ ...second, deletedAt: dueAt }] }))
    expect(query('[role="dialog"]')).toBeNull()
    expect(host.textContent).not.toContain(task.label)
    await act(async () => useUiStore.setState({ entries: [entry, second], trashed: [] }))
    expect(query('[role="dialog"]')).toBeNull()
    expect(host.textContent).toContain(task.label)
  })

  it('英文历史默认收起，只有历史时仍可清除、查看笔记，独立历史无空链接', async () => {
    await render([{ ...task, status: 'missed' }, { ...task, id: 'old', entryId: 'b', status: 'fired', label: 'Call' }], 'en')
    expect(query('h1').textContent).toBe('Reminders')
    expect(query('.reminders-history').getAttribute('aria-expanded')).toBe('false')
    expect(host.textContent).toContain('1 missed')
    expect(host.textContent).not.toContain('Call')
    await click('.reminders-history')
    expect(query('.reminders-history').getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelectorAll('a')).toHaveLength(1)
    expect(query('a').getAttribute('href')).toBe('/detail/b')
    expect(host.querySelectorAll('[inert] button')).toHaveLength(2)
    expect(query('.reminder-edit')).toBeNull()
    await click('button[aria-label="Clear"]:not([inert] *)')
    expect(dismissReminder).toHaveBeenCalledTimes(1)
    await click('.reminders-history')
    expect(host.textContent).not.toContain('Call')
  })

  it('跨过本地午夜、到点和从后台返回时，日期分组即时更新', async () => {
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59))
    await render([{ ...task, dueAt: new Date(2027, 0, 1, 0, 1).toISOString() }], 'en')
    expect(query('h2').textContent).toBe('Tomorrow')
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(query('h2').textContent).toBe('Today')
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(query('h2').textContent).toBe('Overdue')
    vi.setSystemTime(new Date(2026, 11, 28))
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(query('h2').textContent).toBe('Later')
  })
})
