import { useId, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import {
  AudioLines, Check, ChevronRight, CircleAlert, CircleCheck, Image, Images, KeyRound,
  MessageSquareText, TicketCheck, type LucideIcon,
} from 'lucide-react'
import { Button, Sheet, cn } from '@/ui/components'
import { useAccountStore } from '@/app/accountStore'
import { useQuotaStore } from '@/app/quotaStore'
import { useT } from '@/app/i18n/useT'
import { localizeError } from '@/app/i18n/errorText'
import { PLAN_TIERS } from '@/domain/plan'
import './planSheets.css'

interface Feedback {
  action: string
  error: boolean
  message: string
}

function Result({ feedback, id }: { feedback: Feedback; id?: string }) {
  const Icon = feedback.error ? CircleAlert : CircleCheck
  return (
    <p
      id={id}
      role={feedback.error ? 'alert' : 'status'}
      className={cn(
        'mt-2 flex items-start gap-1.5 text-[13px] leading-5',
        feedback.error ? 'text-red-700 dark:text-red-300' : 'text-pri',
      )}
    >
      <Icon size={16} aria-hidden className="mt-0.5 shrink-0" />
      {feedback.message}
    </p>
  )
}

function expiryDate(iso?: string) {
  if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return ''
  return iso.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? ''
}

export function PlansSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const account = useAccountStore((s) => s.account)
  const upgradePlan = useAccountStore((s) => s.upgradePlan)
  const redeemCode = useAccountStore((s) => s.redeemCode)
  const refreshQuota = useQuotaStore((s) => s.refresh)
  const t = useT()
  const inputId = useId()
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [choice, setChoice] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [redeemCodeInput, setRedeemCodeInput] = useState('')

  // 试用期也可能得到无限额度。当前档位以账号为准，不能从配额反推。
  const currentId = account?.plan === 'paid' ? account.paidPlanId : account?.plan
  const until = account?.plan === 'paid' ? expiryDate(account.paidExpiresAt) : ''
  const busy = pending !== null
  const redeemFeedback = feedback?.action === 'redeem' ? feedback : null

  async function onUpgrade(id: string) {
    if (busy) return
    setChoice(null)
    setPending(id)
    setFeedback(null)
    try {
      await upgradePlan(id)
      await refreshQuota()
      setFeedback({ action: id, error: false, message: t('settings.plan.success') })
    } catch (e) {
      setFeedback({ action: id, error: true, message: localizeError(e) })
    } finally {
      setPending(null)
    }
  }

  async function onRedeem() {
    const code = redeemCodeInput.trim()
    if (busy || !code) return
    setPending('redeem')
    setFeedback(null)
    try {
      await redeemCode(code)
      await refreshQuota()
      const updated = useAccountStore.getState().account
      const id = updated?.paidPlanId
      const date = expiryDate(updated?.paidExpiresAt)
      const message = date && (id === 'monthly' || id === 'yearly')
        ? t('settings.redeemSuccess', { plan: planName(id), date })
        : t('settings.plan.redeemed')
      setFeedback({ action: 'redeem', error: false, message })
      setRedeemCodeInput('')
    } catch (e) {
      setFeedback({ action: 'redeem', error: true, message: localizeError(e) })
    } finally {
      setPending(null)
    }
  }

  function planName(id: string): string {
    if (id === 'free') return t('settings.planFree')
    if (id === 'monthly') return t('settings.planMonthly')
    return t('settings.planYearly')
  }

  function planFeatures(id: string): [LucideIcon, string][] {
    if (id === 'free')
      return [
        [MessageSquareText, t('settings.featFreeLlm')],
        [AudioLines, t('settings.featFreeStt')],
        [KeyRound, t('settings.featFreeKey')],
        [Image, t('settings.featFreeVision')],
      ]
    if (id === 'monthly')
      return [
        [MessageSquareText, t('settings.featMonthlyLlm')],
        [AudioLines, t('settings.featMonthlyStt')],
        [Images, t('settings.featMonthlyVision')],
      ]
    return [
      [MessageSquareText, t('settings.featYearlyLlm')],
      [AudioLines, t('settings.featYearlyStt')],
      [CircleCheck, t('settings.featYearlyAll')],
    ]
  }

  // The upgrade endpoint applies the new plan and replaces the previous expiry.
  // Opening a plan or dismissing this prompt must never send that request.
  if (open && choice) {
    const chosen = PLAN_TIERS.find(tier => tier.id === choice)
    return (
      <Sheet title={t('settings.plan.confirmTitle')} onClose={() => setChoice(null)}>
        <div className="plan-paper flex items-center justify-between gap-2 rounded-card px-4 py-4">
          <strong className="font-print text-[19px]">{planName(choice)}</strong>
          {chosen && <span className="text-[17px] tabular-nums">¥{chosen.price / 100}</span>}
        </div>
        <p className="text-[14px] leading-relaxed text-t2">{t('settings.plan.switch', { plan: planName(choice) })}</p>
        <div className="flex gap-2">
          <Button variant="secondary" size="lg" className="flex-1 px-2" onClick={() => setChoice(null)}>{t('common.cancel')}</Button>
          <Button size="lg" className="flex-1 px-2" onClick={() => void onUpgrade(choice)}>{t('settings.plan.confirm')}</Button>
        </div>
      </Sheet>
    )
  }
  return (
    <AnimatePresence>
      {open && (
        <Sheet title={t('settings.plans')} onClose={onClose} dismissible={!busy}>
          <div className="plan-sheet pt-1">
            {PLAN_TIERS.map(({ id }) => {
              const plan = planName(id)
              const current = id === currentId
              return (
                <section
                  key={id}
                  aria-current={current ? 'true' : undefined}
                  className={cn('plan-tier px-3.5 pb-4 pt-2', current && 'plan-paper rounded-card')}
                >
                  <div className="flex min-h-11 items-center justify-between gap-x-2">
                    <div className="min-w-0 py-1.5">
                      <h3 className={cn('font-print flex items-center gap-2 text-[17px] leading-6', current ? 'text-pri' : 'text-ink')}>
                        {current && (
                          <span className="plan-bookmark" aria-hidden><Check size={14} strokeWidth={2.6} /></span>
                        )}
                        {current ? t('settings.currentPlan', { plan }) : plan}
                      </h3>
                      {current && until && (
                        <p className="mt-1 text-xs leading-5 text-t2">
                          {t('settings.plan.until')} <time dateTime={until} className="tabular-nums">{until}</time>
                        </p>
                      )}
                    </div>
                    {id !== 'free' && !current && (
                      <Button
                        type="button"
                        variant="ghost"
                        className="-mr-2 h-auto min-h-11 max-w-[46%] shrink-0 px-2 text-[13px]"
                        disabled={busy}
                        aria-busy={pending === id}
                        aria-label={t('settings.plan.choose') + ' · ' + plan}
                        onClick={() => { setFeedback(null); setChoice(id) }}
                      >
                        {pending === id ? t('settings.upgrading') : t('settings.plan.choose')}
                        <ChevronRight size={15} className="shrink-0" aria-hidden />
                      </Button>
                    )}
                  </div>
                  <ul className="plan-benefits mt-1 text-[13px] leading-5 text-t2">
                    {planFeatures(id).map(([Icon, feature]) => (
                      <li key={feature} className="flex items-start gap-1.5">
                        <Icon size={15} strokeWidth={1.8} aria-hidden className="mt-0.5 shrink-0 text-pri" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                  {feedback?.action === id && <Result feedback={feedback} />}
                </section>
              )
            })}

            <form
              className="mt-2 border-t border-dashed border-t3/40 pt-4"
              onSubmit={(event) => {
                event.preventDefault()
                void onRedeem()
              }}
            >
              <label htmlFor={inputId} className="flex items-center gap-2 text-sm font-medium text-ink">
                <TicketCheck size={18} aria-hidden className="text-pri" />
                {t('settings.redeemCode')}
              </label>
              <div className="plan-code mt-2">
                <input
                  id={inputId}
                  value={redeemCodeInput}
                  onChange={(e) => {
                    setRedeemCodeInput(e.target.value.toUpperCase())
                    if (feedback?.action === 'redeem') setFeedback(null)
                  }}
                  placeholder={t('settings.redeemCodePlaceholder')}
                  aria-label={t('settings.redeemCode')}
                  aria-describedby={redeemFeedback ? `${inputId}-result` : undefined}
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                  readOnly={pending === 'redeem'}
                  className="h-11 min-w-0 rounded-btn border border-brd bg-page px-3 text-base text-ink placeholder:text-[13px] placeholder:text-t2 focus:border-pri focus:outline-none focus:ring-2 focus:ring-pri/20"
                />
                <Button
                  type="submit"
                  size="lg"
                  className="h-auto min-h-11 px-4 shadow-none"
                  disabled={busy || !redeemCodeInput.trim()}
                  aria-busy={pending === 'redeem'}
                >
                  {pending === 'redeem' ? t('common.loading') : t('settings.plan.redeem')}
                </Button>
              </div>
              {redeemFeedback && <Result id={`${inputId}-result`} feedback={redeemFeedback} />}
            </form>
          </div>
        </Sheet>
      )}
    </AnimatePresence>
  )
}
