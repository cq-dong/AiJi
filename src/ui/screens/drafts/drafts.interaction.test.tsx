import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiState } from '@/app/store'
import type { Draft } from '@/domain/types'

const mocks = vi.hoisted(() => ({ ui: {} as UiState, navigate: vi.fn(), load: vi.fn(), save: vi.fn(), remove: vi.fn(), revision: 0 }))
vi.mock('@/app/store', () => ({ useUiStore: Object.assign((selector: (state: UiState) => unknown) => selector(mocks.ui), { getState: () => mocks.ui }) }))
vi.mock('@/app/di', () => ({ di: { storage: { countLegacyDrafts: async () => 0 } } }))
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }))
vi.mock('@/app/i18n/useT', () => ({ useT: () => ((key: string) => key) }))
vi.mock('@/app/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/app/currentOwner', async (importOriginal) => ({ ...await importOriginal<typeof import('@/app/currentOwner')>(), getOwnerRevision: () => mocks.revision }))

import Drafts from './index'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('draft recovery interactions', () => {
  let container: HTMLDivElement
  let root: Root
  const draft: Draft = { id: 'd1', title: 'First draft', parts: [{ type: 'text', content: 'Saved text' }], createdAt: '2026-11-14T00:00:00Z', updatedAt: '2026-11-14T00:00:00Z' }
  function buttons(label: string) { return Array.from(container.querySelectorAll('button')).filter((button) => button.textContent === label || button.getAttribute('aria-label') === label) }
  function button(label: string) { const result = buttons(label)[0]; expect(result, label).toBeDefined(); return result }
  async function render() { await act(async () => { root.render(<Drafts />) }) }
  async function click(element: Element) { await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.revision = 0
    mocks.load.mockResolvedValue(undefined)
    mocks.save.mockResolvedValue(true)
    mocks.remove.mockResolvedValue(undefined)
    mocks.ui = {
      drafts: [draft, { ...draft, id: 'd2', title: 'Second draft' }], hydrated: true,
      capture: { parts: [], recording: false, saving: false, micDenied: false, finalized: '', interim: '' },
      loadDraft: mocks.load, saveDraft: mocks.save, deleteDraft: mocks.remove,
    } as unknown as UiState
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  })
  afterEach(async () => { await act(async () => { root.unmount() }); container.remove() })

  it('offers a keyboard-accessible resume button and keeps a rejected load on the drafts page', async () => {
    mocks.load.mockRejectedValue(new Error('database unavailable'))
    await render()
    await click(button('drafts.resume'))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('drafts.resumeFailed')
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('locks all draft actions while one resume is pending', async () => {
    const load = deferred(); mocks.load.mockReturnValue(load.promise)
    await render()
    const first = button('drafts.resume')
    await act(async () => { first.click(); first.click() })
    expect(mocks.load).toHaveBeenCalledTimes(1)
    expect(buttons('drafts.resume').every((candidate) => candidate.disabled)).toBe(true)
    expect(buttons('drafts.deleteAria').every((candidate) => candidate.disabled)).toBe(true)
    await act(async () => { load.reject(new Error('failed')); await load.promise.catch(() => {}) })
    expect(button('drafts.resume').disabled).toBe(false)
  })

  it('does not navigate when loadDraft returns without applying the requested draft', async () => {
    await render()
    await click(button('drafts.resume'))
    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('drafts.resumeFailed')
  })

  it('saves the existing capture before replacing it with another draft', async () => {
    mocks.ui.capture = { ...mocks.ui.capture, parts: [{ type: 'text', content: 'Unsaved capture' }] }
    mocks.load.mockImplementation(async (id: string) => { mocks.ui.capture = { ...mocks.ui.capture, parts: draft.parts, resumedDraftId: id } })
    await render()
    await click(button('drafts.resume'))
    expect(mocks.save).toHaveBeenCalledTimes(1)
    expect(mocks.save.mock.invocationCallOrder[0]).toBeLessThan(mocks.load.mock.invocationCallOrder[0])
    expect(mocks.navigate).toHaveBeenCalledWith('/capture')
  })

  it('preserves an existing capture when saving it fails', async () => {
    mocks.ui.capture = { ...mocks.ui.capture, parts: [{ type: 'text', content: 'Unsaved capture' }] }
    mocks.save.mockResolvedValue(false)
    await render()
    await click(button('drafts.resume'))
    expect(mocks.load).not.toHaveBeenCalled()
    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(mocks.ui.capture.parts).toEqual([{ type: 'text', content: 'Unsaved capture' }])
  })

  it('requires explicit confirmation before permanently deleting a draft and retains failures', async () => {
    await render()
    await click(button('drafts.deleteAria'))
    expect(mocks.remove).not.toHaveBeenCalled()
    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('drafts.deleteConfirm')
    const removal = deferred(); mocks.remove.mockReturnValue(removal.promise)
    const confirm = Array.from(dialog.querySelectorAll('button')).find((candidate) => candidate.textContent === 'common.delete')!
    await click(confirm)
    expect(button('common.cancel').disabled).toBe(true)
    await act(async () => { removal.reject(new Error('storage')); await removal.promise.catch(() => {}) })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('drafts.deleteFailed')
    expect(container.textContent).toContain('First draft')
  })

  it('does not navigate after an account change while a draft is loading', async () => {
    const load = deferred(); mocks.load.mockReturnValue(load.promise)
    await render()
    await click(button('drafts.resume'))
    mocks.revision++
    mocks.ui.capture = { ...mocks.ui.capture, resumedDraftId: 'd1' }
    await render()
    await act(async () => { load.resolve(); await load.promise })
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('does not permanently delete a draft that changed after confirmation opened', async () => {
    await render()
    await click(button('drafts.deleteAria'))
    mocks.ui.drafts = [{ ...draft, updatedAt: '2026-11-14T01:00:00Z', title: 'Newly edited draft' }]
    await render()
    const confirm = Array.from(container.querySelector('[role="dialog"]')!.querySelectorAll('button')).find((candidate) => candidate.textContent === 'common.delete')!
    await click(confirm)
    expect(mocks.remove).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('drafts.changed')
  })

  it('does not show an empty result while hydration is pending', async () => {
    mocks.ui.drafts = []; mocks.ui.hydrated = false
    await render()
    expect(container.textContent).not.toContain('drafts.emptyTitle')
    expect(container.querySelector('[role="status"]')).not.toBeNull()
  })
})
