import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({
  saveEntry: vi.fn(),
  deleteDraft: vi.fn(),
  saveDraft: vi.fn(),
  saveMedia: vi.fn(),
  listDrafts: vi.fn(),
  getDraft: vi.fn(),
}))
const device = vi.hoisted(() => ({ stopAudio: vi.fn() }))
vi.mock('@/app/di', () => ({ di: { storage, capture: device } }))

import { useUiStore } from '@/app/store'
import { setCurrentOwner } from '@/app/currentOwner'

const initialState = useUiStore.getInitialState()
const processEntry = vi.fn()
const parts = [{ type: 'text' as const, content: '核对下一轮实验参数' }]

beforeEach(() => {
  vi.resetAllMocks()
  setCurrentOwner('capture-user')
  useUiStore.setState({
    ...initialState,
    entries: [],
    drafts: [],
    capture: { ...initialState.capture, parts, title: '  实验记录  ', resumedDraftId: 'draft-1' },
    processEntry,
  })
})

describe('capture persistence', () => {
  it('keeps the capture and existing draft after a failed write, then saves the title on retry', async () => {
    storage.saveEntry.mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce(undefined)
    storage.deleteDraft.mockResolvedValue(undefined)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await useUiStore.getState().finishSave()).toBe(false)
      const state = useUiStore.getState()
      expect(state.capture).toMatchObject({ saving: false, parts, resumedDraftId: 'draft-1' })
      expect(state.entries).toEqual([])
      expect(state.justSaved).toBe(false)
      expect(storage.deleteDraft).not.toHaveBeenCalled()
      expect(processEntry).not.toHaveBeenCalled()

      expect(await state.finishSave()).toBe(true)
      expect(storage.saveEntry).toHaveBeenLastCalledWith(expect.objectContaining({ title: '实验记录', parts }))
      expect(storage.deleteDraft).toHaveBeenCalledWith('draft-1')
      expect(useUiStore.getState().entries[0]?.title).toBe('实验记录')
      expect(processEntry).toHaveBeenCalledWith(useUiStore.getState().entries[0]?.id, true)
    } finally {
      log.mockRestore()
    }
  })

  it('prevents a second submission while the first local write is pending', async () => {
    let complete!: () => void
    storage.saveEntry.mockReturnValue(new Promise<void>((resolve) => { complete = resolve }))
    storage.deleteDraft.mockResolvedValue(undefined)
    const first = useUiStore.getState().finishSave()

    expect(useUiStore.getState().capture.saving).toBe(true)
    expect(useUiStore.getState().entries).toEqual([])
    expect(await useUiStore.getState().finishSave()).toBe(false)
    complete()
    expect(await first).toBe(true)
    expect(storage.saveEntry).toHaveBeenCalledTimes(1)
  })

  it('preserves a part added while an earlier snapshot is being written', async () => {
    let complete!: () => void
    storage.saveEntry.mockReturnValue(new Promise<void>((resolve) => { complete = resolve }))
    storage.deleteDraft.mockResolvedValue(undefined)
    const saved = useUiStore.getState().finishSave()
    const latePart = { type: 'audio' as const, ref: 'audio-late', durationSec: 3 }
    useUiStore.getState().addPart(latePart)
    complete()

    expect(await saved).toBe(true)
    expect(useUiStore.getState().entries[0]?.parts).toEqual(parts)
    expect(useUiStore.getState().capture.parts).toEqual([latePart])
  })

  it('does not acknowledge a draft before its write succeeds', async () => {
    storage.saveDraft.mockRejectedValueOnce(new Error('write failed')).mockResolvedValueOnce(undefined)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await useUiStore.getState().saveDraft()).toBe(false)
      expect(useUiStore.getState().drafts).toEqual([])
      expect(useUiStore.getState().capture.parts).toEqual(parts)
      expect(await useUiStore.getState().saveDraft()).toBe(true)
      expect(useUiStore.getState().drafts[0]?.id).toBe('draft-1')
    } finally {
      log.mockRestore()
    }
  })
})

