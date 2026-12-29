// P-C（2026-10-03 spec §4 UI）AI 记忆 sheet 归档组：
// 已归档折叠组置底 / 默认折叠 / 归档条目不显启停开关 / 恢复回调。
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Memory, Settings } from '@/domain/types'

vi.mock('@/app/di', () => ({
  di: {
    llm: {},
    storage: {},
  },
}))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

import { useUiStore } from '@/app/store'
import { setCurrentLang } from '@/app/currentLang'
import { MemorySheet } from '@/ui/screens/settings/MemorySheet'

type UiStatePatch = Parameters<typeof useUiStore.setState>[0]

function mkMemory(id: string, content: string, over: Partial<Memory> = {}): Memory {
  return {
    id,
    content,
    enabled: true,
    createdAt: '2026-10-01T08:00:00.000Z',
    updatedAt: '2026-10-01T08:00:00.000Z',
    ...over,
  }
}

describe('MemorySheet', () => {
  let container: HTMLDivElement
  let root: Root
  let restoreMemoryMock: ReturnType<typeof vi.fn>
  let toggleMemoryMock: ReturnType<typeof vi.fn>

  const ACTIVE = mkMemory('a1', '喜欢美式咖啡')
  const ARCHIVED = mkMemory('r1', '正在准备 7 月考试', { archivedAt: '2026-10-01T00:00:00.000Z' })

  function render(memories: Memory[]) {
    restoreMemoryMock = vi.fn().mockResolvedValue(undefined)
    toggleMemoryMock = vi.fn().mockResolvedValue(undefined)
    useUiStore.setState({
      memories,
      settings: { autoMemory: true } as unknown as Settings,
      restoreMemory: restoreMemoryMock,
      toggleMemory: toggleMemoryMock,
      deleteMemory: vi.fn().mockResolvedValue(undefined),
      saveMemory: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn(),
    } as unknown as UiStatePatch)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  }

  async function mount() {
    await act(async () => {
      root.render(<MemorySheet onClose={() => {}} />)
    })
  }

  async function click(el: Element) {
    await act(async () => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
  }

  async function editDraft(value: string) {
    const field = container.querySelector('textarea')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    return field
  }

  beforeEach(() => {
    setCurrentLang('zh')
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  it('空态、输入框与添加操作可访问，选词的 Enter 不会提前保存', async () => {
    render([])
    await mount()
    const dialog = container.querySelector('[role="dialog"][aria-modal="true"]')!
    expect(dialog.textContent).toContain('还没有记忆')
    const add = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === '记一条')!
    expect(add.disabled).toBe(true)
    const field = await editDraft('  自己做饭\n少放糖  ')
    expect(field.getAttribute('aria-label')).toBe('记一条')
    expect(add.disabled).toBe(false)
    const { saveMemory } = useUiStore.getState()
    for (const init of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }]) {
      await act(async () => {
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...init }))
      })
    }
    expect(saveMemory).not.toHaveBeenCalled()
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(saveMemory).toHaveBeenCalledExactlyOnceWith('自己做饭\n少放糖')
    expect(field.value).toBe('')
  })

  it('添加失败时保留草稿，可再次点击添加', async () => {
    render([])
    await mount()
    const { saveMemory } = useUiStore.getState()
    vi.mocked(saveMemory).mockRejectedValueOnce(new Error('test failure'))
    const field = await editDraft('保留这条')
    const add = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '记一条')!
    await click(add)
    expect(container.querySelector('[role="alert"]')).toBeTruthy()
    expect(field.value).toBe('保留这条')
    await click(add)
    expect(saveMemory).toHaveBeenCalledTimes(2)
    expect(field.value).toBe('')
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('保存期间不会重复提交，完成后恢复输入', async () => {
    render([])
    await mount()
    const { saveMemory } = useUiStore.getState()
    let finish!: () => void
    vi.mocked(saveMemory).mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    const field = await editDraft('待添加')
    const add = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '记一条')!
    await click(add)
    expect(field.readOnly).toBe(true)
    expect(add.disabled).toBe(true)
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      finish()
    })
    expect(saveMemory).toHaveBeenCalledOnce()
    expect(field.readOnly).toBe(false)
    expect(field.value).toBe('')
  })

  it('自动记忆缺省开启，已停用的长记忆仍可单独切换和删除', async () => {
    const content = 'a'.repeat(480) + '\n保留换行'
    render([mkMemory('m', content, { enabled: false })])
    useUiStore.setState({ settings: { ...useUiStore.getState().settings, autoMemory: undefined } })
    await mount()
    const [auto, item] = container.querySelectorAll('[role="switch"]')
    expect(auto.getAttribute('aria-label')).toBe('聊天时自动记住')
    expect(auto.getAttribute('aria-checked')).toBe('true')
    expect(item.getAttribute('aria-label')).toBe(content)
    expect(item.getAttribute('aria-checked')).toBe('false')
    expect(container.textContent).toContain(content)
    await click(auto)
    await click(item)
    await click(container.querySelector('button[aria-label="删除"]')!)
    expect(useUiStore.getState().setSettings).toHaveBeenCalledWith({ autoMemory: false })
    expect(toggleMemoryMock).toHaveBeenCalledWith('m')
    expect(useUiStore.getState().deleteMemory).toHaveBeenCalledWith('m')
  })

  it('归档组折叠头置底且默认折叠：归档内容不可见，活跃记忆正常渲染带开关', async () => {
    render([ACTIVE, ARCHIVED])
    await mount()
    expect(container.textContent).toContain('喜欢美式咖啡')
    expect(container.textContent).toContain('已归档（1）')
    expect(container.textContent).not.toContain('正在准备 7 月考试')
    // switch = 自动记忆总开关 1 + 活跃行启停 1；归档行折叠中不渲染
    expect(container.querySelectorAll('[role="switch"]')).toHaveLength(2)
  })

  it('展开归档组：归档条目可见，无启停开关，有「恢复」按钮', async () => {
    render([ACTIVE, ARCHIVED])
    await mount()
    const header = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('已归档'),
    )!
    expect(header.getAttribute('aria-expanded')).toBe('false')
    await click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('正在准备 7 月考试')
    // 展开后 switch 数不变（归档行无启停开关）
    expect(container.querySelectorAll('[role="switch"]')).toHaveLength(2)
    const restoreBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === '恢复',
    )
    expect(restoreBtn).toBeTruthy()
  })

  it('点「恢复」回调 restoreMemory(id)', async () => {
    render([ACTIVE, ARCHIVED])
    await mount()
    const header = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('已归档'),
    )!
    await click(header)
    const restoreBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === '恢复',
    )!
    await click(restoreBtn)
    expect(restoreMemoryMock).toHaveBeenCalledWith('r1')
  })

  it('显示记忆来源和保存日期', async () => {
    const onOpenConversation = vi.fn()
    render([mkMemory('s1', '喜欢美式咖啡', {
      sourceConversationId: 'c1',
      sourceConversationTitle: '饮食偏好',
      sourceMessageId: 'm1',
    })])
    await act(async () => root.render(<MemorySheet onClose={() => {}} onOpenConversation={onOpenConversation} />))
    expect(container.textContent).toContain('查看来源：饮食偏好')
    expect(container.textContent).toContain('记于')
    await click(Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('查看来源'))!)
    expect(onOpenConversation).toHaveBeenCalledWith('c1')
  })

  it('无归档记忆时不渲染归档组', async () => {
    render([ACTIVE])
    await mount()
    expect(container.textContent).not.toContain('已归档')
  })
})
