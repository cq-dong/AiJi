import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiState } from '@/app/store'
import type { Entry, EntryAi } from '@/domain/types'

const mocks = vi.hoisted(() => ({
  ui: {} as UiState,
  navigate: vi.fn(),
  startFocusChat: vi.fn(),
  sendMessage: vi.fn(),
  location: { key: 'initial', state: null } as { key: string; state: unknown; search?: string },
  processEntry: vi.fn(),
  updateEntry: vi.fn(),
  updateEntryAi: vi.fn(),
  trashEntry: vi.fn(),
  getEntryAi: vi.fn(),
  getMedia: vi.fn(),
  ownerRevision: 0,
  ownerId: 'local',
}))

vi.mock('@/app/store', () => ({
  useUiStore: Object.assign((selector: (state: UiState) => unknown) => selector(mocks.ui), {
    getState: () => mocks.ui,
  }),
}))
vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'e' }),
  useNavigate: () => mocks.navigate,
  useLocation: () => mocks.location,
}))
vi.mock('@/app/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/app/i18n/useT', () => ({ useT: () => ((key: string) => key) }))
vi.mock('@/app/currentOwner', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/app/currentOwner')>(),
  getOwnerRevision: () => mocks.ownerRevision,
  getCurrentOwner: () => mocks.ownerId,
}))
vi.mock('@/app/di', () => ({ di: { storage: { getEntryAi: mocks.getEntryAi, getMedia: mocks.getMedia }, secrets: { get: async () => undefined } } }))
vi.mock('@/adapters/geocoding', () => ({ enrichLocation: async () => undefined }))
vi.mock('@/adapters/zipExport', () => ({ exportEntryZip: vi.fn(), shareEntry: vi.fn(), canShareEntry: () => false }))
vi.mock('@/adapters/fileShare', () => ({ canShareFiles: () => false }))

