import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { setCurrentLang } from '@/app/currentLang'
import { t } from '@/app/i18n'
import { useUiStore } from '@/app/store'
import Settings from '@/ui/screens/settings'

const mocks = vi.hoisted(() => ({
  saveBlob: vi.fn(), rehydrate: vi.fn(),
  storage: {
    getMedia: vi.fn().mockResolvedValue(undefined), saveEntry: vi.fn().mockResolvedValue(undefined), listTags: async () => [],
    listCategories: async () => [], listAggregates: async () => [],
  },
}))
vi.mock('@/app/di', () => ({ di: { storage: mocks.storage, llm: {} } }))
vi.mock('@/adapters/fileShare', () => ({ saveBlob: mocks.saveBlob, canShareFiles: () => false }))
vi.mock('@/app/syncEngine', () => ({ maybeStartSync: vi.fn(), stopSync: vi.fn(), syncNow: vi.fn() }))

describe('设置页 ZIP 缺件确认与恢复', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('__APP_VERSION__', '0.0.0-test')
    vi.clearAllMocks()
    mocks.saveBlob.mockResolvedValue({ ok: true, method: 'download' })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  })

  async function render(language: 'zh' | 'en') {
    setCurrentLang(language)
    useUiStore.setState({
      hydrated: true, rehydrate: mocks.rehydrate, aiByEntry: {}, categories: [], tags: [],
      settings: { ...useUiStore.getState().settings, language },
      entries: [{
        id: 'missing', status: 'ready', createdAt: '2026-10-18', updatedAt: '2026-10-18',
        parts: [{ type: 'audio', ref: 'voice', durationSec: 6 }],
      }],
    })
    await act(async () => root.render(<MemoryRouter><Settings /></MemoryRouter>))
    await click(t('settings.backup'))
  }

  async function click(label: string) {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent?.includes(label))
    expect(button, label).toBeTruthy()
    await act(async () => button!.click())
  }

  async function pick(blob: Blob) {
    const input = container.querySelector('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [Object.assign(blob, { name: 'test.zip' })] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  }

  it.each(['zh', 'en'] as const)('%s 仅经确认才另存不完整备份，恢复前提示且完成后仍显示缺件数', async lang => {
    await render(lang)
    await click(t('settings.exportZip'))
    await click(t('settings.confirmExport'))
    expect(mocks.saveBlob).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      lang === 'zh' ? '缺少 1 个媒体文件' : '1 media files missing')
    await click(t('settings.zipPartialConfirm'))
    expect(mocks.saveBlob).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), 'aiji-export-incomplete.zip')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      lang === 'zh' ? '备份不完整' : 'Partial backup')
    await pick(mocks.saveBlob.mock.calls[0][0])
    expect(mocks.storage.saveEntry).not.toHaveBeenCalled()
    expect(container.querySelector('[role="dialog"] [role="alert"]')?.textContent).toBe(
      t('settings.zipRestoreWarning', { count: 1, entries: 1 }))
    await click(t('settings.zipRestorePartial'))
    expect(mocks.storage.saveEntry).toHaveBeenCalledOnce()
    expect(mocks.rehydrate).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      t('settings.zipRestoreIncomplete', { count: 1, entries: 1, missing: 1 }))
  })

  it('取消和无效文件都不会写数据或提示成功', async () => {
    await render('zh')
    await click(t('settings.exportZip'))
    await click(t('settings.confirmExport'))
    await click(t('common.cancel'))
    expect(mocks.saveBlob).not.toHaveBeenCalled()
    await pick(new Blob(['bad zip']))
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(t('settings.importBackupInvalid'))
    expect(mocks.storage.saveEntry).not.toHaveBeenCalled()
    expect(mocks.rehydrate).not.toHaveBeenCalled()
  })
})
