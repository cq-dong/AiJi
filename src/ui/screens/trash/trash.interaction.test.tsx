import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiState } from '@/app/store'
import type { Entry } from '@/domain/types'

const mocks = vi.hoisted(() => ({ ui: {} as UiState, navigate: vi.fn(), recover: vi.fn(), remove: vi.fn(), revision: 0 }))
vi.mock('@/app/store', () => ({ useUiStore: Object.assign((selector: (state: UiState) => unknown) => selector(mocks.ui), { getState: () => mocks.ui }) }))
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }))
vi.mock('@/app/i18n/useT', () => ({ useT: () => ((key: string) => key) }))
vi.mock('@/app/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/app/currentOwner', async (importOriginal) => ({ ...await importOriginal<typeof import('@/app/currentOwner')>(), getOwnerRevision: () => mocks.revision }))

import Trash from './index'
import { daysSince } from './helpers'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('trash recovery interactions', () => {
  let container: HTMLDivElement
  let root: Root
  const entry: Entry = { id: 'e1', title: 'First trashed entry', parts: [{ type: 'text', content: 'Original text' }], status: 'ready', createdAt: '2026-11-14T00:00:00Z', updatedAt: '2026-11-14T00:00:00Z', deletedAt: '2026-11-14T00:00:00Z' }
  function buttons(label: string, scope: ParentNode = container) { return Array.from(scope.querySelectorAll('button')).filter((button) => !button.closest('[aria-hidden="true"]') && (button.textContent === label || button.getAttribute('aria-label') === label)) }
  function button(label: string, scope?: ParentNode) { const result = buttons(label, scope)[0]; expect(result, label).toBeDefined(); return result }
  async function render() { await act(async () => { root.render(<Trash />) }) }
  async function click(element: Element) { await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }

  beforeEach(() => {
    vi.resetAllMocks(); mocks.revision = 0
    mocks.recover.mockResolvedValue(undefined); mocks.remove.mockResolvedValue(undefined)
    mocks.ui = { trashed: [entry, { ...entry, id: 'e2', title: 'Second trashed entry' }], aiByEntry: {}, hydrated: true, recoverEntry: mocks.recover, deleteEntry: mocks.remove } as unknown as UiState
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  })
  afterEach(async () => { await act(async () => { root.unmount() }); container.remove() })

  it('exposes recovery without a swipe and reports failures without losing the entry', async () => {
    mocks.recover.mockRejectedValue(new Error('database unavailable'))
    await render()
    await click(button('trash.recover'))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('trash.recoverFailed')
    expect(container.textContent).toContain('First trashed entry')
    expect(button('trash.recover').disabled).toBe(false)
  })

  it('locks competing recovery and permanent-delete actions until the request settles', async () => {
    const recovery = deferred(); mocks.recover.mockReturnValue(recovery.promise)
    await render()
    const first = button('trash.recover')
    await act(async () => { first.click(); first.click() })
    expect(mocks.recover).toHaveBeenCalledTimes(1)
    expect(buttons('trash.recover').every((candidate) => candidate.disabled)).toBe(true)
    expect(buttons('trash.permanentDelete').every((candidate) => candidate.disabled)).toBe(true)
    await act(async () => { recovery.resolve(); await recovery.promise })
    expect(container.querySelector('[role="status"]')?.textContent).toBe('trash.recovered')
  })

  it('shows the selected entry and irreversible warning before permanent deletion', async () => {
    await render()
    await click(button('trash.permanentDelete'))
    expect(mocks.remove).not.toHaveBeenCalled()
    const dialog = container.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('First trashed entry')
    expect(dialog.textContent).toContain('trash.hardDeleteConfirm')
    await click(button('common.cancel', dialog))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('retains the confirmation after a failed permanent deletion and permits retry', async () => {
    const deletion = deferred(); mocks.remove.mockReturnValue(deletion.promise)
    await render()
    await click(button('trash.permanentDelete'))
    const dialog = container.querySelector('[role="dialog"]')!
    const confirm = button('trash.permanentDelete', dialog)
    await act(async () => { confirm.click(); confirm.click() })
    expect(mocks.remove).toHaveBeenCalledTimes(1)
    expect(button('common.cancel', dialog).disabled).toBe(true)
    await act(async () => { deletion.reject(new Error('storage')); await deletion.promise.catch(() => {}) })
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe('trash.deleteFailed')
    mocks.remove.mockResolvedValue(undefined)
    await click(button('trash.permanentDelete', dialog))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toBe('trash.deleted')
  })

  it('removes old account confirmation state and ignores a late result', async () => {
    const deletion = deferred(); mocks.remove.mockReturnValue(deletion.promise)
    await render()
    await click(button('trash.permanentDelete'))
    await click(button('trash.permanentDelete', container.querySelector('[role="dialog"]')!))
    mocks.revision++
    await render()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    await act(async () => { deletion.resolve(); await deletion.promise })
    expect(container.textContent).not.toContain('trash.deleted')
  })

  it('does not hard-delete an entry that was restored after confirmation opened', async () => {
    await render()
    await click(button('trash.permanentDelete'))
    mocks.ui.trashed = mocks.ui.trashed.filter((candidate) => candidate.id !== entry.id)
    mocks.ui.entries = [{ ...entry, deletedAt: undefined }]
    await render()
    await click(button('trash.permanentDelete', container.querySelector('[role="dialog"]')!))
    expect(mocks.remove).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('trash.changed')
  })

  it('keeps loading distinct from an empty trash', async () => {
    mocks.ui.trashed = []; mocks.ui.hydrated = false
    await render()
    expect(container.textContent).not.toContain('trash.emptyTitle')
    expect(container.querySelector('[role="status"]')).not.toBeNull()
  })

  it('never displays an invalid or negative trash age for imported timestamps', () => {
    expect(daysSince('invalid')).toBe(0)
    expect(daysSince('2999-01-01T00:00:00Z')).toBe(0)
  })
})
