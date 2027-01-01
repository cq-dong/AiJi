import { useEffect, useId, useRef, useState } from 'react'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import { getCurrentLang } from '@/app/currentLang'
import type { I18nKey } from '@/app/i18n'
import type { Reminder } from '@/domain/types'
import { Button } from './Button'
import { cn } from './cn'

interface ReminderCreatorProps {
  entryId?: string
  /** 提醒内容的初始值，已有提醒或建议的文案优先。 */
  title: string
  suggestion?: { dueAt: string; label: string }
  existing?: Reminder
  /** 只接管创建。编辑始终使用 existing.id，未传回调时按 entryId 确认建议。 */
  onCreate?: (dueAt: string, label: string) => Promise<void>
  onDone: () => void
  /** 外层弹层已提供标题和容器。 */
  compact?: boolean
}

const MINUTE = 60_000
type TFn = ReturnType<typeof useT>
type TimePick = { label: string; iso: string }

function pad(n: number) {
  return String(n).padStart(2, '0')
}

function localMinute(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function localInputToIso(value: string) {
  const date = new Date(value)
  // 拒绝空值、溢出的日期和夏令时跳过的本地时刻。
  return Number.isFinite(date.getTime()) && localMinute(date) === value ? date.toISOString() : undefined
}

function validTimestamp(iso?: string) {
  // 建议来自模型。Date.parse 会把 2 月 30 日等输入自动进位，单独核对原时区的日历日期。
  const timestamp = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i
  if (!iso || !timestamp.test(iso) || !Number.isFinite(Date.parse(iso))) return
  const day = iso.slice(0, 10)
  if (new Date(day).toISOString().startsWith(day)) return iso
}

function relativeTime(iso: string, now: Date, t: TFn) {
  const d = new Date(iso)
  const time = localMinute(d).slice(-5)
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  const diff = (day(d) - day(now)) / 86_400_000
  if (diff === 0) return `${t('date.today')} ${time}`
  if (diff === 1) return `${t('comp.rel.tomorrow')} ${time}`
  if (diff === 2) return `${t('comp.rel.dayAfter')} ${time}`
  const date = d.toLocaleDateString(getCurrentLang() === 'zh' ? 'zh-CN' : 'en-US', {
    year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    month: 'numeric', day: 'numeric',
  })
  return `${date} ${time}`
}

function buildPicks(now: Date, original: string | undefined, editing: boolean, t: TFn) {
  const picks: TimePick[] = []
  const at = (days: number, hour: number, minute = 0) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, minute)
  function add(d: Date, label: string) {
    if (d > now && !picks.some(p => Date.parse(p.iso) === d.getTime())) {
      picks.push({ iso: d.toISOString(), label: `${label} ${localMinute(d).slice(-5)}` })
    }
  }

  if (original && Date.parse(original) > now.getTime()) {
    const label = relativeTime(original, now, t)
    picks.push({ iso: original, label: editing ? label : `AI · ${label}` })
  }
  add(at(0, 23, 59), t('date.today'))
  add(at(1, 9), t('comp.rel.tomorrow'))
  add(at(1, 18), t('comp.rel.tomorrow'))
  add(at(2, 9), t('comp.rel.dayAfter'))
  const saturday = at(6 - now.getDay(), 9)
  if (saturday <= now) add(at(7, 9), t('comp.reminder.nextSaturday'))
  else add(saturday, t('comp.rel.saturday'))
  return picks
}

// 快捷选项和自定义输入都精确到分钟，已有提醒和建议可能精确到秒。
function useReminderClock(original?: string) {
  const [now, setNow] = useState(Date.now)
  const nextMinute = now - now % MINUTE + MINUTE
  const originalTime = original ? Date.parse(original) : 0
  const nextRefresh = originalTime > now ? Math.min(originalTime, nextMinute) : nextMinute
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const timer = window.setTimeout(refresh, Math.max(0, nextRefresh - Date.now()))
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [nextRefresh])
  return { now, nextMinute, setNow }
}

export function ReminderCreator(props: ReminderCreatorProps) {
  const { existing, entryId, onCreate, suggestion, title } = props
  // 同一个弹层可接连展示不同条目。切换目标时丢弃旧草稿和未完成请求的 UI 回调。
  const target = existing
    ? `edit:${existing.id}`
    : JSON.stringify([entryId, !!onCreate, suggestion?.dueAt, suggestion?.label ?? title])
  return <ReminderEditor key={target} {...props} />
}

