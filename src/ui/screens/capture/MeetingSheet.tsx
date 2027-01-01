import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, CloudUpload, Mic, UsersRound } from 'lucide-react'
import { di } from '@/app/di'
import { useT } from '@/app/i18n/useT'
import { Button, Sheet, Spinner } from '@/ui/components'
import { useRemainingVoiceSeconds } from './meetingTime'
import { fmtDur } from './widgets'

// The native picker keeps larger groups accessible without opening the keyboard.
const moreCounts = Array.from({ length: 100 - 4 }, (_, i) => i + 5)

function SpeakerPicker({ count, onChange }: {
  count?: number
  onChange: (count?: number) => void
}) {
  const t = useT()
  const more = count !== undefined && count > 4
  return <fieldset className="min-w-0">
    <legend className="mb-2 flex w-full flex-wrap items-baseline justify-between gap-x-2">
      <span className="font-semibold text-ink">{t('capture.meeting.speakers')}</span>
      <span className="text-[0.875em] text-t2">{t('capture.meeting.scope')}</span>
    </legend>
    <div className="capture-speakers">
      <button type="button" aria-pressed={count === undefined} onClick={() => onChange()}>
        <UsersRound size={18} aria-hidden />
        {t('capture.meeting.auto')}
        {count === undefined && <Check className="ml-auto" size={18} aria-hidden />}
      </button>
      {[2, 3, 4].map(n => (
        <button key={n} type="button" aria-pressed={count === n}
          aria-label={t('capture.meeting.count', { count: n })} onClick={() => onChange(n)}>
          {t('capture.meeting.shortCount', { count: n })}
        </button>
      ))}
      <label data-selected={more}>
        <span aria-hidden>{more ? t('capture.meeting.shortCount', { count }) : t('capture.meeting.more')}</span>
        <ChevronDown size={15} aria-hidden />
        <select aria-label={t('capture.meeting.more')} value={more ? count : ''}
          onChange={e => onChange(Number(e.target.value))}>
          <option value="" disabled>{t('capture.meeting.more')}</option>
          {moreCounts.map(n => <option key={n} value={n}>{t('capture.meeting.count', { count: n })}</option>)}
        </select>
      </label>
    </div>
  </fieldset>
}

async function checkAvailability() {
  try {
    return await di.stt.meetingAvailable?.() === true ? 'ready' : 'unavailable'
  } catch {
    return 'failed'
  }
}

export function MeetingSheet({ needsLogin, builtin, quotaBlocked, onClose, onStart }: {
  needsLogin: boolean
  builtin: boolean
  quotaBlocked: boolean
  onClose: () => void
  onStart: (options: { speakerCount?: number }) => void
}) {
  const t = useT()
  const remaining = useRemainingVoiceSeconds()
  const blocked = needsLogin ? 'capture.meeting.login' : !builtin ? 'capture.meeting.byok'
    : remaining === 0 ? 'capture.meeting.noQuota' : quotaBlocked ? 'capture.quotaExhausted' : undefined
  const [speakerCount, setSpeakerCount] = useState<number>()
  const [status, setStatus] = useState<Awaited<ReturnType<typeof checkAvailability>>>()
  const request = useRef<ReturnType<typeof checkAvailability>>(null)

  // One probe per opening, including StrictMode's double effect. A dismissed
  // sheet never hands a late response or a speaker hint to the next clip.
  useEffect(() => {
    if (blocked) return
    let active = true
    request.current ??= checkAvailability()
    void request.current.then(result => { if (active) setStatus(result) })
    return () => { active = false }
  }, [blocked])

  const ready = !blocked && status === 'ready'
  return <div className="capture-meeting">
    <Sheet title={t('capture.meeting.title')} onClose={onClose}>
      {ready ? <>
        <SpeakerPicker count={speakerCount} onChange={setSpeakerCount} />
        <div className="flex items-start gap-2 border-t border-brd pt-3 text-sm leading-relaxed text-t2">
          <CloudUpload className="mt-0.5 shrink-0 text-pri" size={18} aria-hidden />
          <div className="space-y-1">
            <p>{t('capture.meeting.cloud')}</p>
            <p>{t('capture.meeting.limits')}</p>
            {remaining !== undefined && <p className="font-medium tabular-nums text-pri">
              {t('capture.meeting.remaining', { time: fmtDur(remaining) })}
            </p>}
          </div>
        </div>
        <p className="text-sm font-medium leading-relaxed text-ink">{t('capture.meeting.consent')}</p>
        <Button type="button" size="lg" className="h-auto min-h-12 w-full shrink-0 px-3 py-3 text-base"
          onClick={() => onStart(speakerCount === undefined ? {} : { speakerCount })}>
          <Mic size={18} aria-hidden />
          {t('capture.meeting.start')}
        </Button>
      </> : !blocked && !status ? (
        <p className="flex items-center gap-2 py-4 text-t2"><Spinner className="shrink-0" />{t('capture.meeting.checking')}</p>
      ) : (
        <div role="status" className="space-y-2 py-2 leading-relaxed">
          <p>{t(blocked ?? (status === 'failed' ? 'capture.meeting.failed' : 'capture.meeting.unavailable'))}</p>
          {!quotaBlocked && <p className="text-sm text-t2">{t('capture.meeting.fallback')}</p>}
        </div>
      )}
    </Sheet>
  </div>
}
