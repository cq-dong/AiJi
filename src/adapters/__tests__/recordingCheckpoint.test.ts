import { beforeEach, describe, expect, it } from 'vitest'
import { installFakeOpfs } from '@/test/fakeOpfs'
import {
  __resetRecordingCheckpointRuntimeForTests,
  beginRecordingCheckpoint,
  deleteRecordingCheckpoint,
  deleteRecordingCheckpointsForDraft,
  listRecordingCheckpoints,
  readRecordingCheckpointBlob,
  updateRecordingCheckpoint,
  writeRecordingChunk,
} from '@/adapters/recordingCheckpoint'

const baseParts = [{ type: 'text' as const, content: '已有正文', mediaType: 'text' as const }]

function begin(overrides: Partial<Parameters<typeof beginRecordingCheckpoint>[0]> = {}) {
  return beginRecordingCheckpoint({
    sessionId: 'session-1',
    draftId: 'draft-1',
    ownerId: 'owner-a',
    mime: 'audio/webm;codecs=opus',
    baseParts,
    title: '会议记录',
    location: { lat: 31.2, lng: 121.4 },
    ...overrides,
  })
}

beforeEach(() => {
  localStorage.clear()
  __resetRecordingCheckpointRuntimeForTests()
  installFakeOpfs()
})

