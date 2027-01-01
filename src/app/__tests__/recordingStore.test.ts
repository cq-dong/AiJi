import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  storage: {
    saveEntry: vi.fn(),
    deleteDraft: vi.fn(),
    saveDraft: vi.fn(),
    saveMedia: vi.fn(),
    getMedia: vi.fn(),
    listEntries: vi.fn(),
    listDrafts: vi.fn(),
    getDraft: vi.fn(),
    getSettings: vi.fn(),
    listCategories: vi.fn(),
    listTags: vi.fn(),
    listAggregates: vi.fn(),
    listReminders: vi.fn(),
    listTrashed: vi.fn(),
    listMemories: vi.fn(),
    getEntryAi: vi.fn(),
    saveSettings: vi.fn(),
    listConversations: vi.fn(),
    purgeExpired: vi.fn(),
  },
  capture: {
    startAudio: vi.fn(),
    stopAudio: vi.fn(),
    canPauseAudio: vi.fn(() => true),
    pauseAudio: vi.fn(() => true),
    resumeAudio: vi.fn(() => true),
    getLocation: vi.fn(),
  },
  recover: vi.fn(),
  deleteCheckpoints: vi.fn(),
  updateCheckpoint: vi.fn(),
}))

vi.mock('@/app/di', () => ({ di: { storage: mocks.storage, capture: mocks.capture } }))
vi.mock('@/app/recordingRecovery', () => ({ recoverInterruptedRecordings: mocks.recover }))
vi.mock('@/adapters/recordingCheckpoint', () => ({
  deleteRecordingCheckpointsForDraft: mocks.deleteCheckpoints,
  updateRecordingCheckpoint: mocks.updateCheckpoint,
}))

import { useUiStore } from '@/app/store'
import { setCurrentOwner } from '@/app/currentOwner'

const initialState = useUiStore.getInitialState()
const processEntry = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  setCurrentOwner('owner-a')
  mocks.storage.saveMedia.mockResolvedValue(undefined)
  mocks.storage.saveDraft.mockResolvedValue(undefined)
  mocks.storage.saveEntry.mockResolvedValue(undefined)
  mocks.storage.deleteDraft.mockResolvedValue(undefined)
  mocks.capture.getLocation.mockResolvedValue(null)
  mocks.recover.mockResolvedValue([])
  mocks.deleteCheckpoints.mockResolvedValue(undefined)
  useUiStore.setState({
    ...initialState,
    entries: [],
    drafts: [],
    capture: { ...initialState.capture },
    processEntry,
  })
})

