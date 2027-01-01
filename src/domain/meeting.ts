import type { AudioPart, EntryPart, MeetingInfo, MeetingTurn } from './types'

export const MAX_MEETING_SECONDS = 3600
const MAX_MEETING_SPEAKERS = 100

// Local edit command only. Stored turns always use real, 1-based speaker IDs.
export const NEW_MEETING_SPEAKER = -1

export function nextMeetingSpeaker(speakers: readonly number[]): number | undefined {
  const used = new Set(speakers)
  for (let id = 1; id <= MAX_MEETING_SPEAKERS; id++) {
    if (!used.has(id)) return id
  }
}

export function isPendingMeeting(part: EntryPart): part is AudioPart & { meeting: MeetingInfo } {
  return part.type === 'audio' && !!part.meeting && !part.meeting.turns?.length
}

export function cleanSpeakerName(value: string) {
  return Array.from(value.replace(/[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]+/gu, ' ').trim()).slice(0, 24).join('')
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// Invalid results must never become an instruction to upload the source again.
// Discard the annotations as a unit. The audio and plain transcript stay intact.
export function normalizeMeeting(value: unknown, durationSec: number): MeetingInfo | undefined {
  if (!record(value) || !Number.isFinite(durationSec) || durationSec <= 0) return
  const count = value.speakerCount
  const meeting: MeetingInfo = {}
  if (count !== undefined) {
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 2 || count > MAX_MEETING_SPEAKERS) return
    meeting.speakerCount = count
  }
  if (value.turns === undefined) return meeting
  if (!Array.isArray(value.turns) || !value.turns.length || value.turns.length > 6000) return
  const turns: MeetingTurn[] = []
  const speakers = new Set<number>()
  let length = 0
  let last = 0
  const limit = 1000 * (Math.min(durationSec, MAX_MEETING_SECONDS) + 2)
  for (const row of value.turns) {
    if (!record(row)) return
    const { speaker, startMs, endMs, text } = row
    if (typeof speaker !== 'number' || !Number.isInteger(speaker) || speaker < 1 || speaker > MAX_MEETING_SPEAKERS ||
        typeof startMs !== 'number' || !Number.isInteger(startMs) || startMs < last ||
        typeof endMs !== 'number' || !Number.isInteger(endMs) || endMs <= startMs || endMs > limit ||
        typeof text !== 'string' || text.length > 4096 || !text.trim()) return
    length += text.length
    if (length > 160_000) return
    turns.push({ speaker, startMs, endMs, text: text.trim() })
    speakers.add(speaker)
    last = startMs
  }
  meeting.turns = turns
  if (record(value.names)) {
    for (const speaker of speakers) {
      const name = value.names[speaker]
      if (typeof name !== 'string') continue
      const clean = cleanSpeakerName(name)
      if (clean) (meeting.names ??= {})[speaker] = clean
    }
  }
  return meeting
}

// Keep one readable transcript for search, older clients, export and AI.
// Include cue times so a minute or decision can be checked against the audio.
export function meetingTranscript(meeting: MeetingInfo, language: 'zh' | 'en') {
  const zh = language === 'zh'
  const pad = (n: number) => String(n).padStart(2,'0')
  return meeting.turns?.map(({speaker, startMs, text}) => {
    const name = meeting.names?.[speaker] || (zh ? '发言人 ' : 'Speaker ') + speaker
    const time = pad(Math.floor(startMs / 60000)) + ':' + pad(Math.floor(startMs / 1000) % 60)
    return '[' + time + '] ' + name + (zh ? '：' : ': ') + text
  }).join('\n') ?? ''
}

// A readable fallback when there is no user title and a previous AI title is
// stale (e.g. after renaming a speaker). Never expose a storage id or cue code.
export function meetingHeading(parts: EntryPart[]) {
  for (const p of parts) {
    if (p.type !== 'audio' || !p.meeting?.turns?.length) continue
    const turns = p.meeting.turns
    const excerpt = (turns.find(row => row.text.trim().length >= 6) ?? turns[0]).text.trim()
    const words = Array.from(excerpt)
    return words.length <= 32 ? excerpt : words.slice(0, 32).join('') + '…'
  }
}
