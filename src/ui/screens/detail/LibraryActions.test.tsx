import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { useUiStore, type UiState } from '@/app/store'
import { PROJECT_NAME_LIMIT } from '@/domain/library'
import type { Entry } from '@/domain/types'
import Detail from './index'

vi.mock('@/app/store', async () => {
  const { create } = await import('zustand')
  return { useUiStore: create(() => ({ settings: { language: 'zh' } })) }
})
vi.mock('@/app/di', () => ({ di: { storage: { getEntryAi: async () => undefined, getEntry: async () => undefined } } }))
vi.mock('@/app/mediaCache', () => ({
  acquireMediaUrl: async () => ({ url: 'blob:test', release: vi.fn() }),
  invalidateMediaUrl: vi.fn(), useMediaRevision: () => '0',
}))
vi.mock('@/adapters/geocoding', () => ({ enrichLocation: vi.fn() }))
vi.mock('@/adapters/zipExport', () => ({ exportEntryZip: vi.fn(), shareEntry: vi.fn(), canShareEntry: () => false }))
vi.mock('@/adapters/fileShare', () => ({ canShareFiles: () => false }))

const initialLang = getCurrentLang()
const time = '2026-12-12T16:10:00.000Z'
const note: Entry = {
  id: 'n', title: '样片', createdAt: time, updatedAt: time, status: 'ready',
  parts: [{ type: 'text', content: '片头' }],
}
const setFavorite = vi.fn<UiState['setFavorite']>()
const editProject = vi.fn<UiState['editProject']>()
let root: Root
let host: HTMLDivElement

function Location() {
  const { pathname, search } = useLocation()
  return <output>{pathname + search}</output>
}

async function render(entries: Entry[], from = '/', state?: unknown) {
  useUiStore.setState({ entries })
  await act(async () => root.render(
    <MemoryRouter initialEntries={[from, { pathname: '/detail/n', state }]}>
      <Routes>
        <Route path="/detail/:id" element={<Detail />} />
        <Route path="*" element={<Location />} />
      </Routes>
    </MemoryRouter>,
  ))
}

function button(name: string) {
  const el = [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)
  expect(el, name).toBeDefined()
  return el!
}