describe('capture races', () => {
  const draft = (id: string) => ({ id, parts: [{ type: 'text', content: id }], createdAt: '', updatedAt: '' })

  it('does not replace new input when a slow automatic draft restore finishes', async () => {
    let resolve!: (drafts: ReturnType<typeof draft>[]) => void
    storage.listDrafts.mockReturnValue(new Promise((done) => { resolve = done }))
    useUiStore.setState({ capture: initialState.capture })
    const restoring = useUiStore.getState().loadDraft()
    useUiStore.getState().addPart(parts[0])
    resolve([draft('old')])
    await restoring
    expect(useUiStore.getState().capture.parts).toEqual(parts)
  })

  it('keeps the latest of two overlapping explicit draft selections', async () => {
    let resolve!: (value: ReturnType<typeof draft>) => void
    storage.getDraft.mockReturnValueOnce(new Promise((done) => { resolve = done })).mockResolvedValueOnce(draft('second'))
    const first = useUiStore.getState().loadDraft('first')
    await useUiStore.getState().loadDraft('second')
    resolve(draft('first'))
    await first
    expect(useUiStore.getState().capture.resumedDraftId).toBe('second')
  })

  it('stops the device once and adds one part on concurrent stops', async () => {
    let resolve!: (value: { ref: string; durationSec: number; blob: Blob }) => void
    device.stopAudio.mockReturnValue(new Promise((done) => { resolve = done }))
    storage.saveMedia.mockResolvedValue(undefined)
    useUiStore.setState({ capture: { ...initialState.capture, recording: true } })
    const first = useUiStore.getState().stopRecording()
    const second = useUiStore.getState().stopRecording()
    resolve({ ref: 'voice', durationSec: 2, blob: new Blob(['voice']) })
    await Promise.all([first, second])
    expect(device.stopAudio).toHaveBeenCalledTimes(1)
    expect(useUiStore.getState().capture.parts).toHaveLength(1)
  })

  it('keeps the transcript as text if the device cannot return a playable recording', async () => {
    device.stopAudio.mockResolvedValue({ ref: 'invalid', durationSec: 0 })
    useUiStore.setState({ capture: { ...initialState.capture, recording: true, finalized: '转写已完成' } })
    await useUiStore.getState().stopRecording()
    expect(useUiStore.getState().capture.parts).toEqual([{ type: 'text', content: '转写已完成', mediaType: 'text' }])
  })

  it('does not commit a previous account capture after waiting for its media', async () => {
    let ready!: () => void
    storage.saveMedia.mockReturnValue(new Promise<void>((resolve) => { ready = resolve }))
    storage.saveEntry.mockResolvedValue(undefined)
    storage.deleteDraft.mockResolvedValue(undefined)
    const media = { type: 'audio' as const, ref: 'old-account-voice', durationSec: 3 }
    useUiStore.getState().addPart(media, new Blob(['private']))
    const saving = useUiStore.getState().finishSave()
    setCurrentOwner('next-account')
    expect(useUiStore.getState().capture.parts).toEqual([])
    ready()
    expect(await saving).toBe(false)
    expect(storage.saveEntry).not.toHaveBeenCalled()
    expect(storage.deleteDraft).not.toHaveBeenCalled()
    setCurrentOwner('capture-user')
    expect(useUiStore.getState().capture.parts).toContain(media)
  })

  it('retains failed media for retry and commits its entry only after the blob is saved', async () => {
    const blob = new Blob(['voice'])
    const media = { type: 'audio' as const, ref: 'new-voice', durationSec: 3 }
    storage.saveMedia.mockRejectedValueOnce(new Error('disk full')).mockResolvedValueOnce(undefined)
    storage.saveEntry.mockResolvedValue(undefined)
    storage.deleteDraft.mockResolvedValue(undefined)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      useUiStore.getState().addPart(media, blob)
      expect(await useUiStore.getState().finishSave()).toBe(false)
      expect(storage.saveEntry).not.toHaveBeenCalled()
      expect(useUiStore.getState().capture.parts).toContain(media)
      expect(await useUiStore.getState().finishSave()).toBe(true)
      expect(storage.saveMedia.mock.calls).toEqual([[media.ref, blob], [media.ref, blob]])
      expect(storage.saveMedia.mock.invocationCallOrder[1]).toBeLessThan(storage.saveEntry.mock.invocationCallOrder[0])
    } finally {
      log.mockRestore()
    }
  })
})

it('a caption edit preserves an unsaved photo even when its first local write failed',async()=>{
  storage.saveMedia.mockRejectedValueOnce(Error('no space')).mockResolvedValueOnce(undefined)
  const photo={type:'video' as const,ref:'image',mediaType:'image' as const,durationSec:0}
  const blob=new Blob(['test'])
  const state=useUiStore.getState()
  state.addPart(photo,blob)
  await new Promise(resolve=>setTimeout(resolve,0))
  state.setCaptureParts([{...photo,caption:'火烧云'},...parts])
  expect(await state.finishSave()).toBe(true)
  expect(storage.saveMedia).toHaveBeenCalledTimes(2)
  expect(storage.saveMedia).toHaveBeenLastCalledWith('image',blob)
  expect(storage.saveEntry).toHaveBeenCalledWith(expect.objectContaining({parts:[{...photo,caption:'火烧云'},...parts]}))
})
