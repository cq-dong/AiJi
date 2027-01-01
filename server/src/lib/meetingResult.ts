export interface MeetingTurn {
  speaker: number
  startMs: number
  endMs: number
  text: string
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('MEETING_INVALID_RESULT')
  return value as Record<string, unknown>
}

function nonnegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function normalizeMeeting(value: unknown, signal: AbortSignal): MeetingTurn[] {
  signal.throwIfAborted()
  const { transcripts, properties } = record(value)
  if (properties !== undefined) {
    const { channels, original_duration_in_milliseconds: duration } = record(properties)
    if (channels !== undefined && (!Array.isArray(channels) || channels.length !== 1 || channels[0] !== 0)) {
      throw new Error('MEETING_INVALID_RESULT')
    }
    if (duration !== undefined && (!nonnegativeInt(duration) || duration > 3_602_000)) {
      throw new Error('MEETING_INVALID_RESULT')
    }
  }
  if (!Array.isArray(transcripts) || transcripts.length !== 1) throw new Error('MEETING_INVALID_RESULT')
  const { channel_id: channel, sentences, text: transcriptText } = record(transcripts[0])
  if ((channel !== undefined && channel !== 0) || !Array.isArray(sentences)) throw new Error('MEETING_INVALID_RESULT')

  const turns: MeetingTurn[] = []
  let total = 0
  for (const sentence of sentences) {
    signal.throwIfAborted()
    const { speaker_id: id, begin_time: startMs, end_time: endMs, text: raw } = record(sentence)
    if (typeof raw !== 'string') throw new Error('MEETING_INVALID_RESULT')
    const text = raw.trim()
    if (!text) continue
    // Every nonempty sentence must have an explicit speaker and valid timestamps.
    if (!nonnegativeInt(id) || !nonnegativeInt(startMs) || !nonnegativeInt(endMs)
      || endMs <= startMs || endMs > 3_602_000) {
      throw new Error('MEETING_INVALID_RESULT')
    }
    total += text.length
    if (text.length > 4096 || total > 160_000 || turns.length >= 6000) throw new Error('MEETING_RESULT_TOO_LARGE')
    turns.push({ speaker: id, startMs, endMs, text })
  }
  if (!turns.length) {
    if (typeof transcriptText === 'string' && transcriptText.trim()) throw new Error('MEETING_INVALID_RESULT')
    throw new Error('MEETING_NO_SPEAKERS')
  }

  // Stable chronological order, including overlapping speech. Provider IDs can start at zero or be sparse.
  turns.sort((a, b) => a.startMs - b.startMs)
  const speakers = new Map<number, number>()
  for (const turn of turns) {
    const id = turn.speaker
    if (!speakers.has(id)) {
      if (speakers.size === 100) throw new Error('MEETING_TOO_MANY_SPEAKERS')
      speakers.set(id, speakers.size + 1)
    }
    turn.speaker = speakers.get(id)!
  }
  return turns
}
