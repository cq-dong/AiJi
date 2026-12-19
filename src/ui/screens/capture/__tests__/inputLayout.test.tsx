import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'

vi.mock('@/app/di', () => ({
  di: {
    capture: {
      pickMedia: vi.fn(async () => null),
      stopCamera: vi.fn(async () => undefined),
      requestMicPermission: vi.fn(async () => false),
    },
    storage: { saveMedia: vi.fn(async () => undefined) },
    secrets: { get: vi.fn(async () => null) },
  },
}))
vi.mock('@/adapters/webCapture', () => ({ getMicAnalyser: vi.fn(() => null) }))
vi.mock('@/app/syncEngine', () => ({ maybeStartSync: vi.fn(), stopSync: vi.fn(), syncNow: vi.fn() }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

import { AutoGrowTextarea } from '@/ui/screens/capture/widgets'
import Capture from '@/ui/screens/capture'
import { useUiStore } from '@/app/store'
import { setCurrentLang } from '@/app/currentLang'

beforeEach(() => {
  setCurrentLang('zh')
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
})

function dispatchInput(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('AutoGrowTextarea IME safety', () => {
  it('keeps composition text in DOM order across parent rerenders and commits once', async () => {
    const received: string[] = []

    function Harness() {
      const [forcedRender, setForcedRender] = useState(0)
      return (
        <>
          <AutoGrowTextarea
            value="起点"
            onChange={(next) => received.push(next)}
            ariaLabel="测试输入"
          />
          <button type="button" onClick={() => setForcedRender((n) => n + 1)}>
            重渲染 {forcedRender}
          </button>
        </>
      )
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => { root.render(<Harness />) })

    const textarea = container.querySelector('textarea')!
    const rerender = container.querySelector('button')!

    await act(async () => {
      textarea.focus()
      textarea.dispatchEvent(new Event('compositionstart', { bubbles: true }))
      dispatchInput(textarea, '起点ni')
    })

    // composition 尚未结束时，即使父组件因无关状态重渲染，也不能回写 stale value
    await act(async () => { rerender.click() })
    expect(textarea.value).toBe('起点ni')
    expect(received).toEqual(['起点ni'])

    await act(async () => {
      dispatchInput(textarea, '起点你好')
      textarea.dispatchEvent(new Event('compositionend', { bubbles: true }))
    })

    expect(textarea.value).toBe('起点你好')
    expect(received).toEqual(['起点ni', '起点你好'])
    await act(async () => { root.unmount() })
  })

  it('still applies an external reset such as clear or draft commit', async () => {
    function Harness() {
      const [value, setValue] = useState('abc')
      return (
        <>
          <AutoGrowTextarea value={value} onChange={setValue} ariaLabel="测试输入" />
          <button type="button" onClick={() => setValue('')}>外部清空</button>
        </>
      )
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => { root.render(<Harness />) })

    const textarea = container.querySelector('textarea')!
    const clear = container.querySelector('button')!
    await act(async () => { dispatchInput(textarea, 'abc继续写') })
    expect(textarea.value).toBe('abc继续写')

    await act(async () => { clear.click() })
    expect(textarea.value).toBe('')
    await act(async () => { root.unmount() })
  })
})

describe('Capture keyboard layout', () => {
  let root: Root | null = null
  let container: HTMLDivElement | null = null

  beforeEach(() => {
    const initial = useUiStore.getInitialState()
    useUiStore.setState({
      ...initial,
      capture: {
        ...initial.capture,
        parts: [],
        recording: false,
        saving: false,
        micDenied: false,
        finalized: '',
        interim: '',
      },
    })
  })

  afterEach(async () => {
    if (root) await act(async () => { root!.unmount() })
    root = null
    container?.remove()
    container = null
  })

  it('collapses the four-tool row while writing and restores it after blur', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(
        <MemoryRouter initialEntries={['/capture']}>
          <Capture />
        </MemoryRouter>,
      )
    })

    const findButton = (label: string) =>
      Array.from(container!.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === label) ?? null

    expect(findButton('语音')).toBeTruthy()
    expect(container.querySelector('main')?.classList.contains('min-h-0')).toBe(true)

    const textarea = container.querySelector('textarea')!
    await act(async () => { textarea.focus() })
    expect(findButton('语音')).toBeNull()
    expect(findButton('存草稿')).toBeTruthy()

    await act(async () => {
      textarea.blur()
      await new Promise((resolve) => window.setTimeout(resolve, 100))
    })
    expect(findButton('语音')).toBeTruthy()
  })

  it('scrolls the focused textarea into view when the keyboard shrinks the scroller', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(performance.now())
      return 1
    })
    const originalResizeObserver = (globalThis as Record<string, unknown>).ResizeObserver
    let observerCallback: ResizeObserverCallback | null = null
    const observed: Element[] = []
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb
      }
      observe(el: Element) {
        observed.push(el)
      }
      unobserve() {}
      disconnect() {}
    }
    ;(globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver

    try {
      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)
      await act(async () => {
        root!.render(
          <MemoryRouter initialEntries={['/capture']}>
            <Capture />
          </MemoryRouter>,
        )
      })

      const main = container.querySelector('main')!
      const textarea = container.querySelector('textarea')!
      const scrollBy = vi.fn()
      Object.defineProperty(main, 'scrollBy', { value: scrollBy, configurable: true })

      // 模拟安卓 WebView 在键盘展开前的可视区与输入框位置。
      let mainBottom = 700
      const textareaRect = () => ({
        top: 554,
        bottom: 650,
        left: 0,
        right: 360,
        width: 360,
        height: 96,
        x: 0,
        y: 554,
        toJSON: () => ({}),
      }) as DOMRect
      main.getBoundingClientRect = () => ({
        top: 80,
        bottom: mainBottom,
        left: 0,
        right: 360,
        width: 360,
        height: mainBottom - 80,
        x: 0,
        y: 80,
        toJSON: () => ({}),
      }) as DOMRect
      textarea.getBoundingClientRect = textareaRect

      await act(async () => { textarea.focus() })
      expect(observerCallback, '写字时应开始观察滚动容器尺寸').toBeTruthy()
      expect(observed).toContain(main)
      scrollBy.mockClear()

      // 键盘弹起后 WebView 被原生缩到键盘上方：滚动容器底部从 700 降到 380，
      // 输入框此时完全落到可视区下方。
      mainBottom = 380
      await act(async () => {
        observerCallback!([] as unknown as ResizeObserverEntry[], null as unknown as ResizeObserver)
      })
      expect(scrollBy).toHaveBeenCalled()
      expect(scrollBy.mock.calls.at(-1)?.[0]).toMatchObject({ top: 290, behavior: 'auto' })
    } finally {
      ;(globalThis as Record<string, unknown>).ResizeObserver = originalResizeObserver
      rafSpy.mockRestore()
    }
  })
})
