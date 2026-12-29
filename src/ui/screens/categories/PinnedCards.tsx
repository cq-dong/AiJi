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
    <div className="folio-pin-grid">
      <button
        type="button"
        onClick={() => navigate('/drafts')}
        className="folio-pin-card transition active:scale-[0.98]"
      >
        <span className="folio-pin-icon">
          <PenLine size={15} strokeWidth={2} aria-hidden="true" />
        </span>
        <div className="min-w-0 w-full">
          <p className="folio-pin-title">{t('categories.pinned.drafts')}</p>
          <p className="folio-pin-hint">{t('categories.pinned.draftsHint', { count: draftCount })}</p>
        </div>
      </button>
      <button
        type="button"
        onClick={() => navigate('/trash')}
        className="folio-pin-card transition active:scale-[0.98]"
      >
        <span className="folio-pin-icon">
          <Trash2 size={15} strokeWidth={2} aria-hidden="true" />
        </span>
        <div className="min-w-0 w-full">
          <p className="folio-pin-title">{t('categories.pinned.trash')}</p>
          <p className="folio-pin-hint">{t('categories.pinned.trashHint', { count: trashCount })}</p>
        </div>
      </button>
      <button
        type="button"
        onClick={() => navigate('/private')}
        className="folio-pin-card transition active:scale-[0.98]"
      >
        <span className="folio-pin-icon">
          <Lock size={15} strokeWidth={2} aria-hidden="true" />
        </span>
        <div className="min-w-0 w-full">
          <p className="folio-pin-title">{t('private.title')}</p>
          <p className="folio-pin-hint">{t('private.hintLocked')}</p>
        </div>
      </button>
    </div>
  )
}