const click = async (name: string) => act(async () => { button(name).click() })
const typeInput = async (text: string, index = 0) => act(async () => {
  const field = host.querySelectorAll('[role="dialog"] input')[index]
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
  field.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(window.history, 'length', 'get').mockReturnValue(1)
  setCurrentLang('zh')
  setFavorite.mockReset().mockResolvedValue(undefined)
  editProject.mockReset().mockResolvedValue(undefined)
  useUiStore.setState({
    hydrated: true, privateEntries: [], privateUnlocked: false, privateHasPasscode: false,
    categories: [], tags: [], reminders: [], aiByEntry: {}, setFavorite, editProject,
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  setCurrentLang(initialLang)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('详情页收藏与项目', () => {
  it('跟随已保存的星标状态，不替换标题或录音播放器', async () => {
    const recording: Entry = { ...note, parts: [{ type: 'audio', ref: 'clip', durationSec: 120 }] }
    await render([recording])
    const player = host.querySelector('audio')
    expect(player).not.toBeNull()
    expect(button('收藏').getAttribute('aria-pressed')).toBe('false')
    await click('收藏')
    expect(setFavorite).toHaveBeenCalledExactlyOnceWith('n', true)
    await act(async () => useUiStore.setState({ entries: [{ ...recording, favoriteAt: time }] }))
    const star = button('取消收藏')
    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(star.querySelector('svg.text-pri.fill-current')).not.toBeNull()
    await click('取消收藏')
    expect(setFavorite).toHaveBeenLastCalledWith('n', false)
    expect(host.querySelector('h1')?.textContent).toBe(note.title)
    expect(host.querySelector('audio')).toBe(player)
    expect(button('问这条')).toBeDefined()
  })

  it('收藏失败后允许重试，不把底层错误展示给用户', async () => {
    setCurrentLang('en')
    setFavorite.mockRejectedValueOnce(new Error('storage error'))
    await render([note])
    await click('Add to favorites')
    expect(host.textContent).toContain('Couldn’t update favorites')
    expect(host.textContent).not.toContain('storage error')
    expect(button('Add to favorites').disabled).toBe(false)
  })

  it('快速连点只发一次收藏请求', async () => {
    let finish!: () => void
    setFavorite.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    await render([note])
    const star = button('收藏')
    await act(async () => { star.click(); star.click() })
    expect(setFavorite).toHaveBeenCalledTimes(1)
    expect(star.disabled).toBe(true)
    await act(async () => finish())
    expect(star.disabled).toBe(false)
  })

  it('连续加入和移出不同项目，过滤私密、已删除和其他归属的笔记', async () => {
    const second = { ...note, id: 'other', projects: ['排版'] }
    await render([
      { ...note, projects: ['分镜'] }, second,
      { ...note, id: 'p', privateAt: time, projects: ['保密'] },
      { ...note, id: 'd', deletedAt: time, projects: ['废稿'] },
      { ...note, id: 'x', ownerId: 'other', projects: ['其他账户'] },
    ])
    await click('项目 · 1')
    expect(host.querySelectorAll('[role="dialog"] li')).toHaveLength(2)
    expect(host.textContent).not.toMatch(/保密|废稿|其他账户/)
    expect(button('从项目「分镜」移出').getAttribute('aria-describedby')).toBeTruthy()
    await click('加入项目「排版」')
    expect(editProject).toHaveBeenCalledExactlyOnceWith({ type: 'add', name: '排版', ids: ['n'] })
    await act(async () => useUiStore.setState({ entries: [{ ...note, projects: ['分镜', '排版'] }, second] }))
    expect(button('从项目「排版」移出').hasAttribute('aria-describedby')).toBe(false)
    await click('从项目「分镜」移出')
    expect(editProject).toHaveBeenLastCalledWith({ type: 'remove', name: '分镜', ids: ['n'] })
    await act(async () => useUiStore.setState({ entries: [{ ...note, projects: ['排版'] }, second] }))
    expect(host.querySelector('[role="dialog"]')?.textContent).not.toContain('分镜')
    await click('完成')
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(button('项目 · 1').getAttribute('aria-expanded')).toBe('false')
  })

  it('校验规范化名称、重名和长度，只用当前笔记创建，失败保留输入', async () => {
    editProject.mockRejectedValueOnce(new Error('write failed'))
    await render([note, { ...note, id: 'other', projects: ['Plan A'] }])
    await click('加入项目')
    await typeInput('   ')
    expect(button('新建项目').disabled).toBe(true)
    await typeInput('  ＰＬＡＮ　a ')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('同名')
    await typeInput('片'.repeat(PROJECT_NAME_LIMIT + 1))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(String(PROJECT_NAME_LIMIT))
    expect(button('新建项目').disabled).toBe(true)
    expect(editProject).not.toHaveBeenCalled()
    const draft = '  Ａ   组　剪辑 '
    await typeInput(draft)
    await click('新建项目')
    expect(editProject).toHaveBeenCalledExactlyOnceWith({ type: 'create', name: 'A 组 剪辑', ids: ['n'] })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('重试')
    expect(host.querySelector('input')?.value).toBe(draft)
    await click('新建项目')
    expect(host.querySelector('input')?.value).toBe('')
    expect(editProject).toHaveBeenCalledTimes(2)
  })

  it('点击项目名称保留空格和 URL 特殊字符，不修改归属', async () => {
    const name = '短片 + #1/2 & 50%'
    await render([{ ...note, projects: [name] }])
    await click('项目 · 1')
    await click('打开项目「' + name + '」')
    expect(host.querySelector('output')?.textContent).toBe('/library?' + new URLSearchParams({ project: name }))
    expect(editProject).not.toHaveBeenCalled()
  })

  it('保存时防止重复加入和提前关闭，完成后 Escape 返回入口焦点', async () => {
    let finish!: () => void
    editProject.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    await render([note, { ...note, id: 'other', projects: ['排版'] }])
    const opener = button('加入项目')
    opener.focus()
    await click('加入项目')
    const join = button('加入项目「排版」')
    await act(async () => { join.click(); join.click() })
    expect(editProject).toHaveBeenCalledTimes(1)
    const escape = async () => act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await escape()
    expect(button('完成').disabled).toBe(true)
    await act(async () => finish())
    await escape()
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('打开项目面板后笔记转私密，立即收起并移除操作入口', async () => {
    await render([note, { ...note, id: 'other', projects: ['排版'] }])
    await click('加入项目')
    await act(async () => useUiStore.setState({
      entries: [], privateEntries: [{ ...note, privateAt: time }], privateUnlocked: true,
    }))
    expect(host.querySelector('h1')?.textContent).toBe(note.title)
    expect(host.querySelector('.detail-library, [role="dialog"]')).toBeNull()
    expect(editProject).not.toHaveBeenCalled()
  })

  it('已解锁的私密笔记也隐藏收藏、项目和项目名，保留私密返回路径', async () => {
    useUiStore.setState({ privateUnlocked: true, privateEntries: [{ ...note, privateAt: time, favoriteAt: time, projects: ['保密'] }] })
    await render([])
    expect(host.querySelector('h1')?.textContent).toBe(note.title)
    expect(host.querySelector('.detail-library')).toBeNull()
    expect(host.textContent).not.toContain('保密')
    await click('返回')
    expect(host.querySelector('output')?.textContent).toBe('/private')
  })

  it.each(['/library?tab=favorites', '/library?project=Test', '/review'])('从 %s 进入时按来源返回', async from => {
    await render([note], from, { fromLibrary: true })
    await click('返回')
    expect(host.querySelector('output')?.textContent).toBe(from)
  })

  it('笔记消失后仍返回来源页', async () => {
    await render([], '/review', { fromLibrary: true })
    await click('返回')
    expect(host.querySelector('output')?.textContent).toBe('/review')
  })

  it('非布尔标记仍遵循普通详情的直达回退逻辑', async () => {
    await render([note], '/review', { fromLibrary: 'true' })
    await click('返回')
    expect(host.querySelector('output')?.textContent).toBe('/')
  })
})

describe('移出普通笔记后的去向', () => {
  const trashEntry = vi.fn<UiState['trashEntry']>()
  const moveToPrivate = vi.fn<UiState['moveToPrivate']>()
  const setupPrivatePasscode = vi.fn<UiState['setupPrivatePasscode']>()

  beforeEach(() => {
    trashEntry.mockReset().mockImplementation(async () => { useUiStore.setState({ entries: [] }) })
    setupPrivatePasscode.mockReset().mockImplementation(async () => {
      useUiStore.setState({ privateHasPasscode: true, privateUnlocked: true })
    })
    moveToPrivate.mockReset().mockImplementation(async () => {
      const privateEntries = useUiStore.getState().privateUnlocked ? [{ ...note, privateAt: time }] : []
      useUiStore.setState({ entries: [], privateEntries })
      return true
    })
    useUiStore.setState({ trashEntry, moveToPrivate, setupPrivatePasscode })
  })

  async function remove(action: 'trash' | 'move' | 'setup') {
    await click('更多')
    if (action === 'trash') {
      await click('删除')
      await click('移到回收站')
      return
    }
    await click('移入私密空间')
    if (action === 'setup') {
      await typeInput('demo', 0)
      await typeInput('demo', 1)
      await click('移入私密空间')
    }
  }

  it.each([
    ['trash', '/library?tab=favorites', true, '/library?tab=favorites'],
    ['move', '/library?project=Plan+A', true, '/library?project=Plan+A'],
    ['setup', '/review', true, '/review'],
    ['trash', '/search', false, '/'],
    ['move', '/search', false, '/'],
    ['setup', '/search', false, '/private'],
  ] as const)('%s 从 %s 打开后返回正确页面', async (action, from, fromLibrary, expected) => {
    useUiStore.setState({ privateHasPasscode: action === 'move' })
    await render([note], from, { fromLibrary })
    await remove(action)
    expect(action === 'trash' ? trashEntry : moveToPrivate).toHaveBeenCalledExactlyOnceWith('n')
    expect(setupPrivatePasscode).toHaveBeenCalledTimes(action === 'setup' ? 1 : 0)
    expect(host.querySelector('output')?.textContent).toBe(expected)
  })

  it.each(['trash', 'move', 'setup'] as const)('%s 失败时留在当前详情', async action => {
    useUiStore.setState({ privateHasPasscode: action === 'move' })
    trashEntry.mockRejectedValueOnce(new Error('write failed'))
    moveToPrivate.mockResolvedValueOnce(false)
    await render([note], '/review', { fromLibrary: true })
    await remove(action)
    expect(host.querySelector('h1')?.textContent).toBe(note.title)
    expect(host.querySelector('output')).toBeNull()
    expect(host.textContent).toContain('重试')
  })

  it('首次设置失败时不移动，重试成功后才回到原项目', async () => {
    setupPrivatePasscode.mockRejectedValueOnce(new Error('setup failed'))
    await render([note], '/library?project=Test', { fromLibrary: true })
    await remove('setup')
    expect(moveToPrivate).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('未能设置')
    await click('移入私密空间')
    expect(moveToPrivate).toHaveBeenCalledExactlyOnceWith('n')
    expect(host.querySelector('output')?.textContent).toBe('/library?project=Test')
  })

  it('等待设密时离开详情，旧请求完成后不再移动笔记', async () => {
    let finish!: () => void
    setupPrivatePasscode.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    await render([note], '/review', { fromLibrary: true })
    await remove('setup')
    expect(button('保存中…').disabled).toBe(true)
    await act(async () => root.render(null))
    await act(async () => finish())
    expect(moveToPrivate).not.toHaveBeenCalled()
  })
})