function ReminderEditor({ entryId, title, suggestion, existing, onCreate, onDone, compact }: ReminderCreatorProps) {
  const t = useT()
  const id = useId()
  const editor = useRef<HTMLDivElement>(null)
  const submitted = useRef(false)
  const [status, setStatus] = useState<'idle' | 'saving' | 'done'>('idle')
  const locked = status !== 'idle'
  const [failure, setFailure] = useState<I18nKey>()
  const [label, setLabel] = useState(existing?.label ?? suggestion?.label ?? title)
  const [touched, setTouched] = useState(false)
  const original = validTimestamp(existing?.dueAt ?? suggestion?.dueAt)
  const { now, nextMinute, setNow } = useReminderClock(original)
  const picks = buildPicks(new Date(now), original, !!existing, t)
  // 存绝对时间，避免跨午夜后把“明天”静默推迟一天。null 表示自定义。
  const [selected, setSelected] = useState<string | null>(() => {
    if (existing && (!original || Date.parse(original) <= now)) return null
    return picks[0]?.iso ?? null
  })
  const [custom, setCustom] = useState(() =>
    original && (existing || Date.parse(original) > now) ? localMinute(new Date(original)) : '',
  )
  const dueAt = selected ?? localInputToIso(custom)
  const future = !!dueAt && Date.parse(dueAt) > now
  if (selected && future && !picks.some(p => p.iso === selected)) {
    picks.unshift({ iso: selected, label: relativeTime(selected, new Date(now), t) })
  }

  const linkedEntry = !existing && !onCreate && entryId?.trim() ? entryId : undefined
  let save = onCreate
  if (existing) {
    save = existing.id.trim() ? (iso, text) => useUiStore.getState().editReminder(existing.id, iso, text) : undefined
  } else if (linkedEntry) {
    save = (iso, text) => useUiStore.getState().confirmReminder(linkedEntry, iso, text)
  }
  const text = label.trim()
  const missingText = touched && !text

  async function run(action: () => Promise<void>, error: I18nKey) {
    // 在 React 提交 disabled 之前同步拦截连点，成功后保持锁定直到外层关闭。
    if (submitted.current) return
    submitted.current = true
    setStatus('saving')
    setFailure(undefined)
    try {
      await action()
    } catch {
      submitted.current = false
      if (editor.current) {
        setStatus('idle')
        setFailure(error)
      }
      return
    }
    if (editor.current) {
      setStatus('done')
      onDone()
    }
  }

  function submit() {
    if (!save || !text || !dueAt) return
    // 后台定时器可能被挂起，写入前再读一次时钟。
    const current = Date.now()
    if (!(Date.parse(dueAt) > current)) {
      setNow(current)
      return
    }
    void run(() => save(dueAt, text), 'comp.reminder.saveFailed')
  }

  const header = existing ? t('comp.reminder.header.edit')
    : linkedEntry ? t('comp.reminder.header.create') : t('comp.reminder.header.manual')
  const submitLabel = existing ? t('comp.reminder.submit.edit')
    : linkedEntry ? t('comp.reminder.submit.create') : t('comp.reminder.submit.manual')
  const inputCls = 'min-h-11 w-full min-w-0 rounded-btn bg-page px-3 py-2 text-base text-ink outline-none focus-visible:ring-2 focus-visible:ring-pri/50'
  const errorCls = 'text-[13px] text-catFail dark:text-red-300'

  return (
    <div ref={editor} aria-busy={status === 'saving'} className={cn('flex min-w-0 flex-col gap-4', !compact && 'rounded-card bg-card p-4')}>
      {!compact && <h3 className="text-[16px] font-semibold text-ink">{header}</h3>}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[13px] font-medium text-t2">{t('comp.reminder.contentLabel')}</label>
        <input
          id={id}
          type="text"
          required
          disabled={locked}
          value={label}
          onBlur={() => setTouched(true)}
          onChange={e => { setLabel(e.target.value); setTouched(true); setFailure(undefined) }}
          aria-invalid={missingText}
          aria-describedby={missingText ? `${id}-required` : undefined}
          className={inputCls}
        />
        {missingText && <p id={`${id}-required`} className={errorCls}>{t('comp.reminder.required')}</p>}
      </div>
      <fieldset className="min-w-0 space-y-2" aria-describedby={!future ? `${id}-time` : undefined}>
        <legend className="text-[13px] font-medium text-t2">{t('comp.reminder.timeLabel')}</legend>
        <div className="flex flex-wrap gap-2">
          {[...picks, { iso: null, label: t('comp.reminder.custom') }].map(p => (
            <button
              key={p.iso ?? 'custom'}
              type="button"
              disabled={locked}
              aria-pressed={selected === p.iso}
              onClick={() => { setSelected(p.iso); setFailure(undefined) }}
              className={cn(
                'min-h-10 rounded-chip px-3 py-2 text-[13px] font-medium tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-pri/50',
                selected === p.iso ? 'bg-priS text-pri ring-1 ring-inset ring-pri/40' : 'bg-page text-t2 hover:text-ink',
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        {selected === null && (
          <input
            type="datetime-local"
            aria-label={t('comp.reminder.customTime')}
            aria-invalid={!future}
            aria-describedby={!future ? `${id}-time` : undefined}
            required
            min={localMinute(new Date(nextMinute))}
            disabled={locked}
            value={custom}
            onChange={e => { setCustom(e.target.value); setFailure(undefined) }}
            className={inputCls}
          />
        )}
        {!future && <p id={`${id}-time`} className={errorCls}>{t('comp.reminder.futureTime')}</p>}
      </fieldset>
      {(!save || failure) && <p role="alert" className={errorCls}>{t(failure ?? 'comp.reminder.unavailable')}</p>}
      <div className="flex items-center gap-2">
        <Button type="button" size="lg" className="flex-1 !shadow-none" disabled={locked || !save || !text || !future} onClick={submit}>
          {submitLabel}
        </Button>
        {linkedEntry && (
          <Button
            type="button"
            size="lg"
            variant="ghost"
            className="text-t2"
            disabled={locked}
            onClick={() => void run(() => useUiStore.getState().updateEntryAi(linkedEntry, {
              reminderSuggestion: undefined,
              todoDismissed: true,
            }), 'comp.reminder.ignoreFailed')}
          >
            {t('comp.reminder.ignore')}
          </Button>
        )}
      </div>
    </div>
  )
}
