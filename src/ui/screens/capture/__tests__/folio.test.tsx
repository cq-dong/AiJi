import 'fake-indexeddb/auto'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { di } from '@/app/di'
import { dexieStorage } from '@/adapters/dexieStorage'
import { setCurrentLang } from '@/app/currentLang'
import { useUiStore as store } from '@/app/store'
import type { EntryPart, VideoPart } from '@/domain/types'
import Capture from '..'

vi.mock('@/app/di', () => ({
  di: {
    capture: { stopCamera: vi.fn(), startCamera: vi.fn(async () => true) },
    secrets: { get: vi.fn(async () => null) },
    storage: {},
  },
}))
vi.mock('@/adapters/webCapture', () => ({ getMicAnalyser: () => null }))
vi.mock('@/app/syncEngine', () => ({ maybeStartSync: vi.fn(), stopSync: vi.fn(), syncNow: vi.fn() }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const media = new Map<string, Blob>()
const get = store.getState
const text = (content: string): EntryPart => ({ type: 'text', content, mediaType: 'text' })
const photo = (ref: string): VideoPart => ({ type: 'video', durationSec: 0, ref, mediaType: 'image', mime: 'image/jpeg' })
const words = (parts = get().capture.parts) => parts.map(p => p.type === 'text' ? p.content : p.ref)
const field = (selector: string) => document.querySelector<HTMLTextAreaElement>(selector)!
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
const click = async (selector: string) => act(async () => { button(selector).click() })
const input = (el: HTMLTextAreaElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
let root: Root | null
let ref: string
async function show() {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<MemoryRouter initialEntries={['/capture']}><Capture /></MemoryRouter>) })
}
async function close() {
  if (root) await act(async () => { root!.unmount() })
  root = null
  document.body.replaceChildren()
}
beforeEach(() => {
  setCurrentLang('zh')
  store.setState({ ...store.getInitialState(), processEntry: vi.fn(async () => {}) })
  media.clear()
  ref = crypto.randomUUID() + '.jpg'
  di.storage = {
    ...dexieStorage,
    saveMedia: async (name, blob) => { media.set(name, blob) },
    getMedia: async name => media.get(name),
  }
  const pick = async () => ({
    ref, kind: 'image' as const, durationSec: 0, mime: 'image/jpeg',
    blob: new Blob(['photo'], { type: 'image/jpeg' }),
  })
  di.capture.pickMedia = pick
  di.capture.capturePhoto = pick
  URL.createObjectURL = vi.fn((blob: Blob) => 'blob:' + blob.type)
  URL.revokeObjectURL = vi.fn()
})
afterEach(close)

async function save(mode: 'draft' | 'primary') {
  await act(async () => {
    button('.capture-save-' + mode).click()
    await vi.waitFor(() => expect(get().capture.saving).toBe(false))
  })
}

describe('Capture 直接编辑与草稿', () => {
  it.each(['primary', 'draft', 'exit'] as const)('无需段内确认，保留前段修改 (%s)', async mode => {
    get().addPart(text('旧文'))
    get().addPart(photo(ref))
    await show()
    const el = field('.capture-text-part textarea')
    await act(async () => {
      el.focus()
      el.dispatchEvent(new Event('compositionstart', { bubbles: true }))
      input(el, 'xin')
    })
    expect(field('.capture-text-part textarea')).toBe(el)
    await act(async () => {
      input(el, '新文')
      el.dispatchEvent(new Event('compositionend', { bubbles: true }))
    })
    expect(words()).toEqual(['新文', ref])
    if (mode === 'exit') {
      await close()
      await show()
      expect(field('.capture-text-part textarea').value).toBe('新文')
    } else {
      await save(mode)
      const record = mode === 'primary'
        ? await dexieStorage.getEntry(get().entries[0].id)
        : await dexieStorage.getDraft(get().drafts[0].id)
      expect(words(record!.parts)).toEqual(['新文', ref])
    }
  })
})

async function reopen() {
  const id = get().drafts[0].id
  await close()
  store.setState({ capture: store.getInitialState().capture })
  await get().loadDraft(id)
  await show()
}

