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

it('does not pretend to record when neither recorder nor live transcription is available', async () => {
  vi.stubGlobal('MediaRecorder', undefined)
  vi.stubGlobal('SpeechRecognition', undefined)
  vi.stubGlobal('webkitSpeechRecognition', undefined)
  await expect(webCapture.startAudio({ checkpoint: checkpoint() })).rejects.toThrow('mic-unavailable')
  expect(trackStop).toHaveBeenCalled()
  expect(listRecordingCheckpoints('owner-a')).toHaveLength(0)
})

it('reports transcript-only fallback so the UI does not promise audio bookmarks', async () => {
  vi.stubGlobal('MediaRecorder', undefined)
  vi.stubGlobal('SpeechRecognition', class { start() {} stop() {} })
  const onStarted = vi.fn()
  await webCapture.startAudio({ checkpoint: checkpoint(), onStarted })
  expect(onStarted).toHaveBeenCalledWith(expect.any(Number), false)
  await webCapture.stopAudio()
  expect(listRecordingCheckpoints('owner-a')).toHaveLength(0)
})

it('pause drains a partial cluster and excludes the pause from stored time and speech previews', async () => {
  const clock = vi.spyOn(Date,'now').mockReturnValue(10000)
  const preview = vi.fn()
  const previews: Preview[] = []
  class Preview {
    stop = vi.fn()
    start() { previews.push(this) }
    onresult!: (e: unknown) => void
    say(text: string) {
      this.onresult({resultIndex: 0, results: [{isFinal: true, 0: {transcript: text}}]})
    }
  }
  class Pausable extends FakeMediaRecorder {
    pause() { this.state = 'paused' }
    resume() { this.state = 'recording' }
    requestData() { this.emit('checkpoint|') }
  }
  vi.stubGlobal('SpeechRecognition', Preview)
  vi.stubGlobal('MediaRecorder', Pausable)
  try {
    await webCapture.startAudio({checkpoint: checkpoint(), onFinal: preview})
    const active = FakeMediaRecorder.instances[0]
    expect(webCapture.canPauseAudio?.()).toBe(true)
    previews[0].say('before')
    clock.mockReturnValue(11200)
    expect(webCapture.pauseAudio?.()).toBe(true)
    expect(webCapture.pauseAudio?.()).toBe(false)
    expect(previews[0].stop).toHaveBeenCalledOnce()
    clock.mockReturnValue(71200)
    previews[0].say('private conversation')
    expect(webCapture.resumeAudio?.()).toBe(true)
    expect(webCapture.resumeAudio?.()).toBe(false)
    previews[0].say('late preview')
    previews[1].say('after')
    clock.mockReturnValue(73400)
    active.emit('resumed|')
    expect(webCapture.pauseAudio?.()).toBe(true)
    clock.mockReturnValue(99000)
    const result = await webCapture.stopAudio()
    expect(result.durationSec).toBeCloseTo(3.4)
    expect(await result.blob?.text()).toBe('checkpoint|resumed|checkpoint|')
    expect(preview.mock.calls.map(args => args[0])).toEqual(['before','after'])
    const raw = localStorage.getItem('aiji:recording-checkpoint:v1:capture-session')
    expect(JSON.parse(raw!).durationSec).toBeCloseTo(3.4)
    expect(trackStop).toHaveBeenCalledOnce()
  } finally { clock.mockRestore() }
})
