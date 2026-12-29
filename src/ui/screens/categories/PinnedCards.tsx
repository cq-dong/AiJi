import { useNavigate } from 'react-router-dom'
import { Lock, PenLine, Trash2 } from 'lucide-react'
import { useT } from '@/app/i18n/useT'

// Pinned special cards (倒序 = at top of 类别 view), above the category grid.
// 草稿 → /drafts, 回收站 → /trash, 私密空间 → /private. Distinctive bg-priS styling.
interface PinnedCardsProps {
  draftCount: number
  trashCount: number
}

export function PinnedCards({ draftCount, trashCount }: PinnedCardsProps) {
  const navigate = useNavigate()
  const t = useT()
  return (
    <div className="grid grid-cols-3 gap-2">
      <button
        type="button"
        onClick={() => navigate('/drafts')}
        className="flex flex-col items-start gap-1.5 rounded-card border border-pri/10 bg-gradient-to-br from-priS to-priS/60 p-2.5 text-left shadow-sm transition-all duration-base ease-out hover:border-pri/25 hover:shadow-card active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
      >
        <span className="grid size-8 place-items-center rounded-btn bg-pri/12 text-pri">
          <PenLine size={15} strokeWidth={2} aria-hidden="true" />
        </span>
        <div className="min-w-0 w-full">
          <p className="truncate text-[13px] font-semibold text-ink">{t('categories.pinned.drafts')}</p>
          <p className="truncate text-[10.5px] text-t3">{t('categories.pinned.draftsHint', { count: draftCount })}</p>
        </div>
      </button>
      <button
        type="button"
        onClick={() => navigate('/trash')}
        className="flex flex-col items-start gap-1.5 rounded-card border border-pri/10 bg-gradient-to-br from-priS to-priS/60 p-2.5 text-left shadow-sm transition-all duration-base ease-out hover:border-pri/25 hover:shadow-card active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
      >
        <span className="grid size-8 place-items-center rounded-btn bg-pri/12 text-pri">
          <Trash2 size={15} strokeWidth={2} aria-hidden="true" />
        </span>
        <div className="min-w-0 w-full">
          <p className="truncate text-[13px] font-semibold text-ink">{t('categories.pinned.trash')}</p>
          <p className="truncate text-[10.5px] text-t3">{t('categories.pinned.trashHint', { count: trashCount })}</p>
        </div>
      </button>
      <button
        type="button"
        onClick={() => navigate('/private')}
        className="flex flex-col items-start gap-1.5 rounded-card border border-pri/10 bg-gradient-to-br from-priS to-priS/60 p-2.5 text-left shadow-sm transition-all duration-base ease-out hover:border-pri/25 hover:shadow-card active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
      >
        <span className="grid size-8 place-items-center rounded-btn bg-pri/12 text-pri">
          <Lock size={15} strokeWidth={2} aria-hidden="true" />
        </span>
        <div className="min-w-0 w-full">
          <p className="truncate text-[13px] font-semibold text-ink">{t('private.title')}</p>
          <p className="truncate text-[10.5px] text-t3">{t('private.hintLocked')}</p>
        </div>
      </button>
    </div>
  )
}
