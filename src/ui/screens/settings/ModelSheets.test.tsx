import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentLang } from '@/app/currentLang'
import { di } from '@/app/di'
import { useUiStore } from '@/app/store'
import type { Settings } from '@/domain/types'
import { ByokSheet, GeocodingSheet, SttSheet } from './ModelSheets'

const back = vi.hoisted(() => new Set<() => void>())
vi.mock('@/app/backButton', () => ({
  pushBackHandler(handler: () => void) {
    back.add(handler)
    return () => { back.delete(handler) }
  },
}))
vi.mock('@/app/di', () => ({
  di: {
    llm: { ping: vi.fn() },
    storage: { saveSettings: vi.fn().mockResolvedValue(undefined) },
    secrets: { set: vi.fn().mockResolvedValue(undefined), delete: vi.fn().mockResolvedValue(undefined) },
  },
}))
vi.mock('@/adapters/builtinDefaults', () => ({
  BUILTIN_VLM_URL: 'https://vision.example.test/v1',
  BUILTIN_VLM_MODEL: '',
  BUILTIN_STT_URL_STREAM: '',
  BUILTIN_STT_URL_WHISPER: '',
  BUILTIN_STT_MODEL_STREAM: '',
  BUILTIN_STT_MODEL_WHISPER: '',
}))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
const onClose = vi.fn()
const ping = vi.mocked(di.llm.ping)
const settings = () => useUiStore.getState().settings
const keyField = () => host.querySelector<HTMLInputElement>('input[type=password]')!
const urlField = () => host.querySelector<HTMLInputElement>('input[inputmode=url]')!

beforeEach(() => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  expect(back.size).toBe(0)
})

async function mount(Component: typeof ByokSheet, patch: Partial<Settings> = {}) {
  const language = patch.language ?? 'zh'
  setCurrentLang(language)
  useUiStore.setState({ settings: { ...useUiStore.getInitialState().settings, ...patch, language } })
  await act(async () => root.render(<Component onClose={onClose} />))
}

async function click(label: string) {
  const button = [...host.querySelectorAll('button')].find((item) => item.textContent === label)
  expect(button, label).toBeDefined()
  await act(async () => button!.click())
}

