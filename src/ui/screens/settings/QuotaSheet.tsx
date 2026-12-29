import { AnimatePresence } from 'framer-motion'
import { AudioLines, CalendarClock, Layers, MessageSquareText, type LucideIcon } from 'lucide-react'
import { Sheet, Spinner, cn } from '@/ui/components'
import { useQuotaStore } from '@/app/quotaStore'
import { getCurrentLang } from '@/app/currentLang'
import { useT } from '@/app/i18n/useT'
import './planSheets.css'

export function QuotaSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const quota = useQuotaStore((s) => s.quota)
  const hydrated = useQuotaStore((s) => s.hydrated)
  const t = useT()
  const times = t('settings.unitTimes')
  return (
    <AnimatePresence>
      {open && (
        <Sheet title={t('settings.quotaDetails')} onClose={onClose}>
          {!quota ? (
            <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-t2">
              {!hydrated && <span aria-hidden><Spinner size={16} /></span>}
              {hydrated ? t('settings.quota.unknown') : t('common.loading')}
            </div>
          ) : (
            <div className="plan-sheet tabular-nums">
              <dl className="divide-y divide-brd px-1">
                <QuotaRow icon={MessageSquareText} label={t('settings.quotaLlmToday')}
                  used={quota.llmUsed} limit={quota.llmLimit} unit={times} />
                <QuotaRow icon={AudioLines} label={t('settings.quotaSttToday')}
                  used={quota.sttUsedSec} limit={quota.sttLimitSec} unit={t('settings.unitSeconds')} />
                <QuotaRow icon={Layers} label={t('settings.quotaAggToday')}
                  used={quota.aggUsed} limit={quota.aggLimit} unit={times} />
              </dl>
              <div className="plan-paper mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card px-3.5 py-3.5">
                <span className="flex items-center gap-2 text-[13px] font-medium text-t2">
                  <CalendarClock size={17} aria-hidden className="text-pri" />
                  {t('settings.quotaReset')}
                </span>
                <ResetTime resetAt={quota.resetAt} />
              </div>
            </div>
          )}
        </Sheet>
      )}
    </AnimatePresence>
  )
}

function ResetTime({ resetAt }: { resetAt: string }) {
  const t = useT()
  const date = typeof resetAt === 'string' ? new Date(resetAt) : null
  if (!date || !Number.isFinite(date.getTime())) {
    return <span className="ml-auto text-[13px] text-t2">{t('settings.quota.unknown')}</span>
  }
  return (
    <time dateTime={resetAt} className="font-print ml-auto text-right text-[15px] text-ink">
      {date.toLocaleString(getCurrentLang(), { dateStyle: 'medium', timeStyle: 'medium' })}
    </time>
  )
}

interface QuotaRowProps {
  icon: LucideIcon
  label: string
  used: number
  limit: number
  unit: string
}

function QuotaRow({ icon: Icon, label, used, limit, unit }: QuotaRowProps) {
  const t = useT()
  const validUsed = Number.isFinite(used) && used >= 0
  const validLimit = Number.isFinite(limit)
  const unlimited = validLimit && limit < 0
  const measurable = validUsed && validLimit && limit > 0
  const atLimit = measurable && used >= limit
  const count = validUsed ? used : '—'
  const max = !validLimit ? '—' : unlimited ? '∞' : limit

  let status = t('settings.quota.used')
  if (!validUsed || !validLimit) status = t('settings.quota.unknown')
  else if (unlimited) status = t('settings.quota.unlimited')
  else if (limit === 0) status = t('settings.quota.zero')
  else if (used > limit) status = t('settings.quota.over')
  else if (atLimit) status = t('settings.quota.full')

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-4">
      <dt className="flex items-center gap-2 text-[14px] font-medium text-ink">
        <Icon aria-hidden size={18} strokeWidth={1.8} className="shrink-0 text-pri" />
        {label}
      </dt>
      <dd aria-hidden={measurable} className="ml-auto flex flex-wrap items-baseline justify-end gap-x-2 text-[13px] text-t2">
        <span className={cn('text-xs', atLimit && 'font-medium text-amber-800 dark:text-amber-300')}>
          {status}
        </span>
        <span>
          <strong className="text-[20px] font-semibold leading-7 text-ink">{count}</strong>
          {' / '}<span className={cn(unlimited && 'text-lg leading-none text-pri')}>{max}</span> {unit}
        </span>
      </dd>
      {/* 只对有界额度画用量。超限保留原数值，图形和无障碍范围止于上限。 */}
      {measurable && (
        <dd className="mt-1.5 w-full">
          <div
            role="meter"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={limit}
            aria-valuenow={Math.min(used, limit)}
            aria-valuetext={`${status} ${used} / ${limit} ${unit}`}
            className="h-1.5 overflow-hidden rounded-full bg-priS"
          >
            <div
              className={cn('h-full rounded-full', atLimit ? 'bg-amber-700 dark:bg-amber-400' : 'bg-pri')}
              style={{ width: `${Math.min(used / limit, 1) * 100}%` }}
            />
          </div>
        </dd>
      )}
    </div>
  )
}
