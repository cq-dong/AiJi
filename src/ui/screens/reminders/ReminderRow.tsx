import { useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Clock, Notebook, Pencil, Trash2 } from 'lucide-react'
import { getCurrentLang } from '@/app/currentLang'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import { reminderSources } from '@/domain/reminders'
import type { Reminder } from '@/domain/types'
import { SwipeableCard, type SwipeAction } from '@/ui/components/SwipeableCard'
import type { Period } from './agenda'

interface RowProps {
  reminder: Reminder
  period: Period | 'history'
  now: number
  onEdit?: () => void
  onNotes: (id: string) => void
}

export function ReminderRow({ reminder: r, period, now, onEdit, onNotes }: RowProps) {
  const t = useT()
  const labelId = useId()
  const pressX = useRef<number | null>(null)
  const snoozeReminder = useUiStore(s => s.snoozeReminder)
  const dismissReminder = useUiStore(s => s.dismissReminder)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const history = period === 'history'
  const missed = r.status === 'missed'
  const sources = [...new Set(reminderSources(r))]
  const due = new Date(r.dueAt)
  const validTime = Number.isFinite(due.getTime())
  const locale = getCurrentLang() === 'zh' ? 'zh-CN' : 'en-US'
  const showDate = period !== 'today' && period !== 'tomorrow'
  const sameYear = due.getFullYear() === new Date(now).getFullYear()

  // 滑动与可见按钮走同一个异步操作，失败时保留原行，允许重试。
  const run = async (action: 'snooze' | 'dismiss') => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      if (action === 'snooze') await snoozeReminder(r.id, 10)
      else await dismissReminder(r.id)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const snooze: SwipeAction = {
    key: 'snooze', label: t('reminders.action.snooze'), icon: <Clock size={16} aria-hidden />,
    color: 'bg-amber-700', onAction: () => run('snooze'),
  }
  const dismiss: SwipeAction = history ? {
    key: 'clear', label: t('reminders.action.clear'), icon: <Trash2 size={16} aria-hidden />,
    color: missed ? 'bg-catFail' : 'bg-slate-600', hapticStyle: missed ? 'warning' : 'light',
    onAction: () => run('dismiss'),
  } : {
    key: 'done', label: t('common.done'), icon: <Check size={16} aria-hidden />,
    color: 'bg-emerald-700', hapticStyle: 'success', onAction: () => run('dismiss'),
  }

  const note = sources.length > 1 ? (
    <button type="button" className="reminder-note" aria-describedby={labelId} aria-haspopup="dialog"
      onClick={() => onNotes(r.id)}>
      <Notebook size={15} aria-hidden />{t('reminders.noteCount', { count: sources.length })}
    </button>
  ) : sources.length === 1 && (
    <Link className="reminder-note" aria-describedby={labelId} to={`/detail/${encodeURIComponent(sources[0])}`}>
      <Notebook size={15} aria-hidden />{t('reminders.note')}
    </Link>
  )
  const time = validTime ? (
    <time className="reminder-time" dateTime={r.dueAt}>
      {due.toLocaleTimeString(locale, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })}
      {showDate && (
        <span>{due.toLocaleDateString(locale, {
          year: sameYear ? undefined : 'numeric', month: 'short', day: 'numeric',
        })}</span>
      )}
    </time>
  ) : <span className="text-[13px] text-t2">{t('reminders.noTime')}</span>

  return (
    <li
      aria-busy={busy}
      onPointerDownCapture={event => { pressX.current = event.clientX }}
      onClickCapture={event => {
        // 横滑结束时浏览器可能还会给指下的按钮派发 click。键盘和读屏激活不受影响。
        if (event.detail && pressX.current !== null && Math.abs(event.clientX - pressX.current) > 8) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      <SwipeableCard className="reminder-swipe" leftActions={history || !validTime ? [] : [snooze]} rightActions={[dismiss]}>
        {history ? (
          <div className="reminder-past">
            {time}
            <div className="min-w-0">
              <p id={labelId}>{r.label}</p>
              <div className="flex flex-wrap items-center gap-x-4 text-[13px] text-t2">
                {t(missed ? 'reminders.status.missed' : 'reminders.status.fired')}
                {note}
              </div>
            </div>
            <button type="button" className="reminder-clear" disabled={busy} aria-label={dismiss.label}
              aria-describedby={labelId} onClick={dismiss.onAction}>
              {dismiss.icon}
            </button>
          </div>
        ) : (
          <>
            <button type="button" className="reminder-edit" disabled={busy} aria-haspopup="dialog" onClick={onEdit}>
              <span className="sr-only">{t('comp.reminder.header.edit')} </span>
              {time}
              <span className="min-w-0">
                <span id={labelId}>{r.label}</span>
                {r.status === 'snoozed' && <span className="ml-2 text-[13px] font-normal text-t2">{t('reminders.snoozed')}</span>}
              </span>
              <Pencil size={14} className="mt-1 text-t2" aria-hidden />
            </button>
            <div className="reminder-actions">
              <button type="button" disabled={busy} aria-describedby={labelId} onClick={dismiss.onAction}>
                {dismiss.icon}{dismiss.label}
              </button>
              {validTime && (
                <button type="button" disabled={busy} aria-describedby={labelId} onClick={snooze.onAction}>
                  {snooze.icon}{t('comp.reminder.firing.snooze')}
                </button>
              )}
              {note}
            </div>
          </>
        )}
        {failed && <p role="alert" className="pb-2 text-sm text-catFail dark:text-red-300">{t('reminders.updateFailed')}</p>}
      </SwipeableCard>
    </li>
  )
}