async function edit(field: HTMLInputElement | HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!
  await act(async () => {
    setter.call(field, value)
    field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

describe('模型与地点配置', () => {
  it.each([ByokSheet, SttSheet, GeocodingSheet])('%s 仅由 Sheet 接管一次返回，关闭不写入', async (Component) => {
    await mount(Component)
    expect(host.querySelector('[role=dialog][aria-modal=true]')).toBeTruthy()
    expect(keyField().labels?.length).toBe(1)
    expect(back.size).toBe(1)
    await act(async () => back.forEach((dismiss) => dismiss()))
    expect(onClose).toHaveBeenCalledOnce()
    expect(di.storage.saveSettings).not.toHaveBeenCalled()
  })

  it('文本模型保留预设、自定义草稿和原始路径，测试未保存值', async () => {
    await mount(ByokSheet, { llmModel: 'custom-a' })
    const select = host.querySelector('select')!
    expect([...select.options].map((item) => item.text)).toEqual([
      'DeepSeek V4.1 Flash', 'qwen3.5-flash', 'qwen-vl-max', 'gpt-4o', 'claude-sonnet-5', 'qwen-plus', 'gemini-2-flash', '自定义…',
    ])
    const custom = () => host.querySelector<HTMLInputElement>('input[aria-label="模型名"]')
    expect(custom()?.value).toBe('custom-a')
    const customOption = select.value
    await edit(custom()!, ' custom-b ')
    await edit(select, 'gpt-4o')
    expect(custom()).toBeNull()
    await edit(select, customOption)
    expect(custom()?.value).toBe(' custom-b ')
    const url = 'https://example.test/' + 'long/'.repeat(80) + 'v1/'
    await edit(urlField(), ' ' + url + ' ')
    await edit(keyField(), ' sample ')
    ping.mockResolvedValueOnce({ ok: true, latencyMs: 42 })
    await click('测试连通')
    expect(ping).toHaveBeenCalledWith({ url, model: 'custom-b', key: 'sample' })
    expect(host.textContent).toContain('42ms')
    expect(di.storage.saveSettings).not.toHaveBeenCalled()
    await click('保存')
    expect(settings()).toMatchObject({ llmUrl: url, llmModel: 'custom-b' })
    expect(di.secrets.set).toHaveBeenCalledWith('llm:key', 'sample')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('合并图文模型后忽略历史视觉设置，区分模型、路径两种 404，保留原始错误', async () => {
    await mount(ByokSheet, { llmUrl: 'https://api.deepseek.com/v1', llmModel: 'deepseek-v4-flash', apiKeyRef: 'llm:key', vlmKeyRef: 'vlm:key', vlmModel: 'old-vision' })
    expect(host.querySelector('select')!.value).toBe('deepseek-flash')
    expect(host.querySelector('[role=alert]')).toBeNull()
    ping.mockResolvedValueOnce({ ok: false, status: 404, cause: 'model', error: 'bad-model' })
    await click('测试连通')
    expect(ping).toHaveBeenCalledWith({
      url: 'https://api.deepseek.com/v1', model: 'deepseek-flash', key: '',
    })
    expect(host.textContent).toContain('模型不存在')
    expect(host.textContent).toContain('bad-model')
    await edit(host.querySelector('select')!, 'qwen-vl-max')
    expect(host.textContent).not.toContain('bad-model')
    ping.mockResolvedValueOnce({ ok: false, status: 404, cause: 'route', error: 'bad-route' })
    await click('测试连通')
    expect(host.textContent).toContain('路径不存在')
    expect(di.secrets.delete).not.toHaveBeenCalled()
    await click('保存')
    expect(settings().llmModel).toBe('qwen-vl-max')
    expect(settings().vlmModel).toBe('old-vision')
    expect(settings().apiKeyRef).toBe('llm:key')
    expect(di.secrets.delete).not.toHaveBeenCalled()
  })

  it('更换服务无需读取旧密钥，明确勾选后才删除', async () => {
    await mount(ByokSheet, { llmUrl: 'https://api.deepseek.com/v1', apiKeyRef: 'llm:key' })
    await edit(urlField(), 'https://example.org/v1')
    await click('测试连通')
    expect(ping).not.toHaveBeenCalled()
    await click('保存')
    expect(di.secrets.delete).not.toHaveBeenCalled()
    await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    expect(host.querySelector('[role=alert]')?.textContent).toContain('清除')
    await click('保存')
    expect(di.secrets.delete).toHaveBeenCalledExactlyOnceWith('llm:key')
  })

  it('测试中禁止重复发起，修改配置后丢弃过期响应，异常可再次测试', async () => {
    await mount(ByokSheet)
    let finish!: (value: { ok: boolean; latencyMs: number }) => void
    ping.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    await click('测试连通')
    expect(host.querySelector('button:disabled')?.textContent).toBe('测试中…')
    await edit(urlField(), 'https://other.example.test/v1')
    await act(async () => finish({ ok: true, latencyMs: 18 }))
    expect(host.textContent).not.toContain('18ms')
    ping.mockRejectedValueOnce(new Error('offline'))
    await click('测试连通')
    expect(host.textContent).toContain('offline')
    expect(host.querySelector('button:disabled')).toBeNull()
  })

  it('语音模式立即生效，切换时保留草稿，空 URL 与模型按新模式保存', async () => {
    await mount(SttSheet, { sttModel: '', sttKeyRef: 'stt:key' })
    expect(urlField().value).toMatch(/^wss:/)
    await edit(urlField(), 'draft')
    await click('Whisper (REST)')
    expect(settings().sttMode).toBe('whisper')
    expect(urlField().value).toBe('draft')
    expect(host.querySelector('[aria-pressed=true]')?.textContent).toBe('Whisper (REST)')
    await edit(urlField(), ' ')
    await click('保存')
    expect(settings().sttUrl).toBeUndefined()
    expect(settings().sttModel).toBe('whisper-1')
    expect(di.secrets.delete).toHaveBeenCalledWith('stt:key')
  })

  it('地点配置英文提示与清除行为一致，填写后去掉提示并去除首尾空格', async () => {
    await mount(GeocodingSheet, { language: 'en', geocodingKeyRef: 'geocoding:key' })
    expect(host.querySelector('[role=alert]')?.textContent).toContain('removes')
    await edit(keyField(), ' example ')
    expect(host.querySelector('[role=alert]')).toBeNull()
    await click('Save')
    expect(di.secrets.set).toHaveBeenCalledWith('geocoding:key', 'example')
    expect(onClose).toHaveBeenCalledOnce()
  })
})
