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
  it('recovers each pending meeting with its own hint, even when the next snapshot lacks it', async () => {
    const options = { draftId: 'draft-1', ownerId: 'owner-a', mime: 'audio/webm' }
    beginRecordingCheckpoint({ ...options, sessionId: 'a', baseParts: [], meeting: { speakerCount: 4 } })
    await writeRecordingChunk('a', 0, new Blob(['first']))
    updateRecordingCheckpoint('a', { chunkCount: 2, durationSec: 2, bookmarks: [0, 1] })
    beginRecordingCheckpoint({
      ...options, sessionId: 'b', meeting: {},
      baseParts: [{ type: 'audio', ref: 'audio-a', durationSec: 2 }],
    })
    await writeRecordingChunk('b', 0, new Blob(['second']))
    updateRecordingCheckpoint('b', { chunkCount: 1, durationSec: 1 })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, drafts } = makeStorage()

    await recoverInterruptedRecordings(storage, 'owner-a')
    expect(drafts.get('draft-1')?.parts).toMatchObject([
      { ref: 'audio-a', durationSec: 1, bookmarks: [0], meeting: { speakerCount: 4 } },
      { ref: 'audio-b', durationSec: 1, meeting: {} },
    ])
  })

  it('validates existing meeting results against the recovered prefix without losing transcripts', async () => {
    const options = { draftId: 'draft-1', ownerId: 'owner-a', mime: 'audio/webm' }
    const turn = { speaker: 1, startMs: 0, endMs: 3001, text: '保留' }
    const meeting = { turns: [turn], names: { 1: ' 小林 ', 2: '未知' } }
    const audio = { type: 'audio' as const, durationSec: 5, transcript: '原文' }
    beginRecordingCheckpoint({ ...options, sessionId: 'a', baseParts: [], meeting: {} })
    await writeRecordingChunk('a', 0, new Blob(['prefix']))
    updateRecordingCheckpoint('a', { chunkCount: 5, durationSec: 5, finalized: '旧预览' })
    beginRecordingCheckpoint({
      ...options, sessionId: 'b', baseParts: [
        { ...audio, ref: 'audio-a', meeting },
        { ...audio, ref: 'resumed', meeting },
        { type: 'text', content: '备注', meeting } as Entry['parts'][number],
      ],
    })
    await writeRecordingChunk('b', 0, new Blob(['ordinary']))
    updateRecordingCheckpoint('b', { chunkCount: 1, durationSec: 1 })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage } = makeStorage()
    const [draft] = await recoverInterruptedRecordings(storage, 'owner-a')
    expect(draft.parts[0]).toMatchObject({ ref: 'audio-a', transcript: '原文', durationSec: 1 })
    expect(draft.parts[0]).not.toHaveProperty('meeting')
    expect(draft.parts[1]).toEqual({ ...audio, ref: 'resumed', meeting: { turns: [turn], names: { 1: '小林' } } })
    expect(draft.parts[2]).toEqual({ type: 'text', content: '备注' })
    expect(draft.parts[3]).not.toHaveProperty('meeting')
  })

  it('keeps the last fractional second and drops marks outside the recorded duration', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['a']))
    await writeRecordingChunk('session-1', 1, new Blob(['b']))
    updateRecordingCheckpoint('session-1', { bookmarks: [1, 0, 1, -1, 0.5, 2] })
    updateRecordingCheckpoint('session-1', { chunkCount: 2, durationSec: 1.2, finalized: '录音' })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage } = makeStorage()

    const [draft] = await recoverInterruptedRecordings(storage, 'owner-a')
    expect(draft.parts[1]).toMatchObject({ type: 'audio', durationSec: 2, bookmarks: [0, 1], transcript: '录音' })
  })

  it('bounds each clip by its own contiguous prefix, including a longer base snapshot', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['first']))
    await writeRecordingChunk('session-1', 2, new Blob(['orphan']))
    updateRecordingCheckpoint('session-1', { chunkCount: 3, durationSec: 3, bookmarks: [0, 1, 2] })
    beginRecordingCheckpoint({
      sessionId: 'session-2', draftId: 'draft-1', ownerId: 'owner-a', mime: 'audio/webm',
      baseParts: [{
        type: 'audio', ref: 'audio-session-1', durationSec: 3, transcript: '第一段', bookmarks: [0, 1, 2],
      }],
    })
    await writeRecordingChunk('session-2', 0, new Blob(['second']))
    await writeRecordingChunk('session-2', 1, new Blob(['-end']))
    updateRecordingCheckpoint('session-2', {
      chunkCount: 3, durationSec: 3, bookmarks: [1, 2], finalized: '第二', interim: '段',
    })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, media } = makeStorage()

    const [draft] = await recoverInterruptedRecordings(storage, 'owner-a')
    expect(draft.parts).toMatchObject([
      { ref: 'audio-session-1', durationSec: 1, bookmarks: [0], transcript: '第一段' },
      { ref: 'audio-session-2', durationSec: 2, bookmarks: [1], transcript: '第二段' },
    ])
    expect(await media.get('audio-session-1')?.text()).toBe('first')
    expect(await media.get('audio-session-2')?.text()).toBe('second-end')
  })

  it.each([0, 1])('prefers a saved original to %i surviving chunks or text alone', async count => {
    begin()
    if (count) await writeRecordingChunk('session-1', 0, new Blob(['a']))
    updateRecordingCheckpoint('session-1', { chunkCount: 2, durationSec: 2, bookmarks: [1], finalized: '原文' })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage, media } = makeStorage()
    media.set('audio-session-1', new Blob(['ab']))

    const [draft] = await recoverInterruptedRecordings(storage, 'owner-a')
    expect(draft.parts[1]).toMatchObject({ type: 'audio', durationSec: 2, bookmarks: [1], transcript: '原文' })
    expect(await media.get('audio-session-1')?.text()).toBe('ab')
    expect(storage.saveMedia).not.toHaveBeenCalled()
  })

  it('does not extend the last durable chunk when stop reports a later time after a write failure', async () => {
    begin()
    await writeRecordingChunk('session-1', 0, new Blob(['first']))
    updateRecordingCheckpoint('session-1', { chunkCount: 1, durationSec: 1 })
    updateRecordingCheckpoint('session-1', { bookmarks: [0, 1, 3] })
    updateRecordingCheckpoint('session-1', { chunkCount: 1, durationSec: 4, finalized: '全部转写' })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage } = makeStorage()

    const [draft] = await recoverInterruptedRecordings(storage, 'owner-a')
    expect(draft.parts[1]).toMatchObject({ durationSec: 1, bookmarks: [0], transcript: '全部转写' })
  })

  it('validates marks in a resumed draft with no matching checkpoint for its earlier clip', async () => {
    const previous = { type: 'audio' as const, ref: 'old.opus', durationSec: 2, transcript: '之前的录音' }
    beginRecordingCheckpoint({
      sessionId: 'session-2', draftId: 'draft-1', ownerId: 'owner-a', mime: 'audio/webm',
      baseParts: [{ ...previous, bookmarks: [2, 0, 0, -1] }],
      interim: '新内容', bookmarks: [0],
    })
    __resetRecordingCheckpointRuntimeForTests()
    const { storage } = makeStorage()

    const [draft] = await recoverInterruptedRecordings(storage, 'owner-a')
    expect(draft.parts).toEqual([
      { ...previous, bookmarks: [0] },
      { type: 'text', content: '新内容', mediaType: 'text' },
    ])
  })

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

it.each([undefined, 'source-note'])('resumes the exact review link present when recording started (%s)', async reflectionOf => {
  const { storage, drafts } = makeStorage()
  drafts.set('d', { id: 'd', ownerId: 'owner-a', reflectionOf: 'old-link', parts: [],
    createdAt: '2026-06-01T00:00:00Z', updatedAt: '2026-06-01T00:00:00Z' })
  beginRecordingCheckpoint({ sessionId: 's', draftId: 'd', ownerId: 'owner-a', mime: 'audio/webm', baseParts: [], reflectionOf })
  await writeRecordingChunk('s', 0, new Blob(['voice']))
  updateRecordingCheckpoint('s', { chunkCount: 1, durationSec: 2 })
  __resetRecordingCheckpointRuntimeForTests()
  const [restored] = await recoverInterruptedRecordings(storage, 'owner-a')
  expect(restored.reflectionOf).toBe(reflectionOf)
})