import Detail from './index'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('detail interactions preserve pending work', () => {
  let container: HTMLDivElement
  let root: Root

  function button(label: string) {
    const found = Array.from(container.querySelectorAll('button'))
      .find((el) => el.textContent === label || el.getAttribute('aria-label') === label)
    expect(found, `button ${label}`).toBeDefined()
    return found!
  }

  async function click(el: Element) {
    await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  }

  async function render() {
    await act(async () => { root.render(<Detail />) })
  }

  async function editSecondPart() {
    await render()
    await click(button('detail.aria.more'))
    await click(button('detail.viewSource'))
    await click(container.querySelectorAll('[aria-label="detail.aria.editText"]')[1])
    expect(container.querySelector('textarea')?.value).toBe('B')
  }

  async function input(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
    await act(async () => {
      const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.location = { key: 'initial', state: null }
    mocks.ownerRevision = 0
    mocks.ownerId = 'local'
    sessionStorage.clear()
    mocks.startFocusChat.mockReturnValue(true)
    mocks.processEntry.mockImplementation(() => new Promise<void>(() => {}))
    mocks.updateEntry.mockImplementation(() => new Promise<void>(() => {}))
    mocks.getEntryAi.mockResolvedValue(undefined)
    mocks.getMedia.mockResolvedValue(undefined)
    const entry: Entry = {
      id: 'e', createdAt: '2026-11-14T00:00:00.000Z', updatedAt: '2026-11-14T00:00:00.000Z',
      status: 'ready', parts: [{ type: 'text', content: 'A' }, { type: 'text', content: 'B' }, { type: 'text', content: 'C' }],
    }
    const ai: EntryAi = {
      id: 'a', entryId: 'e', createdAt: entry.createdAt, version: 1, category: '', tags: [], facets: {}, modelUsed: 'test',
    }
    mocks.ui = {
      entries: [entry], aiByEntry: { e: ai }, categories: [], tags: [], reminders: [], hydrated: true,
      startFocusChat: mocks.startFocusChat, sendMessage: mocks.sendMessage,
      processEntry: mocks.processEntry, updateEntry: mocks.updateEntry,
      updateEntryAi: mocks.updateEntryAi, trashEntry: mocks.trashEntry,
    } as unknown as UiState
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    vi.restoreAllMocks()
  })

  async function reloadPage() {
    await act(async () => { root.unmount() })
    root = createRoot(container)
    await render()
  }

  const first = { type: 'video', durationSec: 0, width: 800, height: 1000, ref: 'private-left' } as const
  const second = { ...first, ref: '图+片 %2F#&"]', caption: 'right', mime: 'image/jpeg' }
  const body = { type: 'text', content: 'Middle' } as const

  describe('related entries and focused questions', () => {
    function addRelated(id: string) {
      const facets = { project: '星河' }
      mocks.ui.aiByEntry.e.facets = facets
      mocks.ui.entries.push({ ...mocks.ui.entries[0], id, title: '样片 ' + id })
      mocks.ui.aiByEntry[id] = { ...mocks.ui.aiByEntry.e, id: 'ai-' + id, entryId: id, facets }
    }

    it('offers a single-note question even without matches and only leaves on success', async () => {
      mocks.startFocusChat.mockReturnValueOnce(false)
      await render()
      expect(container.querySelector('.detail-related')).toBeNull()
      const ask = button('detail.askThis')
      expect(ask.closest('.detail-toolbar')).not.toBeNull()
      await click(ask)
      expect(mocks.startFocusChat).toHaveBeenCalledWith(['e'])
      expect(mocks.navigate).not.toHaveBeenCalled()
      await click(ask)
      expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/chat')
      expect(mocks.sendMessage).not.toHaveBeenCalled()
    })

    it('opens the selected detail or focuses only that pair in current-first order', async () => {
      addRelated('one')
      addRelated('two/#')
      await render()
      const rows = container.querySelectorAll('.detail-related li')
      expect(rows).toHaveLength(2)
      expect(rows[1].textContent).toContain('detail.related.project')
      await click(rows[1].querySelector('.detail-related__note')!)
      expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/detail/two%2F%23', { state: { fromRelated: true } })
      expect(mocks.startFocusChat).not.toHaveBeenCalled()
      mocks.navigate.mockClear()
      mocks.startFocusChat.mockReturnValueOnce(false)
      const compare = rows[1].querySelector('.detail-read')!
      expect(compare.textContent).toBe('detail.askBoth')
      await click(compare)
      expect(mocks.navigate).not.toHaveBeenCalled()
      await click(compare)
      expect(mocks.startFocusChat).toHaveBeenLastCalledWith(['e', 'two/#'])
      expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith('/chat')
      expect(mocks.sendMessage).not.toHaveBeenCalled()
    })

    it('ignores stale controls after a sync or owner change with the same ids', async () => {
      addRelated('other')
      await render()
      mocks.ui.entries[1].privateAt = mocks.ui.entries[1].updatedAt
      await click(container.querySelector('.detail-related__note')!)
      expect(mocks.navigate).not.toHaveBeenCalled()
      mocks.ownerId = 'other'
      mocks.ownerRevision++
      await click(button('detail.askBoth'))
      await click(button('detail.askThis'))
      expect(mocks.startFocusChat).not.toHaveBeenCalled()
      expect(mocks.navigate).not.toHaveBeenCalled()
    })

    it('does not offer either action when reading an unlocked private note', async () => {
      addRelated('other')
      const [entry, other] = mocks.ui.entries
      mocks.ui.privateUnlocked = true
      mocks.ui.privateEntries = [{ ...entry, privateAt: entry.updatedAt }]
      mocks.ui.entries = [other]
      await render()
      expect(container.querySelector('.detail-original')).not.toBeNull()
      expect(container.querySelector('.detail-ask, .detail-related')).toBeNull()
    })

    it.each([{ deletedAt: '2026-12-01' }, { privateAt: '2026-12-01' }, { ownerId: 'other' }])(
      'hides an invalid public source %o',
      async fields => {
        addRelated('other')
        Object.assign(mocks.ui.entries[0], fields)
        await render()
        expect(container.querySelector('.detail-original, .detail-ask, .detail-related')).toBeNull()
      },
    )
  })

  it('collapses AI details and the full tag list without hiding the edit and sharing paths', async () => {
    mocks.ui.aiByEntry.e = { ...mocks.ui.aiByEntry.e, tags: ['one', 'two', 'three'], summary: 'AI summary' }
    await render()
    expect(button('detail.folio.ai').getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.detail-tags, .detail-ai-summary')).toBeNull()
    await click(button('detail.folio.ai'))
    expect(container.querySelector('.detail-ai-summary')?.textContent).toBe('AI summary')
    expect(container.querySelector('.detail-tags')?.textContent).toContain('three')
    await click(button('detail.folio.ai'))
    await click(button('detail.aria.more'))
    for (const key of ['detail.viewSource', 'quote.open', 'common.share', 'common.delete', 'detail.export']) {
      expect(button(key).disabled).toBe(false)
    }
  })

  it('pairs only adjacent portraits, preserves text boundaries and browses across runs', async () => {
    mocks.ui.entries[0].parts = [first, second, body, { ...first, ref: 'third' }]
    await render()
    expect(container.querySelectorAll('.folio-read')).toHaveLength(2)
    expect(container.querySelectorAll('[data-paired]')).toHaveLength(2)
    expect(container.querySelector('.detail-reading')?.children[1].textContent).toBe('Middle')
    expect(container.querySelector('figcaption')?.textContent).toBe('right')
    await click(button('detail.folio.stack'))
    expect(container.querySelectorAll('[data-paired]')).toHaveLength(0)
    await click(button('detail.folio.pair'))
    await click(container.querySelectorAll('.folio-read [aria-label="folio.view"]')[1])
    expect(document.querySelector('.folio-viewer header')?.textContent).toContain('2 / 3')
    await click(document.querySelector('[aria-label="folio.next"]')!)
    expect(document.querySelector('.folio-viewer header')?.textContent).toContain('3 / 3')
    expect(mocks.updateEntry).not.toHaveBeenCalled()
  })

  it('edits, moves and restores a photo across a paragraph without saving its ref in session storage', async () => {
    mocks.ui.entries[0].parts = [first, body, second]
    await render()
    await click(button('detail.manualEdit'))
    const editor = () => container.querySelector('.detail-editor')!
    await input(editor().querySelector('textarea')!, 'Edited')
    await click(editor().querySelectorAll('[aria-label="folio.pick"]')[1])
    await input(editor().querySelector('.detail-caption')!, 'New caption')
    await click(button('detail.folio.earlier'))
    expect(editor().querySelector('[data-selected]')?.getAttribute('data-media-ref')).toBe(second.ref)
    const stored = sessionStorage.getItem(sessionStorage.key(0)!)!
    expect(stored).not.toContain(first.ref)
    expect(stored).not.toContain('mime')
    expect(stored).toContain('New caption')
    await reloadPage()
    expect(editor().querySelector('figcaption')?.textContent).toBe('New caption')
    expect(editor().querySelectorAll('[data-paired]')).toHaveLength(2)
    mocks.updateEntry.mockResolvedValue(undefined)
    await click(button('common.save'))
    expect(mocks.updateEntry).toHaveBeenCalledWith('e', {
      title: undefined,
      parts: [first, { ...second, caption: 'New caption' }, { ...body, content: 'Edited' }],
    })
    expect(sessionStorage.length).toBe(0)
  })

  it('protects a recovered caption after a remote caption change, allowing explicit discard', async () => {
    mocks.ui.entries[0].parts = [second]
    await render()
    await click(button('detail.manualEdit'))
    await click(button('folio.pick'))
    await input(container.querySelector('.detail-photo-tools textarea')!, 'Unsaved caption')
    mocks.ui.entries[0].parts = [{ ...second, caption: 'Remote' }]
    await reloadPage()
    expect(container.textContent).toContain('detail.editConflict')
    expect(container.querySelector<HTMLTextAreaElement>('.detail-editor .detail-caption')?.value).toBe('Unsaved caption')
    expect(button('common.save').disabled).toBe(true)
    await click(button('common.cancel'))
    expect(sessionStorage.length).toBe(0)
    expect(mocks.updateEntry).not.toHaveBeenCalled()
  })

  it('rejects a corrupted draft order that would duplicate a photo or drop the text', async () => {
    mocks.ui.entries[0].parts = [first, body]
    await render()
    await click(button('detail.manualEdit'))
    await input(container.querySelector('.detail-editor textarea')!, 'Unsaved')
    const key = sessionStorage.key(0)!
    const stored = JSON.parse(sessionStorage.getItem(key)!)
    stored.value.order = [0, 0]
    sessionStorage.setItem(key, JSON.stringify(stored))
    await reloadPage()
    expect(container.textContent).toContain('detail.editDraftReadFailed')
    expect(container.querySelector('.detail-editor')).toBeNull()
    expect(mocks.updateEntry).not.toHaveBeenCalled()
  })

  it('keeps a legacy photo transcript editable when cleared and does not mix it with the caption', async () => {
    mocks.ui.entries[0].parts = [{ ...second, transcript: 'Legacy' }, first]
    mocks.updateEntry.mockResolvedValue(undefined)
    await render()
    await click(button('detail.manualEdit'))
    const transcript = container.querySelector<HTMLTextAreaElement>('.detail-editor textarea')!
    await input(transcript, '')
    expect(transcript.isConnected).toBe(true)
    await input(transcript, 'Corrected')
    await click(button('common.save'))
    expect(mocks.updateEntry).toHaveBeenCalledWith('e', {
      title: undefined, parts: [{ ...second, transcript: 'Corrected' }, first],
    })
  })

  it('keeps the source delete action bound to the selected photo', async () => {
    mocks.ui.entries[0].parts = [first, second, body]
    mocks.updateEntry.mockResolvedValue(undefined)
    await render()
    await click(button('detail.aria.more'))
    await click(button('detail.viewSource'))
    await click(container.querySelectorAll('[aria-label="detail.aria.deletePart"]')[1])
    expect(mocks.updateEntry).toHaveBeenCalledWith('e', { parts: [first, body] })
  })

  describe('chat citations', () => {
    const scroll = vi.fn()
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
    beforeEach(() => {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
    })
    afterEach(() => {
      if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original)
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    })

    it('decodes one exact ref after hydration, even with URL and selector punctuation, and retries its missing file', async () => {
      const entry = mocks.ui.entries[0]
      mocks.location = { key: 'ref', search: '?media=' + encodeURIComponent(second.ref), state: { highlight: 'Middle' } }
      mocks.ui.entries = []
      await render()
      expect(scroll).not.toHaveBeenCalled()
      mocks.ui.entries = [{ ...entry, parts: [body, first, second] }]
      await render()
      const target = container.querySelector('[data-cited="media"]')!
      expect(target.getAttribute('data-media-ref')).toBe(second.ref)
      expect(scroll.mock.contexts).toEqual([target])
      expect(container.querySelector('mark')).toBeNull()
      expect(target.textContent).toContain('folio.missing')
      mocks.getMedia.mockClear()
      await click(target.querySelector('.folio-unavailable button:last-child')!)
      expect(mocks.getMedia).toHaveBeenCalledWith(second.ref)
      await click(button('detail.clearHighlight'))
      expect(container.querySelector('[data-cited]')).toBeNull()
      expect(mocks.navigate).not.toHaveBeenCalled()
    })

    it.each(['images', 'videos'] as const)('locates the first %s item but identifies the entire group', async (group) => {
      const film = { type: 'video', durationSec: 0, ref: 'clip', mime: 'video/mp4' } as const
      mocks.ui.entries[0].parts = [body, { ...first, type: 'audio' }, film, { ...second, durationSec: 5 }, body,
        { ...film, ref: 'clip2' }, { ...first, ref: 'portrait' }]
      mocks.location.search = '?mediaGroup=' + group
      await render()
      const targets = Array.from(container.querySelectorAll('[data-cited]'))
      expect(targets.map((node) => node.getAttribute('data-media-ref'))).toEqual(
        group === 'images' ? [second.ref, 'portrait'] : ['clip', 'clip2'],
      )
      expect(scroll.mock.contexts).toEqual([targets[0]])
      expect(container.querySelector('.detail-reference')?.textContent).toContain('detail.folio.' + group)
      expect(container.querySelector('[data-cited="media"]')).toBeNull()
      mocks.ownerRevision++
      mocks.ownerId = 'new-account'
      await render()
      expect(container.querySelector('[data-cited]')).toBeNull()
      expect(scroll).toHaveBeenCalledOnce()
    })

    it('does not substitute a different photo for a stale exact media link', async () => {
      mocks.ui.entries[0].parts = [first]
      mocks.location.search = '?media=unknown&mediaGroup=images'
      await render()
      expect(container.textContent).toContain('detail.folio.missing')
      expect(scroll).not.toHaveBeenCalled()
      expect(container.querySelector('[data-cited]')).toBeNull()
    })

    it('locates the first exact passage after hydration and lets the reader clear it without navigating', async () => {
      const content = '长文'.repeat(10000) + '原句 [a+b]。这里再次出现原句 [a+b]。'
      const entry = mocks.ui.entries[0]
      mocks.location.state = { highlight: '  …原句 [a+b]...  ' }
      mocks.ui.entries = []
      mocks.ui.hydrated = false
      await render()
      expect(scroll).not.toHaveBeenCalled()

      mocks.ui.entries = [{ ...entry, parts: [{ type: 'text', content: '前言' }, { type: 'text', content }] }]
      mocks.ui.hydrated = true
      await render()
      const marks = container.querySelectorAll('mark')
      expect(marks).toHaveLength(1)
      expect(marks[0].textContent).toBe('原句 [a+b]')
      expect(marks[0].parentElement?.textContent).toBe(content)
      expect(marks[0].previousSibling?.textContent).toHaveLength(20000)
      expect(scroll.mock.contexts).toEqual([marks[0]])
      mocks.ui.entries = [{ ...mocks.ui.entries[0], parts: [...mocks.ui.entries[0].parts] }]
      await render()
      expect(scroll).toHaveBeenCalledOnce()

      await click(button('detail.clearHighlight'))
      await render()
      expect(container.querySelector('mark, .detail-clear-highlight')).toBeNull()
      expect(container.textContent).toContain(content)
      expect(mocks.navigate).not.toHaveBeenCalled()
      expect(mocks.updateEntry).not.toHaveBeenCalled()
      expect(sessionStorage.length).toBe(0)

      mocks.location = { key: 'another-citation', state: { highlight: '…原句 [a+b]...' } }
      await render()
      expect(container.querySelector('mark')?.textContent).toBe('原句 [a+b]')
      expect(scroll).toHaveBeenCalledTimes(2)
    })

    it.each(['audio', 'video'] as const)('targets the %s transcript, then drops a match removed by sync', async (type) => {
      mocks.location.state = { highlight: '...今天开会……' }
      const part = { type, ref: 'sample', durationSec: 30, transcript: '记得今天开会。' }
      const entry = mocks.ui.entries[0]
      mocks.ui.entries = [{ ...entry, parts: [...entry.parts, part] }]
      await render()
      const mark = container.querySelector('.detail-transcript mark')
      expect(mark?.textContent).toBe('今天开会')
      expect(scroll.mock.contexts).toEqual([mark])
      mocks.ui.entries = [{ ...entry, parts: [{ ...part, transcript: '今天休息。' }] }]
      await render()
      expect(container.querySelector('mark, .detail-clear-highlight')).toBeNull()
      expect(container.textContent).not.toContain('今天开会')
    })

    it('maps one multiline excerpt back to its original parts without inserting the excerpt', async () => {
      mocks.ui.entries[0].parts = [
        { type: 'text', content: '原文第一段' },
        { type: 'audio', ref: 'empty', durationSec: 1 },
        { type: 'audio', ref: 'audio', durationSec: 2, transcript: '语音转写' },
        { type: 'video', ref: 'video', durationSec: 3, transcript: '视频转写结尾' },
      ]
      mocks.location.state = { highlight: '…第一段\n语音转写\n视频…' }
      await render()
      const marks = Array.from(container.querySelectorAll('mark'))
      expect(marks.map((mark) => mark.textContent)).toEqual(['第一段', '语音转写', '视频'])
      expect(scroll.mock.contexts).toEqual([marks[0]])
    })

    it('prefers literal punctuation in a later transcript over an approximate earlier match', async () => {
      mocks.ui.entries[0].parts = [
        { type: 'text', content: '下雨了。' },
        { type: 'audio', ref: 'audio', durationSec: 2, transcript: '想了一下……下雨了……' },
      ]
      mocks.location.state = { highlight: '……下雨了……' }
      await render()
      expect(container.querySelector('.detail-transcript mark')?.textContent).toBe('……下雨了……')
    })

    it('ignores missing, malformed, partial and unrelated claims, even when the AI summary matches', async () => {
      const forged = 'A\n<em>虚构的后半句</em>'
      mocks.ui.aiByEntry.e.summary = '仅 AI 摘要'
      mocks.ui.entries.push({ ...mocks.ui.entries[0], id: 'other', parts: [{ type: 'text', content: forged }] })
      const states = [null, { excerpt: 'A' }, { highlight: ['A'] }, { highlight: '… ...' },
        { highlight: '仅 AI 摘要' }, { highlight: forged }]
      for (const [i, state] of states.entries()) {
        mocks.location = { key: String(i), state }
        await render()
        expect(container.querySelector('mark, .detail-clear-highlight')).toBeNull()
        expect(container.textContent).not.toContain('虚构')
      }
      expect(scroll).not.toHaveBeenCalled()
    })

    it('does not carry a citation over to the same text and entry id in another account', async () => {
      mocks.location.state = { highlight: 'B' }
      await render()
      expect(container.querySelector('mark')?.textContent).toBe('B')
      mocks.ownerRevision++
      mocks.ownerId = 'account-b'
      await render()
      expect(container.querySelector('mark, .detail-clear-highlight')).toBeNull()
      expect(scroll).toHaveBeenCalledOnce()
    })

    it('does not quote an entry marked as belonging to a different owner', async () => {
      mocks.location.state = { highlight: 'B' }
      mocks.ui.entries[0].ownerId = 'someone-else'
      await render()
      expect(container.querySelector('mark, .detail-clear-highlight')).toBeNull()
      expect(scroll).not.toHaveBeenCalled()
    })

    it('keeps the original text intact during an inline edit', async () => {
      mocks.location.state = { highlight: '…B…' }
      await editSecondPart()
      expect(container.querySelector('mark, .detail-clear-highlight')).toBeNull()
      await input(container.querySelector('textarea')!, '未保存的编辑')
      mocks.location = { key: 'new', state: { highlight: 'A' } }
      await render()
      expect(container.querySelector('textarea')?.value).toBe('未保存的编辑')
      expect(scroll).toHaveBeenCalledOnce()
    })
  })

  it('keeps the inline editor open and locks confirmation until persistence settles', async () => {
    const save = deferred()
    mocks.updateEntry.mockReturnValue(save.promise)
    await editSecondPart()
    await click(button('common.confirm'))
    expect(container.querySelector('textarea')?.value).toBe('B')
    expect(button('common.confirm').disabled).toBe(true)
    expect(button('common.cancel').disabled).toBe(true)
    await act(async () => { save.resolve(); await save.promise })
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('retains a failed inline edit for retry and reports the storage error', async () => {
    const save = deferred()
    mocks.updateEntry.mockReturnValue(save.promise)
    await editSecondPart()
    await click(button('common.confirm'))
    await act(async () => { save.reject(new Error('storage full')); await save.promise.catch(() => {}) })
    expect(container.querySelector('textarea')?.value).toBe('B')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.saveFailed')
    mocks.updateEntry.mockResolvedValue(undefined)
    await click(button('common.confirm'))
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('does not retarget the open text editor when an earlier part is removed', async () => {
    await editSecondPart()
    mocks.ui.entries = [{ ...mocks.ui.entries[0], parts: mocks.ui.entries[0].parts.slice(1) }]
    await render()
    await click(button('common.confirm'))
    expect(mocks.updateEntry).toHaveBeenCalledWith('e', {
      parts: [{ type: 'text', content: 'B' }, { type: 'text', content: 'C' }],
    })
  })

  it('keeps unsaved text when the same part changes remotely and rejects a stale overwrite', async () => {
    await editSecondPart()
    await input(container.querySelector('textarea')!, 'My unsaved text')
    mocks.ui.entries = [{ ...mocks.ui.entries[0], parts: [{ type: 'text', content: 'A' }, { type: 'text', content: 'Remote text' }, { type: 'text', content: 'C' }] }]
    await render()
    expect(container.querySelector('textarea')?.value).toBe('My unsaved text')
    expect(button('detail.viewRecord').disabled).toBe(true)
    await click(button('common.confirm'))
    expect(mocks.updateEntry).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.partChanged')
    await click(button('common.cancel'))
    expect(container.textContent).toContain('Remote text')
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('keeps an AI retry locked through unrelated entry timestamp updates', async () => {
    const process = deferred()
    mocks.processEntry.mockReturnValue(process.promise)
    await render()
    await click(button('detail.folio.ai'))
    await click(button('detail.reprocess'))
    expect(container.textContent).toContain('detail.aiProcessing')
    mocks.ui.entries = [{ ...mocks.ui.entries[0], updatedAt: '2026-11-14T00:00:01.000Z' }]
    await render()
    expect(container.textContent).toContain('detail.aiProcessing')
    await act(async () => { process.resolve(); await process.promise })
    expect(container.textContent).not.toContain('detail.aiProcessing')
    expect(button('detail.reprocess')).toBeDefined()
  })

  it('retains AI edits when storage fails and disables every dismiss path while saving', async () => {
    const save = deferred()
    mocks.updateEntryAi.mockReturnValue(save.promise)
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    const title = container.querySelector('input')!
    await input(title, 'Edited AI title')
    await click(button('common.save'))
    expect(title.disabled).toBe(true)
    expect(button('common.cancel').disabled).toBe(true)
    expect(button('common.close').disabled).toBe(true)
    await act(async () => { save.reject(new Error('storage full')); await save.promise.catch(() => {}) })
    expect(container.querySelector('input')?.value).toBe('Edited AI title')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.saveFailed')
    expect(button('common.save').disabled).toBe(false)
  })

  it('submits AI edits once when two clicks arrive before React renders disabled state', async () => {
    mocks.updateEntryAi.mockReturnValue(new Promise<void>(() => {}))
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    const save = button('common.save')
    await act(async () => {
      save.click()
      save.click()
    })
    expect(mocks.updateEntryAi).toHaveBeenCalledTimes(1)
  })

  it('retains manual edits after a failed save and blocks cancellation while saving', async () => {
    mocks.ui.entries = [{ ...mocks.ui.entries[0], title: 'Original' }]
    const save = deferred()
    mocks.updateEntry.mockReturnValue(save.promise)
    await render()
    await click(button('detail.manualEdit'))
    const title = container.querySelector('input')!
    await input(title, 'New title')
    await click(button('common.save'))
    expect(title.disabled).toBe(true)
    expect(button('common.cancel').disabled).toBe(true)
    expect(button('common.close').disabled).toBe(true)
    await act(async () => { save.reject(new Error('storage full')); await save.promise.catch(() => {}) })
    expect(container.querySelector('input')?.value).toBe('New title')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.saveFailed')
  })

  it('preserves a manual editing draft when synchronization changes its original contents', async () => {
    mocks.ui.entries = [{ ...mocks.ui.entries[0], title: 'Original' }]
    await render()
    await click(button('detail.manualEdit'))
    await input(container.querySelector('input')!, 'My title')
    mocks.ui.entries = [{ ...mocks.ui.entries[0], title: 'Remote title' }]
    await render()
    await click(button('common.save'))
    expect(mocks.updateEntry).not.toHaveBeenCalled()
    expect(container.querySelector('input')?.value).toBe('My title')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.editConflict')
  })

  it('preserves AI edits if a newer AI result arrives while the editor is open', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'My AI title')
    mocks.ui.aiByEntry = { e: { ...mocks.ui.aiByEntry.e, titleSuggestion: 'New model title', version: 2 } }
    await render()
    await click(button('common.save'))
    expect(mocks.updateEntryAi).not.toHaveBeenCalled()
    expect(container.querySelector('input')?.value).toBe('My AI title')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.editConflict')
  })

  it('reports a failed delete without navigating and allows retry', async () => {
    const deletion = deferred()
    mocks.trashEntry.mockReturnValue(deletion.promise)
    await render()
    await click(button('detail.aria.more'))
    await click(button('common.delete'))
    await click(button('detail.moveToTrash'))
    expect(button('common.cancel').disabled).toBe(true)
    await act(async () => { deletion.reject(new Error('storage failed')); await deletion.promise.catch(() => {}) })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.deleteFailed')
    expect(mocks.navigate).not.toHaveBeenCalled()
    mocks.trashEntry.mockResolvedValue(undefined)
    await click(button('detail.moveToTrash'))
    expect(mocks.navigate).toHaveBeenCalledWith('/')
  })

  it('does not leave AI processing stuck after a rejected retry', async () => {
    const process = deferred()
    mocks.processEntry.mockReturnValue(process.promise)
    await render()
    await click(button('detail.folio.ai'))
    await click(button('detail.reprocess'))
    await act(async () => { process.reject(new Error('request failed')); await process.promise.catch(() => {}) })
    expect(container.textContent).not.toContain('detail.aiProcessing')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.reprocessFailed')
    expect(button('detail.reprocess')).toBeDefined()
  })

  it('shows loading rather than a missing-entry error before hydration completes', async () => {
    mocks.ui.entries = []
    mocks.ui.hydrated = false
    await render()
    expect(container.textContent).not.toContain('detail.notFoundTitle')
    expect(container.querySelector('[role="status"]')).not.toBeNull()
    mocks.ui.hydrated = true
    await render()
    expect(container.textContent).toContain('detail.notFoundTitle')
  })

  it('offers a read retry when a stored AI result cannot be loaded', async () => {
    mocks.ui.aiByEntry = {}
    const load = deferred<EntryAi | undefined>()
    mocks.getEntryAi.mockReturnValue(load.promise)
    await render()
    await act(async () => { load.reject(new Error('database unavailable')); await load.promise.catch(() => {}) })
    expect(container.textContent).not.toContain('detail.aiProcessing')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.aiLoadFailed')
    mocks.getEntryAi.mockResolvedValue({ id: 'a', entryId: 'e', version: 1, category: '', tags: [], facets: {}, modelUsed: 'test', createdAt: '2026-11-14T00:00:00Z', summary: 'Recovered summary' })
    await click(button('common.retry'))
    await click(button('detail.folio.ai'))
    expect(container.textContent).toContain('Recovered summary')
    expect(mocks.processEntry).not.toHaveBeenCalled()
  })

  it('ignores late storage results after the live AI arrives and reloads an evicted result', async () => {
    const ai = mocks.ui.aiByEntry.e
    const load = deferred<EntryAi>()
    mocks.ui.aiByEntry = {}
    mocks.getEntryAi.mockReturnValueOnce(load.promise)
    await render()
    await click(button('detail.folio.ai'))
    mocks.ui.aiByEntry = { e: { ...ai, summary: 'Live' } }
    await render()
    await act(async () => { load.resolve({ ...ai, summary: 'Obsolete' }); await load.promise })
    expect(container.querySelector('.detail-ai-summary')?.textContent).toBe('Live')
    mocks.ui.aiByEntry = {}
    mocks.getEntryAi.mockResolvedValue({ ...ai, summary: 'Fresh' })
    await render()
    expect(container.querySelector('.detail-ai-summary')?.textContent).toBe('Fresh')
  })

  it('drops edit state across an account change even when the next account has the same entry id', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Previous account draft')
    mocks.ownerRevision++
    mocks.ownerId = 'account-b'
    await render()
    expect(container.querySelector('input')).toBeNull()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    expect(container.querySelector('input')?.value).toBe('')
  })

  it('does not navigate after a pending delete settles in a different account', async () => {
    const deletion = deferred()
    mocks.trashEntry.mockReturnValue(deletion.promise)
    await render()
    await click(button('detail.aria.more'))
    await click(button('common.delete'))
    await click(button('detail.moveToTrash'))
    mocks.ownerRevision++
    await render()
    await act(async () => { deletion.resolve(); await deletion.promise })
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('focuses the safe delete-dialog action, traps Tab, and restores the opener after Escape', async () => {
    await render()
    await click(button('detail.folio.ai'))
    const opener = button('common.delete')
    opener.focus()
    await click(opener)
    const dialog = container.querySelector('[role="dialog"]')!
    const cancel = Array.from(dialog.querySelectorAll('button')).find((candidate) => candidate.textContent === 'common.cancel')!
    const confirm = button('detail.moveToTrash')
    expect(document.activeElement).toBe(cancel)
    await act(async () => { cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })) })
    expect(document.activeElement).toBe(confirm)
    await act(async () => { confirm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('ignores Escape while a delete is pending', async () => {
    mocks.trashEntry.mockReturnValue(new Promise<void>(() => {}))
    await render()
    await click(button('detail.aria.more'))
    await click(button('common.delete'))
    await click(button('detail.moveToTrash'))
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('restores unsaved AI fields after the page is unmounted and loaded again', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Unfinished AI title')
    await input(container.querySelector('textarea')!, 'Unfinished summary')
    await reloadPage()
    expect(container.querySelector('input')?.value).toBe('Unfinished AI title')
    expect(container.querySelector('textarea')?.value).toBe('Unfinished summary')
    expect(container.textContent).toContain('detail.editDraftRecovered')
  })

  it('restores an inline text edit into the original-content editor after reload', async () => {
    await editSecondPart()
    await input(container.querySelector('textarea')!, 'Unsaved inline text')
    await reloadPage()
    expect(Array.from(container.querySelectorAll('textarea')).map((element) => element.value)).toEqual(['A', 'Unsaved inline text', 'C'])
    expect(mocks.ui.entries[0].parts[1]).toEqual({ type: 'text', content: 'B' })
    expect(container.textContent).toContain('detail.editDraftRecovered')
  })

  it('keeps a failed manual save recoverable after reload', async () => {
    mocks.ui.entries = [{ ...mocks.ui.entries[0], title: 'Original' }]
    await render()
    await click(button('detail.manualEdit'))
    await input(container.querySelector('input')!, 'Unsaved manual title')
    mocks.updateEntry.mockRejectedValue(new Error('storage full'))
    await click(button('common.save'))
    await reloadPage()
    expect(container.querySelector('input')?.value).toBe('Unsaved manual title')
  })

  it('isolates recovery copies by owner even when entry ids are equal', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Account A private draft')
    mocks.ownerId = 'account-b'; mocks.ownerRevision++
    await reloadPage()
    expect(container.querySelector('input')).toBeNull()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    expect(container.querySelector('input')?.value).toBe('')
    mocks.ownerId = 'local'; mocks.ownerRevision++
    await reloadPage()
    expect(container.querySelector('input')?.value).toBe('Account A private draft')
  })

  it('preserves a recovered draft and blocks saving over a changed entry version', async () => {
    mocks.ui.entries = [{ ...mocks.ui.entries[0], title: 'Original' }]
    await render()
    await click(button('detail.manualEdit'))
    await input(container.querySelector('input')!, 'Unfinished title')
    mocks.ui.entries = [{ ...mocks.ui.entries[0], title: 'Updated elsewhere', updatedAt: '2026-11-14T02:00:00Z' }]
    await reloadPage()
    expect(container.querySelector('input')?.value).toBe('Unfinished title')
    expect(container.textContent).toContain('detail.editConflict')
    await click(button('common.save'))
    expect(mocks.updateEntry).not.toHaveBeenCalled()
  })

  it('saves recovered text after a status-only update bumps the timestamp', async () => {
    mocks.updateEntry.mockResolvedValue(undefined)
    await render()
    await click(button('detail.aria.more'))
    await click(button('detail.viewSource'))
    await click(container.querySelector('[aria-label="detail.aria.editText"]')!)
    await input(container.querySelector('textarea')!, 'Recovered after status update')
    mocks.ui.entries = [{ ...mocks.ui.entries[0], updatedAt: '2026-11-14T04:00:00Z' }]
    await reloadPage()
    expect(container.textContent).not.toContain('detail.editConflict')
    await click(button('common.save'))
    expect(mocks.updateEntry).toHaveBeenCalledOnce()
    expect(sessionStorage.length).toBe(0)
  })

  it('clears the recovery copy after a successful save', async () => {
    mocks.updateEntryAi.mockResolvedValue(undefined)
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Saved AI title')
    expect(sessionStorage.length).toBeGreaterThan(0)
    await click(button('common.save'))
    await reloadPage()
    expect(container.querySelector('input')).toBeNull()
  })

  it('warns honestly if the recovery copy cannot be persisted', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    const storageWrite = vi.spyOn(Object.getPrototypeOf(sessionStorage) as Storage, 'setItem').mockImplementation(() => { throw new DOMException('Quota', 'QuotaExceededError') })
    await input(container.querySelector('input')!, 'Still in memory')
    expect(container.querySelector('input')?.value).toBe('Still in memory')
    expect(storageWrite).toHaveBeenCalled()
    expect(container.textContent).toContain('detail.editDraftStorageFailed')
  })

  it('does not let a late successful save clear a newer editing copy', async () => {
    const save = deferred()
    mocks.updateEntryAi.mockReturnValue(save.promise)
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'First edit')
    await click(button('common.save'))
    await reloadPage()
    await input(container.querySelector('input')!, 'Newer edit')
    await act(async () => { save.resolve(); await save.promise })
    await reloadPage()
    expect(container.querySelector('input')?.value).toBe('Newer edit')
  })

  it('keeps edits when the sheet is closed but discards them on explicit Cancel', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Keep on close')
    await click(button('common.close'))
    await reloadPage()
    expect(container.querySelector('input')?.value).toBe('Keep on close')
    await click(button('common.cancel'))
    await reloadPage()
    expect(container.querySelector('input')).toBeNull()
  })

  it('retains input and reports a failed explicit discard', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Still recoverable')
    vi.spyOn(Object.getPrototypeOf(sessionStorage) as Storage, 'removeItem').mockImplementation(() => { throw new Error('Storage blocked') })
    await click(button('common.cancel'))
    expect(container.querySelector('input')?.value).toBe('Still recoverable')
    expect(container.textContent).toContain('detail.editDraftDiscardFailed')
  })

  it('reports cleanup failure after the entry itself has been saved', async () => {
    mocks.updateEntryAi.mockResolvedValue(undefined)
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Saved content')
    vi.spyOn(Object.getPrototypeOf(sessionStorage) as Storage, 'removeItem').mockImplementation(() => { throw new Error('Storage blocked') })
    await click(button('common.save'))
    expect(mocks.updateEntryAi).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('detail.editDraftCleanupFailed')
  })

  it('reports inaccessible recovery storage without erasing the previous copy', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Previous copy')
    const blockedRead = vi.spyOn(Object.getPrototypeOf(sessionStorage) as Storage, 'getItem').mockImplementation(() => { throw new Error('Storage blocked') })
    await reloadPage()
    expect(container.textContent).toContain('detail.editDraftReadFailed')
    blockedRead.mockRestore()
    await reloadPage()
    expect(container.querySelector('input')?.value).toBe('Previous copy')
  })

  it('rejects a mismatched-owner payload instead of showing its text', async () => {
    await render()
    await click(button('detail.folio.ai'))
    await click(button('common.edit'))
    await input(container.querySelector('input')!, 'Foreign private text')
    const storedKey = sessionStorage.key(0)!
    const stored = JSON.parse(sessionStorage.getItem(storedKey)!) as Record<string, unknown>
    stored.ownerId = 'another-account'
    sessionStorage.setItem(storedKey, JSON.stringify(stored))
    await reloadPage()
    expect(container.querySelector('input')).toBeNull()
    expect(container.textContent).not.toContain('Foreign private text')
    expect(container.textContent).toContain('detail.editDraftReadFailed')
  })

  it('stores only editable text and part types, without media refs or blobs', async () => {
    mocks.ui.entries = [{ ...mocks.ui.entries[0], title: 'Recorded', parts: [{ type: 'audio', ref: 'private-media-reference', durationSec: 12, transcript: 'Old transcript' }] }]
    await render()
    await click(button('detail.manualEdit'))
    await input(container.querySelector('textarea')!, 'Updated transcript')
    const stored = sessionStorage.getItem(sessionStorage.key(0)!)!
    expect(stored).toContain('Updated transcript')
    expect(stored).not.toContain('private-media-reference')
    expect(stored).not.toContain('durationSec')
  })

  it('uses the version at edit start when metadata changed while source cards were already mounted', async () => {
    await render()
    await click(button('detail.aria.more'))
    await click(button('detail.viewSource'))
    mocks.ui.entries = [{ ...mocks.ui.entries[0], updatedAt: '2026-11-14T03:00:00Z' }]
    await render()
    await click(container.querySelectorAll('[aria-label="detail.aria.editText"]')[1])
    await input(container.querySelector('textarea')!, 'Edited after enrichment')
    await reloadPage()
    expect(container.textContent).not.toContain('detail.editConflict')
    expect(Array.from(container.querySelectorAll('textarea')).map((element) => element.value)).toContain('Edited after enrichment')
  })
})
