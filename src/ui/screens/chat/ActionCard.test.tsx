import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { t } from '@/app/i18n'
import { useUiStore } from '@/app/store'
import type { ChatMessage, Entry } from '@/domain/types'
import { ActionCard } from './ActionCard'
import { actionEn, actionZh } from './actionStrings'

vi.mock('@/app/di', () => ({ di: { storage: {}, llm: {} } }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

type Action = NonNullable<ChatMessage['action']>
const initial = useUiStore.getState()
const language = getCurrentLang()
const resolve = vi.fn<typeof initial.resolveChatAction>()
const stamp = '2026-12-09T13:05:00'
const first = {
  entryId: 'e1', label: '周三的安排', title: '周三的安排', excerpt: '去北门取票。',
  createdAt: stamp, fromCategory: 'work', fromCategoryLabel: '工作安排',
}
const second = {
  entryId: 'e2', label: '买书清单', excerpt: '在书店见。', updatedAt: '2026-12-11T14:06:00', fromCategory: 'books',
}
const base: Action = {
  status: 'pending', entryHint: '那条安排', candidates: [first],
  toCategorySlug: 'books', toCategoryLabel: '读书',
}
const undo = { updatedAt: stamp, aiVersion: 2 }
const live: Entry = {
  id: 'e2', title: '周末看展', createdAt: stamp, updatedAt: stamp, status: 'ready',
  parts: [{ type: 'text', content: '在展馆见。' }],
}
let el: HTMLDivElement
let root: Root

function CardInChat() {
  const msg = useUiStore(s => s.conversation!.messages[0])
  const { pathname, search, state } = useLocation()
  return <><ActionCard msg={msg} fresh={false} /><output data-state={JSON.stringify(state)}>{pathname + search}</output></>
}

const titleLink = () => el.querySelector<HTMLAnchorElement>('.chat-action a')!
const routeState = () => JSON.parse(el.querySelector('output')!.dataset.state!)

function update(patch: Partial<Action>) {
  const msg: ChatMessage = {
    id: 'msg', createdAt: stamp, role: 'assistant', kind: 'actionConfirm', content: '', action: { ...base, ...patch },
  }
  useUiStore.setState({ conversation: { id: 'chat', updatedAt: stamp, messages: [msg] } })
}

async function mount(patch: Partial<Action> = {}) {
  update(patch)
  await act(async () => root.render(<MemoryRouter><CardInChat /></MemoryRouter>))
}

function button(label: string) {
  const match = Array.from(el.querySelectorAll('button')).find(b => b.textContent?.trim() === label)
  expect(match, label).toBeDefined()
  return match!
}

const options = () => Array.from(el.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'))
async function click(target: HTMLElement) {
  await act(async () => target.click())
}

async function change(field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

beforeEach(() => {
  setCurrentLang('zh')
  el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
  resolve.mockReset().mockResolvedValue(undefined)
  const category = { createdAt: stamp, aliases: [], usageCount: 1 }
  useUiStore.setState({
    resolveChatAction: resolve,
    categories: [
      { ...category, slug: 'books', label: '读书' },
      { ...category, slug: 'trip', label: '出行' },
      { ...category, slug: 'other', label: '其他账号', ownerId: 'other' },
    ],
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  useUiStore.setState(initial, true)
  setCurrentLang(language)
})

describe('聊天动作卡', () => {
  it('中文和英文键一致，候选使用本地日期、摘录与类别显示名，打开原文不选中也不执行', async () => {
    expect(Object.keys(actionZh).sort()).toEqual(Object.keys(actionEn).sort())
    setCurrentLang('en')
    await mount({ op: 'renameEntry', text: 'Next week', status: 'ambiguous', candidates: [first, second] })
    expect(el.textContent).toContain('Rename note')
    expect(el.textContent).toContain('Before')
    expect(el.textContent).toContain('After')
    expect(el.textContent).not.toContain('chat.actionCard.')
    expect(el.querySelector('button button, [role=button] button')).toBeNull()
    expect(options()[0].textContent).toContain('2026-12-09 13:05')
    expect(options()[0].textContent).toContain('工作安排')
    expect(options()[1].textContent).toContain('读书')
    expect(options()[1].textContent).toContain('2026-12-11 14:06')
    expect(options()[1].textContent).toContain('在书店见。')
    expect(options().every(b => b.tabIndex === 0 && b.getAttribute('aria-pressed') === 'false')).toBe(true)
    await click(el.querySelector<HTMLButtonElement>('button[aria-label*="买书清单"]')!)
    expect(el.querySelector('output')?.textContent).toBe('/detail/e2')
    expect(button('Confirm').disabled).toBe(true)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('必须选择目标，原有标题随选择切换，未命名时不把自动摘要当作原有标题', async () => {
    await mount({ op: 'renameEntry', text: '周末', status: 'ambiguous', candidates: [first, second] })
    expect(button('确认').disabled).toBe(true)
    expect(el.textContent).toContain('周末')
    await click(options()[0])
    expect(el.querySelector('dd')?.textContent).toBe(first.title)
    await click(options()[1])
    expect(el.querySelector('dd')?.textContent).toBe('无标题')
    await click(button('编辑'))
    const input = el.querySelector('input')!
    expect(input.value).toBe('周末')
    await change(input, '  ')
    expect(button('确认').disabled).toBe(true)
    await change(input, ' 买书计划 ')
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', { entryId: 'e2', text: '买书计划' })
  })

  it('改分类沿用缺省 op，允许按显示名改选或新建，空名称不可确认', async () => {
    await mount()
    expect(el.querySelector('dd')?.textContent).toBe('工作安排')
    await click(button('编辑'))
    const select = el.querySelector('select')!
    expect(select.value).toBe('读书')
    expect(select.textContent).not.toContain('其他账号')
    await change(select, '出行')
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', { entryId: 'e1', categoryLabel: '出行' })
    await change(select, '')
    expect(button('确认').disabled).toBe(true)
    await change(el.querySelector('input')!, ' 票务 ')
    await click(button('确认'))
    expect(resolve).toHaveBeenLastCalledWith('msg', { entryId: 'e1', categoryLabel: '票务' })
    await click(button('还原'))
    await click(button('确认'))
    expect(resolve).toHaveBeenLastCalledWith('msg', { entryId: 'e1' })
  })

  it.each(['appendText', 'replaceText'] as const)('%s 预览、编辑与提交保留缩进、换行和首尾空白，仅拒绝纯空白', async op => {
    const text = '  北门  \n\t集合  \n'
    await mount({ op, text, oldText: '北门' })
    expect(el.querySelector('dd:last-child .whitespace-pre-wrap')?.textContent).toBe(text)
    await click(button('编辑'))
    const area = el.querySelector('textarea')!
    expect(area.value).toBe(text)
    await change(area, ' \t \n ')
    expect(button('确认').disabled).toBe(true)
    await change(area, ' 北门 \n')
    expect(button('确认').disabled).toBe(false)
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', { entryId: 'e1', text: ' 北门 \n' })
  })

  it('重名提案不默认选择，与原分类同名但 slug 不同仍可提交', async () => {
    const { categories } = useUiStore.getState()
    useUiStore.setState({ categories: [...categories, { ...categories[0], slug: 'books-two' }] })
    await mount({ candidates: [second], toCategorySlug: '', toCategoryLabel: '读书', isNewCategory: false })
    expect(button('确认').disabled).toBe(true)
    expect(el.querySelector('[role=alert]')?.textContent).toContain('同名')
    await click(button('编辑'))
    const select = el.querySelector('select')!
    expect(select.selectedOptions[0].disabled).toBe(true)
    expect(select.textContent).toContain('读书（books）')
    expect(select.textContent).toContain('读书（books-two）')
    await change(select, 'books')
    expect(button('确认').disabled).toBe(true)
    await change(select, 'books-two')
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', {
      entryId: 'e2', categoryLabel: '读书', categorySlug: 'books-two',
    })
    await change(select, 'trip')
    await click(button('确认'))
    expect(resolve).toHaveBeenLastCalledWith('msg', { entryId: 'e2', categoryLabel: '出行' })
    await click(button('还原'))
    expect(button('确认').disabled).toBe(true)
    await act(async () => update({ status: 'done', candidates: [second], appliedEntryId: 'e2', toCategorySlug: 'books-two' }))
    expect(el.textContent).toContain('读书（books-two）')
  })

  it('从普通提案改选同名项时只提交所选 slug，手输重名也不能绕过选择', async () => {
    const { categories } = useUiStore.getState()
    useUiStore.setState({ categories: [...categories, { ...categories[1], slug: 'second-trip' }] })
    await mount()
    await click(button('编辑'))
    const select = el.querySelector('select')!
    await change(select, '')
    await change(el.querySelector('input')!, '  出行 ')
    expect(button('确认').disabled).toBe(true)
    await change(select, 'second-trip')
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', {
      entryId: 'e1', categoryLabel: '出行', categorySlug: 'second-trip',
    })
  })

  it('追加保留原文摘录，提交纯文本，存储失败保留编辑内容并可原地重试', async () => {
    await mount({ op: 'appendText', text: '取两张票。' })
    expect(el.textContent).toContain(first.excerpt)
    expect(el.textContent).toContain('取两张票。')
    await click(button('编辑'))
    const input = el.querySelector('textarea')!
    await change(input, '**两张票**\n凭证留存')
    resolve.mockRejectedValueOnce(new Error('private storage details'))
    await click(button('确认'))
    expect(el.querySelector('[role=alert]')?.textContent).toContain('重试')
    expect(el.textContent).not.toContain('private storage details')
    expect(input.value).toBe('**两张票**\n凭证留存')
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledTimes(2)
    expect(resolve).toHaveBeenLastCalledWith('msg', { entryId: 'e1', text: '**两张票**\n凭证留存' })
  })

  it('精确替换保留原文，禁止空目标、相同内容和缺失原文', async () => {
    const replace = { op: 'replaceText', oldText: '北门', text: '南门' } as const
    await mount(replace)
    expect(el.querySelector('dd')?.textContent).toBe('北门')
    expect(el.textContent).toContain('南门')
    await click(button('编辑'))
    const input = el.querySelector('textarea')!
    await change(input, '北门')
    expect(button('确认').disabled).toBe(true)
    await change(input, '西门')
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', { entryId: 'e1', text: '西门' })
    await act(async () => update({ ...replace, oldText: undefined }))
    expect(button('确认').disabled).toBe(true)
    expect(el.querySelector('[role=alert]')?.textContent).toContain('缺少')
  })

  it('选择后的删除失败回退到 pending，不会默认删除第一条', async () => {
    const deletion: Partial<Action> = { op: 'deleteEntry', candidates: [first, second] }
    await mount({ ...deletion, status: 'ambiguous' })
    await click(options()[1])
    resolve.mockImplementationOnce(async () => update(deletion))
    await click(button('确认'))
    expect(el.querySelector('[role=alert]')?.textContent).toContain('重试')
    expect(options()[1].getAttribute('aria-pressed')).toBe('true')
    await click(button('确认'))
    expect(resolve.mock.calls).toEqual([['msg', { entryId: 'e2' }], ['msg', { entryId: 'e2' }]])
  })

  it('在同一帧连按确认和取消只执行一次，等待期间锁住编辑和目标选择', async () => {
    let release!: () => void
    resolve.mockReturnValueOnce(new Promise<void>(done => { release = done }))
    await mount({ status: 'ambiguous', candidates: [first] })
    expect(button('确认').disabled).toBe(true)
    await click(options()[0])
    await act(async () => {
      button('确认').click()
      button('确认').click()
      button('取消').click()
    })
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', { entryId: 'e1' })
    expect(Array.from(el.querySelectorAll('button')).every(b => b.disabled)).toBe(true)
    await act(async () => release())
    expect(button('确认').disabled).toBe(false)
  })

  it('成功使用 appliedEntryId 对应的对象，只在 done 且有凭证时允许撤销，撤销可重试', async () => {
    const done: Action = {
      ...base, status: 'done', candidates: [first, second], appliedEntryId: 'e2', op: 'replaceText',
      oldText: '书店', text: '展馆',
    }
    await mount(done)
    expect(el.textContent).toContain(second.label)
    expect(el.textContent).not.toContain(first.label)
    expect(el.textContent).toContain('书店 → 展馆')
    expect(el.querySelector('button')).toBeNull()
    await act(async () => update({ ...done, undo }))
    resolve.mockRejectedValueOnce(new Error('failed'))
    await act(async () => { button('撤销').click(); button('撤销').click() })
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', 'undo')
    expect(el.querySelector('[role=alert]')?.textContent).toContain('重试')
    resolve.mockImplementationOnce(async () => update({ ...done, status: 'undone', undo }))
    await click(button('撤销'))
    expect(el.textContent).toContain('已撤销')
    expect(el.textContent).toContain(second.label)
    expect(el.querySelector('button')).toBeNull()
  })

  it('条目后续又被修改时，已完成的回执不再展示无效的撤销按钮', async () => {
    useUiStore.setState({ hydrated: true, entries: [{
      id: 'e1', status: 'ready', createdAt: stamp, updatedAt: '2026-12-12T03:05:00', parts: [],
    }] })
    await mount({ status: 'done', appliedEntryId: 'e1', undo })
    expect(el.textContent).toContain('已有后续修改')
    expect(el.textContent).not.toContain('撤销')
  })

  it('确认改名、再次改名和撤销后跟随当前标题，点标题不触发撤销', async () => {
    useUiStore.setState({ hydrated: true, entries: [
      { ...live, id: first.entryId, title: first.title }, { ...live, title: second.label },
    ] })
    const rename: Partial<Action> = { op: 'renameEntry', text: live.title, candidates: [first, second], status: 'ambiguous' }
    const done: Partial<Action> = { ...rename, status: 'done', appliedEntryId: live.id, undo: { ...undo, aiVersion: 0 } }
    await mount(rename)
    await click(options()[1])
    resolve.mockImplementationOnce(async () => {
      useUiStore.setState({ entries: [live] })
      update(done)
    })
    await click(button('确认'))
    expect(resolve).toHaveBeenCalledExactlyOnceWith('msg', { entryId: live.id })
    expect(titleLink().textContent).toContain(live.title)
    expect(el.textContent).not.toContain(second.label)
    expect(el.querySelector('button a, a button')).toBeNull()
    await click(titleLink())
    expect(el.querySelector('output')?.textContent).toBe('/detail/e2')
    expect(routeState()).toBeNull()
    expect(resolve).toHaveBeenCalledTimes(1)
    await act(async () => useUiStore.setState({ entries: [{ ...live, title: '新展览' }] }))
    expect(titleLink().textContent).toContain('新展览')
    expect(el.textContent).not.toContain(live.title)
    resolve.mockImplementationOnce(async () => {
      useUiStore.setState({ entries: [{ ...live, title: '还原标题' }] })
      update({ ...done, status: 'undone', undo: undefined })
    })
    await click(button('撤销'))
    expect(titleLink().textContent).toContain('还原标题')
    expect(el.textContent).toContain('已撤销')
    await click(titleLink())
    expect(resolve).toHaveBeenLastCalledWith('msg', 'undo')
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  it.each(['appendText', 'replaceText'] as const)('%s 仅在正文仍包含写入内容时传递原样高亮，撤销后不高亮', async op => {
    const text = '  展馆\n[a+b] '
    const entry: Entry = { ...live, id: 'a/b?#', parts: [{ type: 'text', content: '约在' + text + '见。' }] }
    const done: Partial<Action> = {
      op, status: 'done', candidates: [first, { ...second, entryId: entry.id }], appliedEntryId: entry.id,
      text, oldText: '书店',
    }
    useUiStore.setState({ hydrated: true, entries: [entry] })
    await mount(done)
    await click(titleLink())
    expect(el.querySelector('output')?.textContent).toBe('/detail/a%2Fb%3F%23')
    expect(routeState()).toEqual({ highlight: text })
    await act(async () => useUiStore.setState({ entries: [{ ...entry, parts: [
      { type: 'audio', ref: 'clip', durationSec: 1, transcript: text },
    ] }] }))
    await click(titleLink())
    expect(routeState()).toBeNull()
    await act(async () => {
      useUiStore.setState({ entries: [entry] })
      update({ ...done, status: 'undone' })
    })
    await click(titleLink())
    expect(routeState()).toBeNull()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('单候选旧回执使用匹配的 AI 标题，多候选缺少目标时不猜测', async () => {
    useUiStore.setState({ hydrated: true, entries: [{ ...live, title: undefined, aiId: 'ai' }], aiByEntry: {
      e2: { entryId: 'e2', id: 'ai', titleSuggestion: '展览日程', version: 1, category: 'books',
        tags: [], facets: {}, createdAt: stamp, modelUsed: 'test' },
    } })
    await mount({ status: 'done', candidates: [second] })
    expect(titleLink().textContent).toContain('展览日程')
    expect(el.textContent).toContain('读书')
    await act(async () => update({ status: 'done', candidates: [first, second] }))
    expect(titleLink()).toBeNull()
    expect(el.textContent).not.toContain(base.entryHint)
  })

  it.each(['done', 'undone', 'stale', 'notFound', 'pending'] as const)('%s 不展示已删除、私密、其他账号或失效记录的快照', async status => {
    const action: Partial<Action> = {
      status, op: 'replaceText', candidates: [second], appliedEntryId: live.id, text: '替换后', oldText: '替换前',
      undo: { ...undo, aiVersion: 0 },
    }
    useUiStore.setState({ hydrated: true, entries: [live] })
    await mount(action)
    for (const entries of [[{ ...live, privateAt: stamp }], [{ ...live, deletedAt: stamp }], [{ ...live, ownerId: 'other' }], []]) {
      await act(async () => useUiStore.setState({ entries }))
      expect(el.innerHTML).not.toMatch(/买书清单|书店|周末看展|那条安排|替换前|替换后|2026-12-11|\/detail/)
      expect(el.querySelector('a, time, button[aria-pressed]')).toBeNull()
      expect(el.textContent).not.toMatch(/确认|撤销/)
    }
  })

  it('过滤失效候选后仍须手动选择，查看剩下的原文不等于选中', async () => {
    useUiStore.setState({ hydrated: true, entries: [live, { ...live, id: first.entryId, privateAt: stamp }] })
    await mount({ op: 'deleteEntry', candidates: [first, second] })
    expect(el.innerHTML).not.toMatch(/周三的安排|北门取票/)
    expect(options()).toHaveLength(1)
    await click(el.querySelector<HTMLButtonElement>('.action-open')!)
    expect(options()[0].getAttribute('aria-pressed')).toBe('false')
    expect(button('确认').disabled).toBe(true)
    expect(resolve).not.toHaveBeenCalled()
  })

  it('已知版本、删除凭证或会话归属时，载入前不显示旧快照', async () => {
    await mount({ status: 'done', candidates: [{ ...first, aiVersion: 0 }] })
    expect(el.innerHTML).not.toContain(first.label)
    await act(async () => update({ status: 'done', op: 'deleteEntry', appliedEntryId: 'e1', undo: { ...undo, deletedAt: stamp } }))
    expect(el.innerHTML).not.toContain(first.label)
    expect(el.querySelector('a, button')).toBeNull()
    await act(async () => update({ status: 'done', op: 'deleteEntry', appliedEntryId: 'e1' }))
    expect(el.innerHTML).not.toContain(first.label)
    await act(async () => {
      update({ status: 'done', candidates: [second] })
      useUiStore.setState(s => ({ conversation: { ...s.conversation!, ownerId: 'other' }, entries: [live] }))
    })
    expect(el.innerHTML).not.toMatch(/买书清单|周末看展|\/detail/)
  })

  it('已建提醒点标题进入提醒页，优先使用当前提醒，不重复创建', async () => {
    useUiStore.setState({ hydrated: true, reminders: [
      { id: 'msg', label: '去看展览', dueAt: stamp, createdAt: stamp, status: 'pending' },
    ] })
    await mount({ status: 'done', op: 'createReminder', candidates: [], reminderLabel: '旧提醒', reminderDueAt: stamp })
    expect(titleLink().textContent).toContain('去看展览')
    expect(el.textContent).not.toContain('旧提醒')
    await click(titleLink())
    expect(el.querySelector('output')?.textContent).toBe('/reminders')
    expect(resolve).not.toHaveBeenCalled()
    await act(async () => useUiStore.setState({ reminders: [] }))
    expect(el.innerHTML).not.toMatch(/旧提醒|去看展览/)
    expect(titleLink().textContent).toBe('查看提醒')
  })

  it('重启后回收站条目仍可撤销，最终版本由事务核验', async () => {
    useUiStore.setState({ hydrated: true, trashed: [{
      id: 'e1', status: 'ready', createdAt: stamp, updatedAt: stamp, deletedAt: stamp, parts: [],
    }], aiByEntry: {} })
    await mount({ status: 'done', op: 'deleteEntry', appliedEntryId: 'e1', undo: { ...undo, deletedAt: stamp } })
    expect(button('撤销').disabled).toBe(false)
    expect(el.innerHTML).not.toContain(first.label)
    expect(titleLink()).toBeNull()
    expect(el.textContent).toContain('回收站')
    await act(async () => {
      useUiStore.setState({ trashed: [], entries: [{ ...live, id: 'e1' }] })
      update({ status: 'undone', op: 'deleteEntry', appliedEntryId: 'e1' })
    })
    expect(titleLink().textContent).toContain(live.title)
    await click(titleLink())
    expect(el.querySelector('output')?.textContent).toBe('/detail/e1')
  })

  it('冲突卡只能查看实际目标，没有再次确认、编辑或撤销入口', async () => {
    await mount({ status: 'stale', candidates: [first, second], appliedEntryId: 'e2', undo })
    expect(el.querySelector('[role=alert]')?.textContent).toContain('冲突')
    expect(el.querySelectorAll('button')).toHaveLength(1)
    expect(el.querySelector('button')?.textContent).toContain('查看原记录')
    await click(el.querySelector('button')!)
    expect(el.querySelector('output')?.textContent).toBe('/detail/e2')
    expect(resolve).not.toHaveBeenCalled()
  })

  it.each(['chat.edit.busy', 'chat.edit.noChange', 'chat.edit.unsafe'] as const)('展示 %s 的本地化错误，允许重试', async key => {
    const message = t(key)
    resolve.mockRejectedValueOnce(new Error(message))
    await mount()
    await click(button('确认'))
    expect(el.querySelector('[role=alert]')?.textContent).toBe(message)
    expect(button('确认').disabled).toBe(false)
  })
})
