import { useNavigate } from 'react-router-dom'
import { Check, ChevronRight, Clock, Trash2 } from 'lucide-react'
import { SwipeableCard } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import type { Reminder, ReminderStatus } from '@/domain/types'
import '@/ui/folio/screen.css'

// 本地 helper：格式化到期时间为「M/D HH:MM」（月/日不补零，时分补零）。
function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatDueAt(iso: string): string {
  const d = new Date(iso)
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function EmptyPlaceholder({ text }: { text: string }) {
  return (
    <div className="folio-empty-line">{text}</div>
  )
}

function SectionHeader({ title, count }: { title: string; count: number }) {
  return (
    <h2 className="folio-section-label mt-6 mb-2.5">
      {title}
      <span className="count">{count}</span>
    </h2>
  )
}

export default function Reminders() {
  const navigate = useNavigate()
  const t = useT()
  const reminders = useUiStore((s) => s.reminders)
  const snoozeReminder = useUiStore((s) => s.snoozeReminder)
  const dismissReminder = useUiStore((s) => s.dismissReminder)

  // 状态标签：组件内用 t() 构建，切语言随渲染更新。
  const STATUS_LABELS: Record<ReminderStatus, string> = {
    pending: t('reminders.status.pending'),
    fired: t('reminders.status.fired'),
    snoozed: t('reminders.status.snoozed'),
    missed: t('reminders.status.missed'),
  }

  const byDueAsc = (a: Reminder, b: Reminder) =>
    new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime()
  const byDueDesc = (a: Reminder, b: Reminder) =>
    new Date(b.dueAt).getTime() - new Date(a.dueAt).getTime()

  // 待提醒：pending + snoozed，按到期时间升序（最近到期的在前）。
  const pending = reminders.filter((r) => r.status === 'pending' || r.status === 'snoozed').sort(byDueAsc)
  // 已提醒：fired，按到期时间降序（最新触发的在前）。
  const fired = reminders.filter((r) => r.status === 'fired').sort(byDueDesc)
  // 已错过：missed，按到期时间降序。
  const missed = reminders.filter((r) => r.status === 'missed').sort(byDueDesc)

  // P-F：entryId 可选（chat 建的提醒无源头条目）——无 entryId 点击不跳详情（无详情可跳）。
  const open = (entryId?: string) => { if (entryId) navigate(`/detail/${entryId}`) }

  return (
    <div className="folio-screen">
      <div className="folio-screen-head">
        <div>
          <h1 className="folio-screen-title">{t('reminders.title')}</h1>
          <p className="folio-screen-sub">{t('reminders.subtitle', { count: reminders.length })}</p>
        </div>
      </div>

      {/* 待提醒：右滑「稍后」，左滑「完成」 */}
      <section className="mt-2">
        <SectionHeader title={t('reminders.section.pending')} count={pending.length} />
        <div className="space-y-2.5">
          {pending.length === 0 ? (
            <EmptyPlaceholder text={t('reminders.empty.pending')} />
          ) : (
            pending.map((r) => (
              <SwipeableCard
                key={r.id}
                className="folio-paper-card"
                onClick={() => open(r.entryId)}
                leftActions={[
                  {
                    key: 'snooze',
                    label: t('reminders.action.snooze'),
                    icon: <Clock size={16} />,
                    color: 'bg-amber-500',
                    onAction: () => snoozeReminder(r.id, 10),
                  },
                ]}
                rightActions={[
                  {
                    key: 'done',
                    label: t('common.done'),
                    icon: <Check size={16} />,
                    color: 'bg-emerald-500',
                    hapticStyle: 'success',
                    onAction: () => dismissReminder(r.id),
                  },
                ]}
              >
                <div className="px-4 py-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] tabular-nums text-t3">{formatDueAt(r.dueAt)}</span>
                    <span className="rounded-full bg-priS/75 px-2.5 py-0.5 text-[10.5px] font-medium text-pri">
                      {STATUS_LABELS[r.status]}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[14px] leading-relaxed text-ink">{r.label}</p>
                </div>
              </SwipeableCard>
            ))
          )}
        </div>
      </section>

      {/* 已提醒：左滑「清除」 */}
      <section className="mt-6">
        <SectionHeader title={t('reminders.section.fired')} count={fired.length} />
        <div className="space-y-2.5">
          {fired.length === 0 ? (
            <EmptyPlaceholder text={t('reminders.empty.fired')} />
          ) : (
            fired.map((r) => (
              <SwipeableCard
                key={r.id}
                className="folio-paper-card"
                onClick={() => open(r.entryId)}
                rightActions={[
                  {
                    key: 'clear',
                    label: t('reminders.action.clear'),
                    icon: <Trash2 size={16} />,
                    color: 'bg-t3',
                    onAction: () => dismissReminder(r.id),
                  },
                ]}
              >
                <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                    <span className="text-[11.5px] tabular-nums text-t3">{formatDueAt(r.dueAt)}</span>
                    <span className="text-[13.5px] leading-snug text-ink">{r.label}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="rounded-full bg-priS/65 px-2 py-0.5 text-[10.5px] font-medium text-t2">
                      {STATUS_LABELS[r.status]}
                    </span>
                    <ChevronRight size={15} className="text-t3" />
                  </div>
                </div>
              </SwipeableCard>
            ))
          )}
        </div>
      </section>

      {/* 已错过：左滑「清除」（危险色） */}
      <section className="mt-6">
        <SectionHeader title={t('reminders.section.missed')} count={missed.length} />
        <div className="space-y-2.5">
          {missed.length === 0 ? (
            <EmptyPlaceholder text={t('reminders.empty.missed')} />
          ) : (
            missed.map((r) => (
              <SwipeableCard
                key={r.id}
                className="folio-paper-card"
                onClick={() => open(r.entryId)}
                rightActions={[
                  {
                    key: 'clear',
                    label: t('reminders.action.clear'),
                    icon: <Trash2 size={16} />,
                    color: 'bg-catFail',
                    hapticStyle: 'warning',
                    onAction: () => dismissReminder(r.id),
                  },
                ]}
              >
                <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                  <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                    <span className="text-[11.5px] tabular-nums text-t3">{formatDueAt(r.dueAt)}</span>
                    <span className="text-[13.5px] leading-snug text-ink">{r.label}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="rounded-full bg-catFail/10 px-2 py-0.5 text-[10.5px] font-medium text-catFail">
                      {STATUS_LABELS[r.status]}
                    </span>
                    <ChevronRight size={15} className="text-t3" />
                  </div>
                </div>
              </SwipeableCard>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
