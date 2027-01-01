import { useEffect, useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence } from 'framer-motion'
import { ChevronDown, ChevronRight, History, Plus } from 'lucide-react'
import { getCurrentLang } from '@/app/currentLang'
import { getCurrentOwner } from '@/app/currentOwner'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import { reminderSources } from '@/domain/reminders'
import { ReminderCreator } from '@/ui/components/ReminderCreator'
import { Sheet } from '@/ui/components/Sheet'
import { groupReminders, isPending, periods, visibleReminders } from './agenda'
import { ReminderRow } from './ReminderRow'
import './reminders.css'

type Panel = ({ kind: 'new' } | { kind: 'edit' | 'notes'; id: string }) & { closing?: boolean }

export default function Reminders() {
  const t = useT()
  const entries = useUiStore(s => s.entries)
  const reminders = useUiStore(s => s.reminders)
  const createReminder = useUiStore(s => s.createReminder)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [expanded, setExpanded] = useState(false)
  const historyId = useId()
  const owner = getCurrentOwner()
  const visible = useMemo(() => visibleReminders(reminders, entries, owner), [reminders, entries, owner])
  const [now, setNow] = useState(Date.now)
  const { groups, history, missed, tomorrow, nextChange } = useMemo(
    () => groupReminders(visible, now), [visible, now],
  )

  // 页面留在前台时只在下一个到点或本地午夜重分组。从后台回来立即校时。
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const timer = window.setTimeout(refresh, Math.max(0, nextChange - Date.now()))
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [nextChange])

  // 弹层只存 id。笔记撤回或提醒已触发时立即卸载，退出动画也不能留住旧内容。
  const selected = panel && panel.kind !== 'new' ? visible.find(r => r.id === panel.id) : undefined
  if (panel && panel.kind !== 'new' && (!selected || (panel.kind === 'edit' && !isPending(selected)))) {
    setPanel(null)
  }

  const close = () => setPanel(current => current && { ...current, closing: true })
  const headings = {
    overdue: t('reminders.overdue'), today: t('date.today'),
    tomorrow: t('comp.rel.tomorrow'), later: t('reminders.later'),
  }
  const lang = getCurrentLang()
  const date = (stamp: number) => new Date(stamp).toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
  })
  const activePeriods = periods.filter(period => groups[period].length)
  const openNotes = (id: string) => setPanel({ kind: 'notes', id })

  return (
    <div className="reminders-page folio-page">
      <header className="flex items-center justify-between gap-2">
        <h1 className="font-print text-[23px]">{t('nav.reminders')}</h1>
        <button type="button" className="reminders-new" aria-haspopup="dialog" onClick={() => setPanel({ kind: 'new' })}>
          <Plus size={18} aria-hidden />
          {t('comp.reminder.header.manual')}
        </button>
      </header>

      {activePeriods.length === 0 && (
        <div className="reminders-empty">
          <p className="font-print text-[17px]">{t('reminders.empty.pending')}</p>
          <p className="mt-2 text-sm leading-relaxed text-t2">{t('reminders.empty.hint')}</p>
        </div>
      )}

      {activePeriods.map(period => (
        <section key={period} className="reminders-group" data-period={period}>
          <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
            <h2 className="font-print text-[17px]">{headings[period]}</h2>
            {(period === 'today' || period === 'tomorrow') && (
              <span className="text-[13px] text-t2">{date(period === 'today' ? now : tomorrow)}</span>
            )}
          </div>
          <ul>
            {groups[period].map(r => (
              <ReminderRow key={r.id} reminder={r} now={now} period={period} onNotes={openNotes}
                onEdit={() => setPanel({ kind: 'edit', id: r.id })} />
            ))}
          </ul>
        </section>
      ))}

      {history.length > 0 && (
        <section className="reminders-group">
          <h2>
            <button type="button" className="reminders-history" aria-expanded={expanded}
              aria-controls={historyId} onClick={() => setExpanded(prev => !prev)}>
              <History size={16} aria-hidden />
              {t('reminders.history')}
              <span className="tabular-nums">{history.length}</span>
              {missed > 0 && <span className="ml-auto">{t('reminders.missedCount', { count: missed })}</span>}
              <ChevronDown className={expanded ? 'rotate-180' : ''} size={16} aria-hidden />
            </button>
          </h2>
          <ul id={historyId} hidden={!expanded}>
            {expanded && history.map(r => (
              <ReminderRow key={r.id} reminder={r} now={now} period="history" onNotes={openNotes} />
            ))}
          </ul>
        </section>
      )}

      {panel && (
        <AnimatePresence onExitComplete={() => setPanel(null)}>
          {!panel.closing && panel.kind === 'notes' && selected && (
            <Sheet key="notes" title={t('reminders.notes')} onClose={close}>
              {[...new Set(reminderSources(selected))].map((id, index) => {
                const note = entries.find(e => e.id === id)
                return (
                  <Link key={id} to={`/detail/${encodeURIComponent(id)}`}
                    className="flex min-h-11 items-center justify-between gap-3 text-left">
                    <span className="line-clamp-2">{note?.title?.trim() || note?.parts.find(p => p.type === 'text')?.content.trim()
                      || t('reminders.numberedNote', { n: index + 1 })}</span>
                    <ChevronRight className="shrink-0 text-t2" size={16} aria-hidden />
                  </Link>
                )
              })}
            </Sheet>
          )}
          {!panel.closing && panel.kind === 'new' && (
            <Sheet key="new" title={t('comp.reminder.header.manual')} onClose={close}>
              <ReminderCreator compact title="" onCreate={createReminder} onDone={close} />
            </Sheet>
          )}
          {!panel.closing && panel.kind === 'edit' && selected && (
            <Sheet key={selected.id} title={t('comp.reminder.header.edit')} onClose={close}>
              <ReminderCreator compact title="" existing={selected} onDone={close} />
            </Sheet>
          )}
        </AnimatePresence>
      )}
    </div>
  )
}
