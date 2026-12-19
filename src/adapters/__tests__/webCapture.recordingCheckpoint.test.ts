import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeOpfs } from '@/test/fakeOpfs'
import {
  __resetRecordingCheckpointRuntimeForTests,
  listRecordingCheckpoints,
} from '@/adapters/recordingCheckpoint'
import { webCapture } from '@/adapters/webCapture'
import { recoverInterruptedRecordings, type RecordingRecoveryStorage } from '@/app/recordingRecovery'
import type { Draft, Entry } from '@/domain/types'

let recorder: FakeMediaRecorder | undefined
const trackStop = vi.fn()

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = []
  static isTypeSupported() { return true }
  state = 'inactive'
  mimeType = 'audio/webm;codecs=opus'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  timeslice = 0
  constructor() {
    FakeMediaRecorder.instances.push(this)
  }
  start(timeslice: number) {
    this.state = 'recording'
    this.timeslice = timeslice
  }
  stop() {
    this.state = 'inactive'
    queueMicrotask(() => this.onstop?.())
  }
  emit(text: string) {
    this.ondataavailable?.({ data: new Blob([text]) })
  }
}

function checkpoint() {
  return {
    sessionId: 'capture-session',
    draftId: 'draft-capture',
    ownerId: 'owner-a',
    baseParts: [{ type: 'text' as const, content: '正文', mediaType: 'text' as const }],
    title: '会议',
  }
}

async function waitForChunkCount(count: number) {
  await vi.waitFor(() => {
    const raw = localStorage.getItem('aiji:recording-checkpoint:v1:capture-session')
    expect(raw).not.toBeNull()
    expect(JSON.parse(raw!).chunkCount).toBe(count)
  })
}

beforeEach(() => {
  localStorage.clear()
  FakeMediaRecorder.instances = []
  __resetRecordingCheckpointRuntimeForTests()
  installFakeOpfs()
  trackStop.mockReset()
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({
        getTracks: () => [{ stop: trackStop }],
      })),
    },
  })
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
})

afterEach(() => {
  recorder = undefined
  vi.unstubAllGlobals()
})

describe('webCapture durable recording checkpoints', () => {
  it('writes MediaRecorder clusters to OPFS while recording before any stop event', async () => {
    await webCapture.startAudio({ checkpoint: checkpoint() })
    recorder = FakeMediaRecorder.instances[0]
    expect(recorder?.timeslice).toBe(1000)
    recorder!.emit('cluster-1|')
    recorder!.emit('cluster-2')
    await waitForChunkCount(2)

    // Process kill: only module memory disappears; the durable manifest remains.
    __resetRecordingCheckpointRuntimeForTests()
    const media = new Map<string, Blob>()
    const drafts = new Map<string, Draft>()
    const storage: RecordingRecoveryStorage = {
      saveMedia: vi.fn(async (ref, blob) => { media.set(ref, blob) }),
      getMedia: vi.fn(async (ref) => media.get(ref)),
      listEntries: vi.fn(async () => [] as Entry[]),
      getDraft: vi.fn(async (id) => drafts.get(id)),
      saveDraft: vi.fn(async (draft) => { drafts.set(draft.id, draft) }),
    }

    await recoverInterruptedRecordings(storage, 'owner-a')

    expect(await media.get('audio-capture-session')?.text()).toBe('cluster-1|cluster-2')
    expect(drafts.get('draft-capture')?.parts[0]).toEqual({ type: 'text', content: '正文', mediaType: 'text' })
    expect(drafts.get('draft-capture')?.parts[1]).toMatchObject({
      type: 'audio',
      ref: 'audio-capture-session',
      mime: 'audio/webm;codecs=opus',
      mediaType: 'audio',
    })
    await webCapture.stopAudio()
    expect(trackStop).toHaveBeenCalled()
  })

  it('keeps the checkpoint after stopAudio so a kill before committing a draft is still recoverable', async () => {
    await webCapture.startAudio({ checkpoint: checkpoint() })
    recorder = FakeMediaRecorder.instances[0]
    recorder!.emit('one|')
    recorder!.emit('two')
    const result = await webCapture.stopAudio()

    expect(result.ref).toBe('audio-capture-session')
    expect(await result.blob?.text()).toBe('one|two')
    __resetRecordingCheckpointRuntimeForTests()
    const remaining = listRecordingCheckpoints('owner-a')
    expect(remaining).toHaveLength(1)
    expect(remaining[0]).toMatchObject({
      ref: 'audio-capture-session',
      chunkCount: 2,
    })
    expect(remaining[0]!.durationSec).toBeGreaterThan(0)
  })
})
