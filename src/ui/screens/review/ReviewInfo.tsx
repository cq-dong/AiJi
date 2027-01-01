import { Sheet } from '@/ui/components'
import { useT } from '@/app/i18n/useT'
import { visibleNote } from '@/app/focusChat'
import { entryTexts } from '@/domain/mediaEvidence'
import { modalityLabel } from '../home/helpers'
import type { useDailyReview } from '@/app/useDailyReview'

export function ReviewInfo({ daily, close }: { daily: ReturnType<typeof useDailyReview>; close: () => void }) {
  const t = useT()
  const paused = daily.paused.filter(row => visibleNote(row.entry))
  return <Sheet title={t('review.how')} onClose={close}>
    <div className="pb-3 text-[15px] leading-7 text-t2">
      <p>{t('review.approach')}</p>
      <p className="mt-2">{t('review.local')}</p>
      {paused.length > 0 && <section className="mt-6">
        <h2 className="font-print text-[17px] text-ink">{t('review.paused')}</h2>
        {paused.map(({ entry, remaining }) => {
          const title = entry.title?.trim() || entryTexts(entry)[0]?.text.trim().slice(0, 96) || modalityLabel(entry.parts)
          return <div key={entry.id} className="flex items-center gap-4 border-b border-brd py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-ink" dir="auto">{title}</p>
              <p className="text-xs">{t(remaining === 1 ? 'review.tomorrow' : 'review.remaining', { remaining })}</p>
            </div>
            <button type="button" className="min-h-11 text-sm text-pri" onClick={() => daily.restore(entry.id)}
              aria-label={t('review.restoreNamed', { title })}>{t('review.restore')}</button>
          </div>
        })}
      </section>}
    </div>
  </Sheet>
}