describe('recording recovery wiring in the capture store', () => {
  it('starts a checkpoint before recording and mirrors live transcript progress', async () => {
    mocks.capture.startAudio.mockImplementation(async (opts: {
      onFinal?: (text: string) => void
      onInterim?: (text: string) => void
    }) => {
      opts.onFinal?.('第一句')
      opts.onInterim?.('第二')
    })

    await useUiStore.getState().startRecording()

    const started = useUiStore.getState()
    const call = mocks.capture.startAudio.mock.calls[0]![0]
    const sessionId = call.checkpoint.sessionId as string
    expect(call.checkpoint).toMatchObject({
      draftId: expect.any(String),
      ownerId: 'owner-a',
      baseParts: [],
      title: undefined,
    })
    expect(started.capture).toMatchObject({
      recording: true,
      checkpointDraftId: call.checkpoint.draftId,
      recordingSessionId: sessionId,
      finalized: '第一句',
      interim: '第二',
    })
    expect(mocks.updateCheckpoint).toHaveBeenCalledWith(sessionId, { finalized: '第一句', interim: '' })
    expect(mocks.updateCheckpoint).toHaveBeenCalledWith(sessionId, { interim: '第二' })
  })

  it('keeps recording state if microphone startup fails before a session exists', async () => {
    mocks.capture.startAudio.mockRejectedValue(new Error('denied'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    await useUiStore.getState().startRecording()

    expect(useUiStore.getState().capture).toMatchObject({ recording: false, micDenied: true })
    expect(useUiStore.getState().capture.checkpointDraftId).toBeUndefined()
    expect(useUiStore.getState().capture.recordingSessionId).toBeUndefined()
    expect(mocks.deleteCheckpoints).not.toHaveBeenCalled()
    log.mockRestore()
  })

  it('updates the checkpoint at stop and persists the final blob before clearing it with a draft', async () => {
    const blob = new Blob(['voice-final'])
    mocks.capture.stopAudio.mockResolvedValue({
      ref: 'audio-session-1',
      durationSec: 4.2,
      blob,
      mime: 'audio/webm',
    })
    useUiStore.setState({
      capture: {
        ...initialState.capture,
        recording: true,
        finalized: '文字',
        title: '标题',
        checkpointDraftId: 'draft-1',
        recordingSessionId: 'session-1',
      },
    })

    await useUiStore.getState().stopRecording()

    expect(mocks.updateCheckpoint).toHaveBeenCalledWith('session-1', expect.objectContaining({
      durationSec: 4.2, finalized: '文字', title: '标题',
    }))
    expect(useUiStore.getState().capture).toMatchObject({
      recording: false,
      checkpointDraftId: 'draft-1',
      recordingSessionId: undefined,
    })
    expect(useUiStore.getState().capture.parts[0]).toMatchObject({
      type: 'audio', ref: 'audio-session-1', transcript: '文字',
    })
    expect(mocks.deleteCheckpoints).not.toHaveBeenCalled()

    await useUiStore.getState().saveDraft()
    await vi.waitFor(() => expect(mocks.storage.saveDraft).toHaveBeenCalled())
    await vi.waitFor(() => expect(mocks.deleteCheckpoints).toHaveBeenCalledWith('draft-1', 'owner-a'))
    expect(mocks.storage.saveMedia).toHaveBeenCalledWith('audio-session-1', blob)
    expect(mocks.deleteCheckpoints.mock.invocationCallOrder[0]!).toBeGreaterThan(
      mocks.storage.saveDraft.mock.invocationCallOrder[0]!,
    )
    expect(useUiStore.getState().capture.checkpointDraftId).toBeUndefined()
  })

  it('retains the recording checkpoint if saving a draft fails', async () => {
    mocks.storage.saveDraft.mockRejectedValueOnce(new Error('disk full'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    useUiStore.setState({
      capture: {
        ...initialState.capture,
        parts: [{ type: 'audio', ref: 'audio-session-1', durationSec: 1 }],
        checkpointDraftId: 'draft-1',
      },
    })

    await useUiStore.getState().saveDraft()
    await vi.waitFor(() => expect(mocks.storage.saveDraft).toHaveBeenCalled())
    await Promise.resolve()

    expect(mocks.deleteCheckpoints).not.toHaveBeenCalled()
    expect(useUiStore.getState().capture.checkpointDraftId).toBe('draft-1')
    log.mockRestore()
  })

  it('cleans the checkpoint only after the entry itself is saved', async () => {
    useUiStore.setState({
      capture: {
        ...initialState.capture,
        parts: [{ type: 'text', content: '已录完', mediaType: 'text' }],
        checkpointDraftId: 'draft-1',
      },
    })

    await useUiStore.getState().finishSave()

    expect(mocks.storage.saveEntry).toHaveBeenCalledTimes(1)
    expect(mocks.deleteCheckpoints).toHaveBeenCalledWith('draft-1', 'owner-a')
    expect(mocks.deleteCheckpoints.mock.invocationCallOrder[0]!).toBeGreaterThan(
      mocks.storage.saveEntry.mock.invocationCallOrder[0]!,
    )
    expect(processEntry).toHaveBeenCalled()
  })

  it('does not clean the checkpoint when entry persistence fails', async () => {
    mocks.storage.saveEntry.mockRejectedValueOnce(new Error('indexeddb failed'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    useUiStore.setState({
      capture: {
        ...initialState.capture,
        parts: [{ type: 'text', content: '已录完', mediaType: 'text' }],
        checkpointDraftId: 'draft-1',
      },
    })

    await useUiStore.getState().finishSave()

    expect(mocks.deleteCheckpoints).not.toHaveBeenCalled()
    log.mockRestore()
  })

  it('runs recovery for the active owner before loading drafts during hydration', async () => {
    mocks.storage.purgeExpired.mockResolvedValue(0)
    mocks.storage.listEntries.mockResolvedValue([])
    mocks.storage.getSettings.mockResolvedValue(initialState.settings)
    mocks.storage.listCategories.mockResolvedValue([])
    mocks.storage.listTags.mockResolvedValue([])
    mocks.storage.listAggregates.mockResolvedValue([])
    mocks.storage.listReminders.mockResolvedValue([])
    mocks.storage.listDrafts.mockResolvedValue([])
    mocks.storage.listTrashed.mockResolvedValue([])
    mocks.storage.listMemories.mockResolvedValue([])
    mocks.storage.listConversations.mockResolvedValue([])
    mocks.storage.saveSettings.mockResolvedValue(undefined)
    mocks.storage.getEntryAi.mockResolvedValue(undefined)

    await useUiStore.getState().hydrate()

    expect(mocks.recover).toHaveBeenCalledWith(mocks.storage, 'owner-a')
    expect(mocks.recover.mock.invocationCallOrder[0]!).toBeLessThan(
      mocks.storage.listDrafts.mock.invocationCallOrder[0]!,
    )
  })
})

it('marks distinct real-time seconds, checkpoints undo and preserves the last partial second', async () => {
  const get = useUiStore.getState
  mocks.capture.startAudio.mockResolvedValue(undefined)
  mocks.capture.stopAudio.mockResolvedValue({ ref: 'clip-a', blob: new Blob(['a']), mime: 'audio/webm', durationSec: 9.3 })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(15000)
  try {
    await get().startRecording()
    get().markRecording()
    clock.mockReturnValue(20000)
    get().markRecording()
    get().markRecording()
    expect(get().capture.recordingBookmarks).toEqual([0, 5])
    get().undoRecordingMark()
    expect(mocks.updateCheckpoint).toHaveBeenLastCalledWith(get().capture.recordingSessionId, { bookmarks: [0] })
    clock.mockReturnValue(24200)
    get().markRecording()
    await get().stopRecording()
    expect(get().capture.parts.at(-1)).toMatchObject({ type: 'audio', bookmarks: [0, 9], durationSec: 10 })
    get().markRecording()
    expect(get().capture.recordingBookmarks).toBeUndefined()
  } finally {
    clock.mockRestore()
  }
})

it('never marks a voice-only transcript as a playable clip', async () => {
  mocks.capture.startAudio.mockImplementationOnce(async opts => {
    opts.onStarted(Date.now(), false)
    opts.onFinal('只转文字')
  })
  mocks.capture.stopAudio.mockResolvedValueOnce({ ref: 'empty', durationSec: 4 })
  await useUiStore.getState().startRecording()
  useUiStore.getState().markRecording()
  expect(useUiStore.getState().capture.recordingBookmarks).toEqual([])
  await useUiStore.getState().stopRecording()
  expect(useUiStore.getState().capture.parts.at(-1)).toMatchObject({ type: 'text', content: '只转文字' })
})

it('暂停期间书签和时间冻结，续录后书签相对于实际音频，暂停中也可以停止', async () => {
  const get = useUiStore.getState
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10000)
  try {
    mocks.capture.startAudio.mockImplementationOnce(async opts => {
      opts.onStarted(10000, true)
      opts.onInterim('刚才的想法')
    })
    mocks.capture.stopAudio.mockResolvedValueOnce({ref:'clip', durationSec:4, mime:'audio/webm',blob:new Blob(['audio'])})
    await get().startRecording()
    expect(get().capture.canPauseRecording).toBe(true)
    clock.mockReturnValue(11200)
    get().markRecording()
    expect(get().pauseRecording()).toBe(true)
    expect(get().pauseRecording()).toBe(false)
    expect(get().capture.recordingPausedAt).toBe(11200)
    clock.mockReturnValue(41200)
    get().markRecording()
    expect(get().capture.recordingBookmarks).toEqual([1])
    expect(get().resumeRecording()).toBe(true)
    expect(get().capture.recordingStartedAt).toBe(40000)
    clock.mockReturnValue(43500)
    get().markRecording()
    expect(get().capture.recordingBookmarks).toEqual([1,3])
    mocks.capture.pauseAudio.mockReturnValueOnce(false)
    expect(get().pauseRecording()).toBe(false)
    expect(get().capture.recordingPausedAt).toBeUndefined()
    expect(get().pauseRecording()).toBe(true)
    await get().stopRecording()
    expect(get().capture.recordingPausedAt).toBeUndefined()
    expect(get().capture.parts.at(-1)).toMatchObject({bookmarks:[1,3], durationSec:4,transcript:'刚才的想法'})
  } finally { clock.mockRestore() }
})
