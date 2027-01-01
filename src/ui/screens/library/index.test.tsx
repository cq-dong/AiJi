import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { useUiStore } from '@/app/store'
import type { Entry } from '@/domain/types'
import Library from './index'
import { ProjectSheet } from './ProjectSheet'

// Exercise the store and the domain rules with only an in-memory storage port.
vi.mock('@/app/di', () => ({ di: { storage: {
  noteTransaction: async (run: () => Promise<unknown>) => run(),
  listEntries: async () => useUiStore.getState().entries,
  getEntry: async (id: string) => useUiStore.getState().entries.find(e => e.id === id),
  getEntryAi: async () => undefined,
  saveEntry: async () => {},
} } }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const original = useUiStore.getState()
const owner = getCurrentOwner()
const lang = getCurrentLang()
const edit = vi.fn(original.editProject)
const favorite = vi.fn(original.setFavorite)
const start = vi.fn(original.startFocusChat)
const date = '2026-05-05T12:00:00Z'
const later = '2026-12-10T09:40:00Z'
const favorites = '/library?tab=favorites'
const project = '/library?project=Alpha'
const enter = '选择记录，一起问 AI'
const note = (id: string, patch: Partial<Entry> = {}): Entry => ({
  id, title: id, ownerId: 'local', createdAt: date, updatedAt: date,
  parts: [{ type: 'text', content: '现场速记' }], status: 'ready', ...patch,
})
const member = (id: string) => note(id, { projects: ['Alpha'], favoriteAt: date })
const hidden = [
  note('私密', { privateAt: date, projects: ['不可见'], favoriteAt: later }),
  note('已删', { deletedAt: date, projects: ['不可见'], favoriteAt: later }),
  note('他人', { ownerId: 'other', projects: ['不可见'], favoriteAt: later }),
]
let root: Root
let host: HTMLElement
let router: ReturnType<typeof createMemoryRouter>
const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]')!

beforeEach(() => {
  setCurrentOwner('local')
  setCurrentLang('zh')
  vi.clearAllMocks()
  host = document.createElement('main')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  router.dispose()
  host.remove()
  setCurrentOwner(owner)
  setCurrentLang(lang)
  useUiStore.setState(original, true)
})

async function mount(entries: Entry[], path = '/library') {
  useUiStore.setState({ hydrated: true, entries, editProject: edit, setFavorite: favorite, startFocusChat: start })
  router = createMemoryRouter([
    { path: '/library', element: <Library /> },
    { path: '/detail/:id', element: <p>Detail</p> },
    { path: '/chat', element: <p>Chat</p> },
    { path: '/', element: <p>Home</p> },
  ], { initialEntries: [path] })
  await act(async () => root.render(<RouterProvider router={router} />))
}

function button(label: string, scope = sheet() ?? host) {
  const result = Array.from(scope.querySelectorAll('button')).find(b =>
    b.getAttribute('aria-label') === label || b.textContent?.includes(label))
  if (!result) throw new Error('No button for ' + label)
  return result
}

const click = (label: string) => act(async () => button(label).click())
async function input(value: string, name = false) {
  const field = (sheet() ?? host).querySelector<HTMLInputElement>(name ? 'label input' : 'input[enterkeyhint="search"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('项目空间', () => {
  it('按创建时间显示最近记录，特殊字符可往返，详情返回时恢复检索和阅读位置', async () => {
    const name = 'A+B & C/#'
    await mount([...hidden, note('新建', { projects: [name], createdAt: later }),
      note('刚编辑', { projects: [name], updatedAt: later })])
    expect(host.textContent).not.toMatch(/不可见|私密|他人|已删/)
    const link = host.querySelector('li a') as HTMLAnchorElement
    expect(link.textContent).toContain('新建')
    expect(link.textContent).toContain('最近记录')
    expect(link.querySelector('time')?.dateTime).toBe(later)
    const cover = link.querySelector('img')?.getAttribute('src')
    expect(cover).toMatch(/^\/print\/.+\.webp$/)
    expect(link.textContent).toContain('2 条笔记')
    await act(async () => link.click())
    expect(new URLSearchParams(router.state.location.search).get('project')).toBe(name)
    expect(host.textContent).toMatch(/新建.*刚编辑/)
    await input('编辑')
    host.scrollTop = 124
    await click('刚编辑')
    expect(router.state.location).toMatchObject({ pathname: '/detail/刚编辑', state: { fromLibrary: true } })
    await act(async () => { await router.navigate(-1) })
    expect(host.querySelector('input')?.value).toBe('编辑')
    expect(host.scrollTop).toBe(124)
    expect(document.activeElement).toBe(button('刚编辑'))
    await click('项目空间')
    expect(router.state.location.search).toBe('')
    expect(host.querySelector('li img')?.getAttribute('src')).toBe(cover)
  })

  it('创建校验名称、重复和至少一条，失败保留跨词选择，允许一条笔记加入多个项目', async () => {
    await mount([...hidden, member('采访'), note('提纲')])
    await click('新建项目')
    expect(sheet().textContent).not.toMatch(/私密|他人|已删/)
    await input('　ＡｌＰＨＡ ', true)
    expect(sheet().textContent).toContain('同名项目')
    await input('字'.repeat(49), true)
    expect(sheet().textContent).toContain('最多 48')
    await input('  Ｂ   计划 ', true)
    expect(button('创建项目').disabled).toBe(true)
    await input('采访')
    await click('采访')
    await input('提纲')
    await click('提纲')
    await click('只看已选')
    expect(sheet().textContent).toMatch(/采访.*提纲/)
    edit.mockRejectedValueOnce(new Error('storage'))
    await click('创建项目')
    expect(sheet().querySelector('[role="alert"]')).toBeTruthy()
    expect(sheet().textContent).toContain('已选 2 条')
    await click('创建项目')
    expect(edit).toHaveBeenLastCalledWith({ type: 'create', name: 'B 计划', ids: ['采访', '提纲'] })
    expect(useUiStore.getState().entries.find(e => e.id === '采访')?.projects).toEqual(['Alpha', 'B 计划'])
    expect(host.querySelector('h1')?.textContent).toBe('B 计划')
  })

  it('添加时排除已有成员，可以一次添加九条，所有笔记都入组后给出提示', async () => {
    const ids = Array.from({ length: 9 }, (_, i) => '备忘' + i)
    await mount([member('已有'), ...ids.map(id => note(id))], project)
    await click('添加笔记')
    expect(sheet().textContent).not.toContain('已有')
    for (const id of ids) await click(id)
    await click('添加到项目')
    expect(edit).toHaveBeenCalledExactlyOnceWith({ type: 'add', name: 'Alpha', ids })
    expect(host.textContent).toContain('10 条笔记')
    await click('添加笔记')
    expect(sheet().textContent).toContain('所有可用笔记')
    expect(button('添加到项目').disabled).toBe(true)
  })

  it('复用创建面板时可编辑预填名称和预选成员，忽略缺失、重复或不可见的 ID', async () => {
    const entries = [note('甲'), note('乙'), ...hidden]
    await mount(entries)
    const saved = vi.fn()
    await act(async () => root.render(
      <ProjectSheet panel="create" projects={[]} entries={entries}
        initialName="建议名称" initialIds={['甲', '缺失', '私密', '甲', '已删', '他人']}
        onPanel={vi.fn()} onSaved={saved} />,
    ))
    expect(sheet().querySelector('input')?.value).toBe('建议名称')
    expect(sheet().textContent).not.toMatch(/私密|他人|已删/)
    expect(button('甲').getAttribute('aria-pressed')).toBe('true')
    expect(sheet().textContent).toContain('已选 1 条')
    expect(edit).not.toHaveBeenCalled()
    await input('自定名称', true)
    await click('甲')
    expect(button('创建项目').disabled).toBe(true)
    await click('乙')
    await click('创建项目')
    expect(saved).toHaveBeenCalledExactlyOnceWith({ type: 'create', name: '自定名称', ids: ['乙'] })
  })

  it('重命名保留其他项目，解散只解除成员关系，确认前无写入', async () => {
    await mount([note('公开', { projects: ['Alpha', '其他'] })], project)
    await click('管理项目')
    await click('重命名项目')
    await input('其他', true)
    expect(button('保存').disabled).toBe(true)
    await input('新项目', true)
    await click('保存')
    expect(host.querySelector('h1')?.textContent).toBe('新项目')
    expect(edit).toHaveBeenCalledExactlyOnceWith({ type: 'rename', name: 'Alpha', to: '新项目' })
    await click('管理项目')
    await click('解散项目')
    expect(sheet().textContent).toContain('不会删除任何笔记')
    expect(edit).toHaveBeenCalledTimes(1)
    await click('解散项目')
    expect(router.state.location.search).toBe('')
    expect(useUiStore.getState().entries).toEqual([expect.objectContaining({ id: '公开', projects: ['其他'] })])
  })

  it('移出最后一条时明确说明解散，取消无写入，确认后回到列表', async () => {
    await mount([member('甲'), member('乙')], project)
    await click('将「甲」移出项目')
    expect(sheet().textContent).toContain('不会删除笔记')
    await click('移出项目')
    await click('将「乙」移出项目')
    expect(sheet().textContent).toContain('最后一条笔记')
    await click('取消')
    expect(edit).toHaveBeenCalledTimes(1)
    await click('将「乙」移出项目')
    await click('移出并解散')
    expect(useUiStore.getState().entries).toHaveLength(2)
    expect(host.textContent).toContain('把相关笔记放在一起')
  })

  it('顺序和大小写变化后封面不变，改名后旧链接不展示原项目', async () => {
    await mount([member('原记录')])
    const cover = host.querySelector('li img')?.getAttribute('src')
    await act(async () => useUiStore.setState({ entries: [
      note('新记录', { createdAt: later, projects: ['Beta'] }),
      note('原记录', { projects: ['ＡLPHa'] }),
    ] }))
    expect(host.querySelector('li:last-child img')?.getAttribute('src')).toBe(cover)
    await act(async () => { await router.navigate(project) })
    expect(host.textContent).toContain('原记录')
    await click('将「原记录」移出项目')
    await act(async () => useUiStore.setState({ entries: [note('原记录', { projects: ['Beta'] })] }))
    expect(sheet()).toBeNull()
    expect(host.textContent).not.toContain('原记录')
    expect(host.textContent).toContain('已不在列表中')
    await click('返回项目空间')
    expect(host.textContent).toContain('Beta')
  })

  it('模拟切换用户后关闭创建面板，名称与勾选都不会带到新列表', async () => {
    await mount([note('原记录')])
    await click('新建项目')
    await input('原名称', true)
    await click('原记录')
    await act(async () => {
      setCurrentOwner('fixture')
      useUiStore.setState({ hydrated: true, entries: [note('原记录', { ownerId: 'fixture', title: '新记录' })] })
    })
    expect(sheet()).toBeNull()
    await click('新建项目')
    expect(sheet().querySelector('input')?.value).toBe('')
    expect(button('新记录').getAttribute('aria-pressed')).toBe('false')
    expect(edit).not.toHaveBeenCalled()
  })
})

describe('收藏与指定问答', () => {
  it('收藏和搜索结果按收藏时间排，未收藏或不可见笔记排除，取消失败可重试', async () => {
    await mount([...hidden, note('普通'), note('坏日期', { favoriteAt: 'oops' }),
      note('新笔记', { createdAt: later, favoriteAt: date }), note('旧笔记', { favoriteAt: later })], favorites)
    expect(host.textContent).not.toMatch(/普通|坏日期|私密|他人|已删/)
    expect(host.textContent).toMatch(/旧笔记.*新笔记/)
    await input('现场')
    expect(host.textContent).toMatch(/旧笔记.*新笔记/)
    favorite.mockRejectedValueOnce(new Error('storage'))
    await click('取消收藏「旧笔记」')
    expect(host.textContent).toContain('取消收藏失败')
    await click('取消收藏「旧笔记」')
    expect(favorite).toHaveBeenLastCalledWith('旧笔记', false)
    expect(host.textContent).not.toContain('旧笔记')
    await click('取消收藏「新笔记」')
    expect(host.textContent).toContain('还没有收藏')
  })

  it('项目问答支持跨关键词核对，满 8 条明示，第九条不可选，失败不跳转，成功带新会话 ID', async () => {
    const ids = Array.from({ length: 9 }, (_, i) => '笔记' + i)
    await mount([...ids.map(member), note('组外记录')], project)
    expect(host.textContent).not.toContain('组外记录')
    await click(enter)
    expect(button('一起问 AI').disabled).toBe(true)
    await input('笔记6')
    await click('笔记6')
    await input('')
    for (const id of ids.slice(0, 6)) await click(id)
    await click('笔记7')
    expect(host.textContent).toContain('已选满 8 条')
    expect(button('笔记8').disabled).toBe(true)
    await click('笔记8')
    await click('已选 8/8')
    expect(host.textContent).toMatch(/笔记6.*笔记0/)
    expect(host.textContent).not.toContain('笔记8')
    await click('笔记1')
    await click('已选 7/8')
    await click('笔记8')
    start.mockReturnValueOnce(false)
    await click('一起问 AI')
    expect(start).toHaveBeenCalledExactlyOnceWith(['笔记6', '笔记0', '笔记2', '笔记3', '笔记4', '笔记5', '笔记7', '笔记8'])
    expect(host.querySelector('[role="alert"]')).toBeTruthy()
    expect(router.state.location.pathname).toBe('/library')
    await click('一起问 AI')
    const conversation = useUiStore.getState().conversation!
    expect(conversation.focusEntryIds).toEqual(start.mock.calls[0][0])
    expect(conversation.messages).toHaveLength(0)
    expect(router.state.location).toMatchObject({ pathname: '/chat', state: { projectChatId: conversation.id } })
  })

  it('收藏按转写检索，已选笔记撤回后不再带入问答，普通跳转不传项目状态', async () => {
    const audio = note('音频', {
      favoriteAt: date, parts: [{ type: 'audio', ref: 'file', durationSec: 18, transcript: '会议内容' }],
    })
    const selected = member('其他')
    await mount([audio, selected], favorites)
    await click(enter)
    await click('其他')
    await input('会议')
    expect(host.textContent).not.toContain('其他')
    await click('音频')
    await input('不存在')
    expect(host.textContent).toContain('没有找到匹配的笔记')
    await act(async () => useUiStore.setState({ entries: [audio, { ...selected, privateAt: date }] }))
    await act(async () => useUiStore.setState({ entries: [audio, selected] }))
    await click('一起问 AI')
    expect(start).toHaveBeenCalledExactlyOnceWith(['音频'])
    expect(router.state.location).toMatchObject({ pathname: '/chat', state: null })
  })

  it('详情返回后清掉的搜索条件，不会在问答返回时重新出现', async () => {
    await mount([member('渡口'), member('轮船')], project)
    await input('渡口')
    await click('渡口')
    await act(async () => { await router.navigate(-1) })
    expect(host.querySelector('input')?.value).toBe('渡口')
    await click('清除')
    await click(enter)
    await click('轮船')
    await click('一起问 AI')
    await act(async () => { await router.navigate(-1) })
    expect(host.querySelector('input')?.value).toBe('')
    expect(host.querySelectorAll('[data-note-id]')).toHaveLength(2)
  })

  it('英文空态能切换项目和收藏，只有私密或已删笔记时不允许创建', async () => {
    setCurrentLang('en')
    await mount(hidden)
    expect(host.textContent).toContain('Write a note')
    expect(host.textContent).not.toContain('New project')
    await act(async () => host.querySelector<HTMLAnchorElement>('nav a')!.click())
    expect(host.textContent).toContain('No favorites yet')
  })
})
