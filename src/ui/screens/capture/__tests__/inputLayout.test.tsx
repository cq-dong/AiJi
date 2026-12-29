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
    expect(findButton('相机')).toBeTruthy()
    expect(container.querySelector('main')?.classList.contains('min-h-0')).toBe(true)

    const textarea = container.querySelector('textarea')!
    await act(async () => { textarea.focus() })
    expect(findButton('相机')).toBeNull()
    expect(findButton('语音')?.classList.contains('capture-tool--voice-mini')).toBe(true)
    expect(findButton('存草稿')).toBeTruthy()

    await act(async () => {
      textarea.blur()
      await new Promise((resolve) => window.setTimeout(resolve, 100))
    })
    expect(findButton('语音')?.classList.contains('capture-tool--voice-primary')).toBe(true)
    expect(findButton('相机')).toBeTruthy()
  })
})
