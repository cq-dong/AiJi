import { describe, expect, it } from 'vitest'
import { normalizeMeeting } from './meetingResult.js'

const sentence = { speaker_id: 0, begin_time: 0, end_time: 1, text: '甲' }
const normalize = (sentences: unknown[]) => normalizeMeeting(
  { transcripts: [{ channel_id: 0, sentences }] }, new AbortController().signal,
)

describe('meeting result contract', () => {
  it('assigns consecutive numbers in stable time order and keeps zero, sparse IDs and overlaps', () => {
    expect(normalize([
      { ...sentence, speaker_id: 900, begin_time: 2, end_time: 3_602_000, text: ' 后 ' },
      { ...sentence, speaker_id: 900, end_time: 100 },
      { ...sentence, text: '乙' },
      { text: '  ' },
      { ...sentence, begin_time: 1, end_time: 4, text: '丙' },
    ])).toEqual([
      { speaker: 1, startMs: 0, endMs: 100, text: '甲' },
      { speaker: 2, startMs: 0, endMs: 1, text: '乙' },
      { speaker: 2, startMs: 1, endMs: 4, text: '丙' },
      { speaker: 1, startMs: 2, endMs: 3_602_000, text: '后' },
    ])
  })

  it.each([
    { speaker_id: null }, { speaker_id: undefined }, { speaker_id: -1 }, { speaker_id: 0.5 },
    { speaker_id: 'unknown' }, { speaker_id: false }, { text: null }, { text: undefined },
    { begin_time: -1 }, { begin_time: 0.3 }, { begin_time: '0' }, { begin_time: 1 },
    { end_time: 0 }, { end_time: 0.5 }, { end_time: 3_602_001 }, { end_time: NaN },
  ])('rejects the whole transcript for a malformed nonempty sentence %j', (change) => {
    expect(() => normalize([sentence, { ...sentence, ...change }, sentence])).toThrow('MEETING_INVALID_RESULT')
  })

  it('rejects unlabeled speech even when every label is missing, and never fabricates a turn', () => {
    expect(() => normalize([{ text: '不能漏掉这句', begin_time: 0, end_time: 3 }])).toThrow('MEETING_INVALID_RESULT')
    const onlyText = { transcripts: [{ text: '只有全文，没有分句', sentences: [] }] }
    expect(() => normalizeMeeting(onlyText, new AbortController().signal)).toThrow('MEETING_INVALID_RESULT')
    expect(() => normalize([])).toThrow('MEETING_NO_SPEAKERS')
    expect(() => normalize([{ text: '\n ' }])).toThrow('MEETING_NO_SPEAKERS')
  })

  it('rejects a second channel, stray transcript or overlong recording', () => {
    const transcript = { channel_id: 0, sentences: [sentence] }
    for (const data of [
      { transcripts: [{ ...transcript, channel_id: 1 }] }, { transcripts: [transcript, transcript] },
      { transcripts: [transcript], properties: { channels: [0, 1] } },
      { transcripts: [transcript], properties: { original_duration_in_milliseconds: 3_602_001 } },
    ]) expect(() => normalizeMeeting(data, new AbortController().signal)).toThrow('MEETING_INVALID_RESULT')
  })

  it('accepts exactly 100 speakers and 6000 turns, rejecting overflow without truncation', () => {
    const many = Array.from({ length: 6000 }, (_, index) => ({ ...sentence, speaker_id: index % 100 }))
    const result = normalize(many)
    expect(result).toHaveLength(6000)
    expect(result.at(-1)?.speaker).toBe(100)
    expect(() => normalize([...many, sentence])).toThrow('MEETING_RESULT_TOO_LARGE')
    expect(() => normalize([...many.slice(0, 100), { ...sentence, speaker_id: 200 }])).toThrow('MEETING_TOO_MANY_SPEAKERS')
  })

  it('enforces both individual and total text limits, including exact boundaries', () => {
    const full = { ...sentence, text: '文'.repeat(4096) }
    const many = [...Array(39).fill(full), { ...sentence, text: '文'.repeat(256) }]
    expect(normalize(many)).toHaveLength(40)
    expect(() => normalize([...many, sentence])).toThrow('MEETING_RESULT_TOO_LARGE')
    expect(() => normalize([{ ...full, text: full.text + '文' }])).toThrow('MEETING_RESULT_TOO_LARGE')
  })
})