describe('Capture 媒体与图文顺序', () => {
  it.each(['相册', '相机'])('从%s添加后，重开草稿从存储重建图片预览', async source => {
    await show()
    await click(`[title="${source}"]`)
    if (source === '相机') {
      await act(async () => {
        button('[aria-label="拍照"]').click()
        await new Promise(resolve => setTimeout(resolve, 250))
      })
    }
    expect(document.querySelector('.capture-media-part img')).toBeTruthy()
    await save('draft')
    const read = vi.spyOn(di.storage, 'getMedia')
    await reopen()
    expect(read).toHaveBeenCalledWith(ref)
    expect(document.querySelector('.capture-media-part img')?.getAttribute('src')).toBe('blob:image/jpeg')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:image/jpeg')
  })

  it('原视频和录音重开可播放，缺失视频可重试', async () => {
    const video = { type: 'video' as const, ref: ref + '.webm', durationSec: 9 }
    const audio = { type: 'audio' as const, ref: ref + '.ogg', durationSec: 12 }
    get().addPart(video, new Blob(['video'], { type: 'video/webm' }))
    get().addPart(audio, new Blob(['voice'], { type: 'audio/ogg' }))
    await get().saveDraft()
    await show()
    await reopen()
    expect(document.querySelector('video[controls]')?.getAttribute('src')).toBe('blob:video/webm')
    expect(document.querySelector('audio[controls]')?.getAttribute('src')).toBe('blob:audio/ogg')
    await act(async () => { document.querySelector('video')!.dispatchEvent(new Event('error')) })
    expect(document.body.textContent).toContain('视频暂不可用')
    await click('.capture-media-failure button')
    expect(document.querySelector('video[controls]')).toBeTruthy()
  })

  it('中段按光标插图，撤销合并时仍保留后续文字', async () => {
    get().addPart(text('日落入夜'))
    await show()
    const el = field('.capture-composer textarea')
    await act(async () => { el.focus(); el.setSelectionRange(2, 2) })
    await click('[title="相册"]')
    expect(words()).toEqual(['日落', ref, '入夜'])
    await act(async () => { input(field('.capture-composer textarea'), '入夜了') })
    await click('[title="撤销"]')
    expect(words()).toEqual(['日落入夜了'])
    expect(field('.capture-composer textarea').value).toBe('日落入夜了')
  })

  it('照片移动跨过正文，逐张、图注和删除可恢复，撤销不覆盖新正文', async () => {
    const other = ref + '.other'
    get().addPart(text('开头'))
    get().addPart(photo(ref))
    get().addPart(photo(other))
    get().addPart(text('结尾'))
    media.set(ref, new Blob(['a']))
    media.set(other, new Blob(['b']))
    await show()
    expect(document.querySelectorAll('[data-paired]').length).toBe(2)
    await click('[title="逐张"]')
    expect(document.querySelectorAll('[data-paired]').length).toBe(0)
    await click('[title="并排"]')
    await click(`[data-media-ref="${other}"] button`)
    await click('[title="后移"]')
    expect(words()).toEqual(['开头', ref, '结尾', other])
    expect(button('[title="后移"]').disabled).toBe(true)
    expect(document.querySelectorAll('.folio-spread')).toHaveLength(2)
    await click('[title="前移"]')
    expect(words()).toEqual(['开头', ref, other, '结尾'])
    await click('[title="图注"]')
    await act(async () => { input(field('.capture-caption textarea'), '月夜') })
    expect(document.querySelector('figcaption')?.textContent).toBe('月夜')
    await click('[title="结束选图"]')
    await click(`[data-media-ref="${other}"] button`)
    await click('[title="删除"]')
    expect(words()).toEqual(['开头', ref, '结尾'])
    await act(async () => { input(field('.capture-text-part textarea'), '改开头') })
    await click('[title="撤销"]')
    expect(words()).toEqual(['改开头', ref, other, '结尾'])
    expect(document.querySelector('figcaption')?.textContent).toBe('月夜')
    await click('[title="撤销"]')
    expect(document.querySelector('figcaption')).toBeNull()
    await click('[title="撤销"]')
    expect(words()).toEqual(['改开头', ref, '结尾', other])
  })

  it('图注编辑和删除撤销后，暂存失败的照片在存草稿时仍能重试', async () => {
    const write = vi.spyOn(di.storage, 'saveMedia').mockRejectedValueOnce(new Error('offline'))
    await show()
    await click('[title="相册"]')
    await click('.capture-media-part button')
    await click('[title="图注"]')
    await act(async () => { input(field('.capture-caption textarea'), '如初') })
    await click('[title="结束选图"]')
    await click('.capture-media-part button')
    await click('[title="删除"]')
    await click('[title="撤销"]')
    await save('draft')
    expect(write).toHaveBeenCalledTimes(2)
    expect(media.get(ref)?.size).toBeGreaterThan(0)
    await reopen()
    expect(document.querySelector('figcaption')?.textContent).toBe('如初')
    expect(document.querySelector('.capture-media-part img')).toBeTruthy()
  })

  it('英文下底部中文输入与标题即时同步，清空后无可撤销的旧条目', async () => {
    setCurrentLang('en')
    await show()
    const el = field('.capture-composer textarea')
    await act(async () => {
      input(field('.capture-title textarea'), 'Heading')
      el.focus()
      input(el, '段一')
    })
    expect(el).toBe(field('.capture-composer textarea'))
    expect(get().capture.title).toBe('Heading')
    await click('[title="Text"]')
    const next = field('.capture-composer textarea')
    await act(async () => { input(next, '段二') })
    expect(words()).toEqual(['段一', '段二'])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      await click('.capture-save-clear')
      expect(words()).toEqual([])
      expect(field('.capture-composer textarea').value).toBe('')
      expect(button('[title="Undo"]').disabled).toBe(true)
    } finally { confirm.mockRestore() }
  })
})

it('同一光标连续两次选图保持相邻，撤销两次还原整段', async () => {
  get().addPart(text('前后'))
  await show()
  const fieldBefore = field('.capture-composer textarea')
  await act(async () => { fieldBefore.focus(); fieldBefore.setSelectionRange(1, 1) })
  const first = ref
  await click('[title="相册"]')
  await act(async () => {
    fieldBefore.blur()
    await new Promise(resolve => setTimeout(resolve, 100))
  })
  ref = crypto.randomUUID() + '.jpg'
  await click('[title="相册"]')
  expect(words()).toEqual(['前', first, ref, '后'])
  expect(document.querySelectorAll('.folio-spread')).toHaveLength(1)
  await click('[title="撤销"]')
  await click('[title="撤销"]')
  expect(words()).toEqual(['前后'])
})
