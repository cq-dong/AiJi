import {
  cleanSpeakerName, isPendingMeeting, MAX_MEETING_SECONDS, meetingTranscript,
  NEW_MEETING_SPEAKER, nextMeetingSpeaker, normalizeMeeting,
} from '@/domain/meeting'
import type { AudioPart, Entry, EntryPart, MeetingInfo, MeetingTurn } from '@/domain/types'
import { di } from './di'
import { t } from './i18n'
import { localizeError } from './i18n/errorText'
import { getCurrentLang } from './currentLang'
import { getOwnerRevision, onOwnerChange } from './currentOwner'

const requests = new Map<string, AbortController>()
onOwnerChange(() => {
  for (const request of requests.values()) request.abort()
  requests.clear()
})

export function cancelMeeting(id: string) {
  requests.get(id)?.abort()
}

type Populated = MeetingInfo & { turns: MeetingTurn[] }

function editMeeting(entry: Entry, ref: string, change: (meeting: Populated) => MeetingInfo): EntryPart[] {
  const target = entry.parts.find((p): p is AudioPart => p.type === 'audio' && p.ref === ref)
  if (!target?.meeting?.turns?.length) throw new Error(t('detail.editConflict'))
  // Preserve the original language and reject stale edits from an older client.
  const lang = !target.transcript ? getCurrentLang()
    : target.transcript === meetingTranscript(target.meeting, 'en') ? 'en' : 'zh'
  if (target.transcript && target.transcript !== meetingTranscript(target.meeting, lang)) throw new Error(t('detail.editConflict'))
  const edited = change({ ...target.meeting, turns: target.meeting.turns })
  const meeting = normalizeMeeting(edited, target.durationSec)
  if (!meeting?.turns) throw new Error(t('detail.editConflict'))
  const transcript = meetingTranscript(meeting, lang)
  return entry.parts.map(p => p === target ? { ...p, meeting, transcript } : p)
}

export function renameSpeaker(entry: Entry, ref: string, speaker: number, name: string) {
  return editMeeting(entry, ref, meeting => {
    if (!meeting.turns.some(row => row.speaker === speaker)) throw new Error(t('detail.editConflict'))
    const names = { ...meeting.names }
    const alias = cleanSpeakerName(name)
    if (alias) names[speaker] = alias
    else delete names[speaker]
    return { ...meeting, names }
  })
}

export function correctTurn(entry: Entry, ref: string, index: number, expected: MeetingTurn, choice: number, text: string) {
  return editMeeting(entry, ref, meeting => {
    const current = meeting.turns[index]
    if (!current || current.speaker !== expected.speaker || current.text !== expected.text ||
        current.startMs !== expected.startMs || current.endMs !== expected.endMs) throw new Error(t('detail.editConflict'))
    // Allocate against the live recording, never a number suggested by the editor.
    const speaker = choice === NEW_MEETING_SPEAKER
      ? nextMeetingSpeaker(meeting.turns.map(turn => turn.speaker))
      : meeting.turns.find(turn => turn.speaker === choice)?.speaker
    if (speaker === undefined) throw new Error(t('detail.editConflict'))
    const turns = meeting.turns.slice()
    turns[index] = { ...current, speaker, text: text.trim() }
    return { ...meeting, turns }
  })
}

function meetingError(error: unknown) {
  const code = error instanceof Error ? error.message : ''
  if (/^(?:STT|MEETING)_[A-Z_]+$/.test(code)) {
    const message = localizeError(code)
    if (message !== code) return new Error(message)
  }
  return new Error(t('error.MEETING_FAILED'))
}

type PatchEntry = (patch: (entry: Entry) => Promise<Partial<Entry> | undefined>) => Promise<Entry | undefined>

// One charge per clip. Persist each success before starting another recording,
// so a failure in a later clip or in classification cannot replay a paid request.
export async function processMeetings(entry: Entry, patchEntry: PatchEntry): Promise<boolean> {
  if (entry.privateAt || entry.deletedAt || requests.has(entry.id)) return false
  const revision = getOwnerRevision()
  const controller = new AbortController()
  const signal = controller.signal
  const current = () => !signal.aborted && revision === getOwnerRevision()
  let timer: ReturnType<typeof setTimeout> | undefined
  requests.set(entry.id, controller)
  try {
    for (const part of entry.parts.filter(isPendingMeeting)) {
      if (part.durationSec > MAX_MEETING_SECONDS) throw new Error('MEETING_TOO_LONG')
      const sameClip = (p: EntryPart) => isPendingMeeting(p) && p.ref === part.ref &&
        p.transcript === part.transcript && p.meeting.speakerCount === part.meeting.speakerCount
      if (!current()) return false
      const live = await di.storage.getEntry(entry.id)
      if (!current() || !live || live.deletedAt || live.privateAt) return false
      if (!live.parts.some(sameClip)) continue
      if (!di.stt.transcribeMeeting || !await di.stt.meetingAvailable?.()) throw new Error('MEETING_UNAVAILABLE')
      if (!current()) return false
      timer = setTimeout(() => controller.abort(new DOMException('STT_TIMEOUT', 'TimeoutError')), 13 * 60_000)
      const { turns, durationSec } = await di.stt.transcribeMeeting(part.ref, part.meeting.speakerCount, signal)
      clearTimeout(timer)
      if (!turns.length) throw new Error('MEETING_INVALID')
      if (!current()) return false
      const meeting = { ...part.meeting, turns }
      const transcript = meetingTranscript(meeting, getCurrentLang())
      await patchEntry(async note => {
        if (!current() || note.privateAt || !note.parts.some(sameClip)) return
        return { parts: note.parts.map(p => sameClip(p) && p.type === 'audio'
          ? { ...p, meeting, transcript, durationSec: Math.max(p.durationSec, durationSec) } : p) }
      })
    }
    return current()
  } catch (error) {
    if (signal.reason?.name === 'TimeoutError') throw new Error(t('error.STT_TIMEOUT'))
    if (!current()) return false
    throw meetingError(error)
  } finally {
    clearTimeout(timer)
    if (requests.get(entry.id) === controller) requests.delete(entry.id)
  }
}