describe('recording checkpoints', () => {
  it.each([{}, { speakerCount: 2 }, { speakerCount: 100 }])(
    'keeps the meeting hint %j from the first manifest through chunk writes and restart', meeting => {
      expect(begin({ meeting })).toBe(true)
      expect(listRecordingCheckpoints('owner-a', { includeInProcess: true })[0]?.meeting).toEqual(meeting)
      updateRecordingCheckpoint('session-1', { bookmarks: [0], title: '会谈' })
      updateRecordingCheckpoint('session-1', { durationSec: 1, chunkCount: 1 })
      __resetRecordingCheckpointRuntimeForTests()
      expect(listRecordingCheckpoints('owner-b')).toEqual([])
      expect(listRecordingCheckpoints('owner-a')[0]).toMatchObject({ meeting, bookmarks: [0] })
    },
  )

  it('does not promote damaged or legacy manifests to meetings', () => {
    begin()
    __resetRecordingCheckpointRuntimeForTests()
    const key = 'aiji:recording-checkpoint:v1:session-1'
    const manifest = JSON.parse(localStorage.getItem(key)!)
    for (const meeting of [undefined, null, [], true, { speakerCount: '2' }, { speakerCount: 1 },
      { speakerCount: 100.1 }, { speakerCount: 101 }, { turns: [] }]) {
      localStorage.setItem(key, JSON.stringify({ ...manifest, meeting }))
      const [meta] = listRecordingCheckpoints('owner-a')
      expect(meta.ref).toBe('audio-session-1')
      expect(meta.meeting).toBeUndefined()
    }
  })

  it('keeps marks ahead of the latest chunk through transcript updates and persists undo', () => {
    begin()
    updateRecordingCheckpoint('session-1', { bookmarks: [0] })
    updateRecordingCheckpoint('session-1', { finalized: '开场', durationSec: 1, chunkCount: 1 })
    updateRecordingCheckpoint('session-1', { bookmarks: [0, 1] })
    updateRecordingCheckpoint('session-1', { interim: '继续' })
    __resetRecordingCheckpointRuntimeForTests()

    expect(listRecordingCheckpoints('owner-a')[0]).toMatchObject({
      bookmarks: [0, 1], durationSec: 1, finalized: '开场', interim: '继续',
    })
    updateRecordingCheckpoint('session-1', { bookmarks: [] })
    updateRecordingCheckpoint('session-1', { durationSec: 2, chunkCount: 2 })
    expect(listRecordingCheckpoints('owner-a')[0]?.bookmarks).toEqual([])
  })

  it('assembles every committed chunk after the JS process is killed', async () => {
    expect(begin()).toBe(true)
    await writeRecordingChunk('session-1', 0, new Blob(['first-']))
    updateRecordingCheckpoint('session-1', {
      chunkCount: 1,
      durationSec: 1.2,
      finalized: '第一句',
      interim: '第二',
    })
    await writeRecordingChunk('session-1', 1, new Blob(['second']))
    updateRecordingCheckpoint('session-1', { chunkCount: 2, durationSec: 2.3, interim: '' })

    // A live rehydrate sees the in-process session and must leave it alone.
    expect(listRecordingCheckpoints('owner-a')).toEqual([])
    const live = listRecordingCheckpoints('owner-a', { includeInProcess: true })
    expect(live).toHaveLength(1)

    // Clearing only the in-memory set simulates WebView process death.
    __resetRecordingCheckpointRuntimeForTests()
    const recovered = listRecordingCheckpoints('owner-a')
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({
      sessionId: 'session-1',
      draftId: 'draft-1',
      ref: 'audio-session-1',
      chunkCount: 2,
      finalized: '第一句',
      interim: '',
      title: '会议记录',
      baseParts,
    })
    const blob = await readRecordingCheckpointBlob(recovered[0]!)
    expect(blob?.type).toBe('audio/webm;codecs=opus')
    expect(await blob?.text()).toBe('first-second')
  })

  it('never exposes one account recording to another owner', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['private']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1 })
    __resetRecordingCheckpointRuntimeForTests()

    expect(listRecordingCheckpoints('owner-b')).toEqual([])
    expect(listRecordingCheckpoints('owner-a').map((meta) => meta.ref)).toEqual(['audio-session-1'])
  })

  it('recovers only the contiguous chunk prefix if the last OPFS write was cut off', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['a']))
    await writeRecordingChunk('session-1', 1, new Blob(['b']))
    // Manifest claims three chunks but seq=2 never reached disk.
    updateRecordingCheckpoint('session-1', { chunkCount: 3 })

    const meta = listRecordingCheckpoints('owner-a', { includeInProcess: true })[0]!
    const blob = await readRecordingCheckpointBlob(meta)
    expect(await blob?.text()).toBe('ab')
  })

  it('deletes only the requested capture draft checkpoints', async () => {
    begin()
    begin({ sessionId: 'session-2', draftId: 'draft-1', ownerId: 'owner-a' })
    begin({ sessionId: 'session-3', draftId: 'draft-other', ownerId: 'owner-a' })
    begin({ sessionId: 'session-4', draftId: 'draft-1', ownerId: 'owner-b' })
    await writeRecordingChunk('session-1', 0, new Blob(['a']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1 })
    await writeRecordingChunk('session-3', 0, new Blob(['b']))
    updateRecordingCheckpoint('session-3', { chunkCount: 1 })
    await writeRecordingChunk('session-4', 0, new Blob(['c']))
    updateRecordingCheckpoint('session-4', { chunkCount: 1 })

    await deleteRecordingCheckpointsForDraft('draft-1', 'owner-a')

    expect(listRecordingCheckpoints('owner-a', { includeInProcess: true }).map((m) => m.sessionId)).toEqual(['session-3'])
    expect(listRecordingCheckpoints('owner-b', { includeInProcess: true }).map((m) => m.sessionId)).toEqual(['session-4'])
    expect(await readRecordingCheckpointBlob({
      ...listRecordingCheckpoints('owner-a', { includeInProcess: true })[0]!,
    })).not.toBeNull()
  })

  it('removes the manifest and chunk directory on cleanup', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['a']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1 })
    expect(localStorage.getItem('aiji:recording-checkpoint:v1:session-1')).not.toBeNull()

    await deleteRecordingCheckpoint('session-1')

    expect(localStorage.getItem('aiji:recording-checkpoint:v1:session-1')).toBeNull()
    expect(listRecordingCheckpoints('owner-a', { includeInProcess: true })).toEqual([])
  })
})
