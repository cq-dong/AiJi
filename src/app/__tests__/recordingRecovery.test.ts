import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeOpfs } from '@/test/fakeOpfs'
import {
  __resetRecordingCheckpointRuntimeForTests,
  beginRecordingCheckpoint,
  listRecordingCheckpoints,
  updateRecordingCheckpoint,
  writeRecordingChunk,
} from '@/adapters/recordingCheckpoint'
import { recoverInterruptedRecordings, type RecordingRecoveryStorage } from '@/app/recordingRecovery'
import type { Draft, Entry } from '@/domain/types'

function makeStorage(entries: Entry[] = []) {
  const media = new Map<string, Blob>()
  const drafts = new Map<string, Draft>()
  const storage: RecordingRecoveryStorage = {
    saveMedia: vi.fn(async (ref, blob) => { media.set(ref, blob) }),
    getMedia: vi.fn(async (ref) => media.get(ref)),
    listEntries: vi.fn(async () => entries),
    getDraft: vi.fn(async (id) => drafts.get(id)),
    saveDraft: vi.fn(async (draft) => { drafts.set(draft.id, draft) }),
  }
  return { storage, media, drafts }
}

function begin(sessionId = 'session-1', draftId = 'draft-1') {
  return beginRecordingCheckpoint({
    sessionId,
    draftId,
    ownerId: 'owner-a',
    mime: 'audio/webm',
    baseParts: [{ type: 'text', content: '前置正文', mediaType: 'text' }],
    title: '访谈',
    location: { lat: 31.2, lng: 121.4 },
  })
}

beforeEach(() => {
  localStorage.clear()
  __resetRecordingCheckpointRuntimeForTests()
  installFakeOpfs()
})

describe('interrupted recording recovery', () => {
  it('rebuilds a draft, transcript, metadata and playable media after a kill without stopAudio', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['aa']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1, durationSec: 1.1, finalized: '第一句' })
    await writeRecordingChunk('session-1', 1, new Blob(['bb']))
    updateRecordingCheckpoint('session-1', { chunkCount: 2, durationSec: 2.2, interim: '第二句' })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, media, drafts } = makeStorage()

    const recovered = await recoverInterruptedRecordings(storage, 'owner-a')

    expect(recovered).toHaveLength(1)
    expect(drafts.get('draft-1')).toEqual({
      id: 'draft-1',
      parts: [
        { type: 'text', content: '前置正文', mediaType: 'text' },
        {
          type: 'audio',
          ref: 'audio-session-1',
          durationSec: 2,
          transcript: '第一句第二句',
          mime: 'audio/webm',
          mediaType: 'audio',
        },
      ],
      title: '访谈',
      location: { lat: 31.2, lng: 121.4 },
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    })
    expect(await media.get('audio-session-1')?.text()).toBe('aabb')
    expect(listRecordingCheckpoints('owner-a', { includeInProcess: true })).toEqual([])
  })

  it('is idempotent once recovered and does not create a second draft', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['voice']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1, durationSec: 1 })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, drafts } = makeStorage()

    expect(await recoverInterruptedRecordings(storage, 'owner-a')).toHaveLength(1)
    expect(await recoverInterruptedRecordings(storage, 'owner-a')).toEqual([])
    expect(drafts.size).toBe(1)
    expect(storage.saveMedia).toHaveBeenCalledTimes(1)
  })

  it('leaves another account checkpoint untouched until that owner returns', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['private']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1 })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, drafts } = makeStorage()

    expect(await recoverInterruptedRecordings(storage, 'owner-b')).toEqual([])
    expect(drafts.size).toBe(0)
    expect(listRecordingCheckpoints('owner-a')).toHaveLength(1)

    expect(await recoverInterruptedRecordings(storage, 'owner-a')).toHaveLength(1)
    expect(drafts.size).toBe(1)
  })

  it('merges multiple recordings from one capture because the newest snapshot references the earlier audio', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['one']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1, durationSec: 1, finalized: '第一段' })
    beginRecordingCheckpoint({
      sessionId: 'session-2',
      draftId: 'draft-1',
      ownerId: 'owner-a',
      mime: 'audio/webm',
      baseParts: [
        { type: 'text', content: '前置正文', mediaType: 'text' },
        { type: 'audio', ref: 'audio-session-1', durationSec: 1, transcript: '第一段', mime: 'audio/webm', mediaType: 'audio' },
      ],
    })
    await writeRecordingChunk('session-2', 0, new Blob(['two']))
    updateRecordingCheckpoint('session-2', { chunkCount: 1, durationSec: 1, finalized: '第二段' })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, media, drafts } = makeStorage()

    await recoverInterruptedRecordings(storage, 'owner-a')

    const parts = drafts.get('draft-1')!.parts
    expect(parts.filter((part) => part.type === 'audio').map((part) => part.type === 'audio' && part.transcript))
      .toEqual(['第一段', '第二段'])
    expect(await media.get('audio-session-1')?.text()).toBe('one')
    expect(await media.get('audio-session-2')?.text()).toBe('two')
  })

  it('keeps a checkpoint for retry when the draft write fails', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['voice']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1 })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, drafts } = makeStorage()
    vi.mocked(storage.saveDraft).mockRejectedValueOnce(new Error('disk full'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await recoverInterruptedRecordings(storage, 'owner-a')).toEqual([])
    expect(listRecordingCheckpoints('owner-a')).toHaveLength(1)
    expect(drafts.size).toBe(0)

    expect(await recoverInterruptedRecordings(storage, 'owner-a')).toHaveLength(1)
    expect(listRecordingCheckpoints('owner-a')).toEqual([])
    expect(drafts.size).toBe(1)
    log.mockRestore()
  })

  it('recovers live WebSpeech text as a text part when no audio cluster is available', async () => {
    beginRecordingCheckpoint({
      sessionId: 'session-text',
      draftId: 'draft-text',
      ownerId: 'owner-a',
      mime: 'audio/webm',
      baseParts: [],
      finalized: '只有转写文本',
    })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, drafts } = makeStorage()

    await recoverInterruptedRecordings(storage, 'owner-a')

    expect(drafts.get('draft-text')?.parts).toEqual([
      { type: 'text', content: '只有转写文本', mediaType: 'text' },
    ])
    expect(storage.saveMedia).not.toHaveBeenCalled()
  })

  it('does not resurrect a recording already committed as an entry', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['voice']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1 })
    __resetRecordingCheckpointRuntimeForTests()
    const entry: Entry = {
      id: 'entry-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: 'ready',
      parts: [{ type: 'audio', ref: 'audio-session-1', durationSec: 1 }],
    }
    const { storage, drafts } = makeStorage([entry])

    expect(await recoverInterruptedRecordings(storage, 'owner-a')).toEqual([])
    expect(drafts.size).toBe(0)
    expect(listRecordingCheckpoints('owner-a')).toEqual([])
  })
})
