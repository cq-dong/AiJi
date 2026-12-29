import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import type { Conversation } from '@/domain/types'

// m10/m12（2026-09-28 流式验收）UI 行为回归：
// - m10：流式增量滚动「贴底才跟」——用户上翻阅读历史时不被拽回底部。
// - 旧消息可能存有 reasoning。生成中和完成后都只展示可核对的检索信息。

// 走真实外壳和 store，隔离模型与存储。
vi.mock('@/app/di', () => ({
  di: {
    llm: {},
    storage: { saveEntry: vi.fn().mockResolvedValue(undefined) },
  },
}))

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

import { useUiStore } from '@/app/store'
import { di } from '@/app/di'
import { setCurrentLang } from '@/app/currentLang'
import Chat from '@/ui/screens/chat'

function conversationWithStreaming(): Conversation {
  return {
    id: 'c1',
    messages: [
      { id: 'u1', role: 'user', content: '问', createdAt: '2026-09-28T00:00:00.000Z' },
      {
        id: 'a1',
        role: 'assistant',
        content: '正在',
        createdAt: '2026-09-28T00:00:01.000Z',
        streaming: true,
        trace: { recalled: [{ id: 'note-private-id', label: '一条记录' }], reasoning: '思考中-逐步推理' },
      },
    ],
    updatedAt: '2026-09-28T00:00:01.000Z',
  }
}

describe('chat 屏流式 UI 行为', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    setCurrentLang('zh') // 文案断言钉死中文（jsdom navigator.language 默认 en-US）
    useUiStore.setState({
      online: true,
      conversation: conversationWithStreaming(),
      chatList: [],
      chatLoading: 'answer',
      entries: [],
      aiByEntry: {},
      memories: [],
      chatVoice: { recording: false, interim: '', finalized: '', micDenied: false },
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Chat />
        </MemoryRouter>,
      )
    })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  function scrollEl(): HTMLDivElement {
    const el = container.querySelector<HTMLDivElement>('.overflow-y-auto')
    expect(el).toBeTruthy()
    return el!
  }

  it('m10: 流式增量滚动——贴底才跟，用户上翻不拽回', async () => {
    const el = scrollEl()
    // jsdom 无布局：手填滚动度量（viewport 400 / 内容 1000）
    Object.defineProperty(el, 'scrollHeight', { value: 1000, configurable: true })
    Object.defineProperty(el, 'clientHeight', { value: 400, configurable: true })

    // 用户贴底（1000-600-400=0 < 阈值）→ 流式增量跟到底
    el.scrollTop = 600
    await act(async () => {
      el.dispatchEvent(new Event('scroll'))
    })
    await act(async () => {
      useUiStore.getState().updateChatMessage('a1', { content: '正在输出更多内容' })
    })
    expect(el.scrollTop).toBe(1000)

    // 用户上翻（1000-100-400=500 远离底部）→ 流式增量不拽回
    el.scrollTop = 100
    await act(async () => {
      el.dispatchEvent(new Event('scroll'))
    })
    await act(async () => {
      useUiStore.getState().updateChatMessage('a1', { content: '正在输出更多更多更多内容' })
    })
    expect(el.scrollTop).toBe(100)

    // 用户滚回底部 → 恢复跟随
    el.scrollTop = 580
    await act(async () => {
      el.dispatchEvent(new Event('scroll'))
    })
    await act(async () => {
      useUiStore.getState().updateChatMessage('a1', { content: 'x' })
    })
    expect(el.scrollTop).toBe(1000)
  })

  it('流式和完成后均隐藏旧推理，手动展开只显示回答依据', async () => {
    const toggle = () => container.querySelector<HTMLButtonElement>('article button[aria-expanded]')
    expect(container.textContent).toContain('正在')
    expect(container.textContent).not.toContain('思考中-逐步推理')
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { toggle()!.click() })
    expect(toggle()?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('检索到 1 条相关记录')
    expect(container.textContent).not.toContain('思考中-逐步推理')
    await act(async () => { toggle()!.click() })
    await act(async () => {
      useUiStore.getState().updateChatMessage('a1', { content: '回答完成', streaming: false })
      useUiStore.setState({ chatLoading: 'idle' })
    })
    expect(container.textContent).toContain('回答完成')
    expect(toggle()?.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('思考中-逐步推理')
    await act(async () => { toggle()!.click() })
    expect(container.textContent).toContain('检索到 1 条相关记录')
    expect(container.textContent).not.toContain('note-private-id')
    expect(container.textContent).not.toContain('思考中-逐步推理')
  })

  it('完成后点追问填入并聚焦输入框，离线也能把回答正文存为记录', async () => {
    const question = '要提前多久出发？'
    await act(async () => {
      useUiStore.getState().updateChatMessage('a1', {
        streaming: false, content: '去**北门**取票（见 note-private-id）。', followUps: [question],
      })
      useUiStore.setState({ chatLoading: 'idle', online: false })
    })
    const click = async (label: string) => {
      const button = Array.from(container.querySelectorAll('button')).find(b => b.textContent === label)
      expect(button, label).toBeDefined()
      await act(async () => { button!.click() })
    }
    await click(question)
    const input = container.querySelector('textarea')
    expect(input?.value).toBe(question)
    expect(document.activeElement).toBe(input)
    expect(useUiStore.getState().conversation?.messages).toHaveLength(2)
    await click('存为记录')
    expect(di.storage.saveEntry).toHaveBeenCalledWith(expect.objectContaining({
      status: 'offline-pending', parts: [{ type: 'text', content: '去北门取票。' }],
    }))
    expect(useUiStore.getState().entries).toHaveLength(1)
    expect(input?.value).toBe(question)
  })
})
