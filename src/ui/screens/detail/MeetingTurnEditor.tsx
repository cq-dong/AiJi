import { useId, useRef, useState } from 'react'
import { useT } from '@/app/i18n/useT'
import { NEW_MEETING_SPEAKER, nextMeetingSpeaker } from '@/domain/meeting'
import type { MeetingTurn } from '@/domain/types'
import { Button, Sheet } from '@/ui/components'
import { formatDuration } from './helpers'

// Both the index and the original fields are captured before opening the
// sheet. A sync while editing must never silently retarget a correction.
export interface TurnEdit { index: number; expected: MeetingTurn }

export function MeetingTurnEditor({ edit, speakers, nameOf, name, onRename, onCorrect, onClose }: {
  edit: TurnEdit
  speakers: number[]
  nameOf: (id: number) => string
  name: string
  onRename: (name: string) => Promise<void>
  onCorrect?: (speaker: number, text: string) => Promise<void>
  onClose: () => void
}) {
  const t = useT()
  const hint = useId()
  const { expected } = edit
  const [correct, setCorrect] = useState(false)
  const [draft, setDraft] = useState(name)
  const [speaker, setSpeaker] = useState(expected.speaker)
  const [text, setText] = useState(expected.text)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<'detail.meeting.changed' | 'detail.saveFailed'>()
  const pending = useRef(false)
  const anonymous = t('detail.meeting.speaker', { n: expected.speaker })
  const tooLong = !correct && Array.from(draft.trim()).length > 24
  const canAdd = nextMeetingSpeaker(speakers) !== undefined
  const validSpeaker = speaker === NEW_MEETING_SPEAKER ? canAdd : speakers.includes(speaker)
  const disabled = saving || tooLong || (correct && (!text.trim() || !validSpeaker))
  const save = async () => {
    if (disabled || pending.current) return
    if (!correct && draft.trim() === name) return onClose()
    pending.current = true
    setSaving(true)
    setError(undefined)
    try {
      if (correct && onCorrect) await onCorrect(speaker, text.trim())
      else await onRename(draft.trim())
      onClose()
    } catch (cause) {
      const conflict = cause instanceof Error && cause.message === t('detail.editConflict')
      setError(correct && conflict ? 'detail.meeting.changed' : 'detail.saveFailed')
    } finally {
      pending.current = false
      setSaving(false)
    }
  }
  const fieldClass = 'min-h-11 w-full min-w-0 rounded-btn bg-page px-3 text-base text-ink focus-visible:outline-pri'
  return (
    <Sheet title={nameOf(expected.speaker) + ' · ' + formatDuration(expected.startMs / 1000)}
      onClose={onClose} dismissible={!saving}>
      {onCorrect && (
        <div className="flex rounded-btn bg-page p-1">
          {[false, true].map(mode => (
            <button key={String(mode)} type="button" aria-pressed={correct === mode} disabled={saving}
              onClick={() => { setCorrect(mode); setError(undefined) }}
              className="min-h-11 flex-1 rounded-chip text-sm text-t2 aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-pri aria-pressed:shadow-sm">
              {t(mode ? 'detail.meeting.correct' : 'detail.meeting.renameAll')}
            </button>
          ))}
        </div>
      )}
      <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); void save() }}>
        {correct ? <>
          <label className="flex flex-col gap-1 text-sm text-t2">
            {t('detail.meeting.turnSpeaker')}
            <select value={speaker} disabled={saving} className={fieldClass}
              onChange={event => { setSpeaker(Number(event.target.value)); setError(undefined) }}>
              {speakers.map(id => <option key={id} value={id}>{nameOf(id)}</option>)}
              {canAdd && <option value={NEW_MEETING_SPEAKER}>{t('detail.meeting.newSpeaker')}</option>}
            </select>
          </label>
          <textarea value={text} rows={3} maxLength={4096} disabled={saving} aria-label={t('detail.meeting.turnText')}
            aria-describedby={hint} className={fieldClass + ' resize-none py-2 leading-6'}
            onChange={event => { setText(event.target.value); setError(undefined) }} />
          <p id={hint} className="text-sm leading-6 text-t2">{t('detail.meeting.keepTime')}</p>
        </> : <>
          <input type="text" data-dialog-initial-focus value={draft} disabled={saving} autoComplete="off"
            aria-label={t('detail.meeting.name')} placeholder={anonymous} aria-describedby={hint}
            onChange={event => { setDraft(event.target.value); setError(undefined) }}
            className={fieldClass} />
          <p id={hint} className="text-sm leading-6 text-t2">{t('detail.meeting.hint', { speaker: anonymous })}</p>
        </>}
        {(tooLong || error) && (
          <p role="alert" className="text-sm text-catFail">{t(tooLong ? 'detail.meeting.nameLimit' : error!)}</p>
        )}
        <div className="flex gap-2">
          <Button type="button" variant="secondary" size="lg" className="flex-1" disabled={saving} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" size="lg" className="flex-1" disabled={disabled}>
            {t(saving ? 'detail.saving' : 'common.save')}
          </Button>
        </div>
      </form>
    </Sheet>
  )
}
