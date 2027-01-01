import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, Sparkles, X } from 'lucide-react'
import { FOCUS_LIMIT } from '@/app/focusChat'
import { mediaLabelKey } from '@/app/i18n/media'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import { entryTexts } from '@/domain/mediaEvidence'
import { Sheet, useBackDismiss } from '@/ui/components'
import { formatRelativeTime, modality, previewText, type SearchResult } from './helpers'

function ReviewItem({ row: { entry, ai }, number, now, remove }: {
  row: SearchResult
  number: number
  now: Date
  remove: () => void
}) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const title = entry.title?.trim() || ai?.titleSuggestion?.trim()
  const preview = previewText(entry, ai)
  const label = title || preview || t('home.card.untitled')
  const shortLabel = Array.from(label.slice(0, 96)).slice(0, 48).join('')
  const blocks = expanded ? entryTexts(entry, ai) : []
  return (
    <li className="flex items-start gap-3 py-3">
      <span aria-hidden="true" className="font-print text-[14px] leading-6 tabular-nums text-pri">
        {String(number).padStart(2, '0')}
      </span>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={t('search.focus.view', { title: shortLabel })}
          onClick={() => setExpanded(!expanded)}
          className="group block min-h-11 w-full text-left"
        >
          <span className="font-print line-clamp-2 text-[15px] leading-6 text-ink group-aria-expanded:line-clamp-none">
            {expanded && !title && blocks.length ? t('home.card.untitled') : label}
          </span>
          {title && preview && !blocks.length && (
            <span className="mt-1 line-clamp-2 text-[13px] text-t2 group-aria-expanded:line-clamp-none">{preview}</span>
          )}
          <span className="mt-1 flex items-center gap-1 text-[11px] tabular-nums text-t3">
            {formatRelativeTime(entry.createdAt, now)} · {modality(entry)}
            <ChevronDown size={13} aria-hidden="true" className="group-aria-expanded:rotate-180" />
          </span>
        </button>
        {blocks.map(({ text, media }, i) => (
          <p key={i} className="mt-2 whitespace-pre-wrap text-[14px] leading-relaxed text-ink">
            {media && <span className="mr-1.5 text-[12px] text-pri">{t(mediaLabelKey(media))}</span>}
            {text}
          </p>
        ))}
      </div>
      <button
        type="button"
        aria-label={t('search.focus.remove', { title: shortLabel })}
        onClick={remove}
        className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-t2 active:bg-page"
      >
        <X size={17} aria-hidden="true" />
      </button>
    </li>
  )
}

interface FocusBarProps {
  selected: SearchResult[]
  now: Date
  onChange: (ids: string[] | null) => void
}

export function FocusBar({ selected, now, onChange }: FocusBarProps) {
  const t = useT()
  const navigate = useNavigate()
  const [panel, setPanel] = useState<'review' | 'failed'>()
  const exit = () => onChange(null)
  useBackDismiss(exit)

  const count = selected.length
  // Sync can invalidate the entire open sheet. A later pick must not reopen it.
  if (!count && panel) setPanel(undefined)
  const ids = selected.map(row => row.entry.id)
  const ask = (
    <button
      type="button"
      disabled={!count}
      onClick={() => {
        if (useUiStore.getState().startFocusChat(ids) === true) {
          navigate('/chat')
        } else {
          setPanel('failed')
        }
      }}
      className="flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-pri px-3.5 text-[13px] font-medium text-card transition-colors enabled:active:brightness-95 disabled:bg-page disabled:text-t3"
    >
      <Sparkles size={15} aria-hidden="true" />
      {t('search.focus.ask')}
    </button>
  )

  return (
    <>
      <div className="sticky top-0 z-10 -mx-4 border-b border-brd bg-[var(--folio-paper)] px-4 py-1.5">
        <div className="search-focus-actions flex flex-wrap items-center justify-between gap-x-2 text-[13px]">
          <button
            type="button"
            aria-haspopup="dialog"
            disabled={!count}
            onClick={() => setPanel('review')}
            className="flex min-h-11 items-center gap-1 text-pri disabled:text-t2"
          >
            <span aria-live="polite" className="font-medium tabular-nums">
              {t('search.focus.selected', { count, limit: FOCUS_LIMIT })}
            </span>
            {!!count && <ChevronDown size={15} aria-hidden="true" />}
          </button>
          <button type="button" onClick={exit} className="ml-auto min-h-11 min-w-11 text-t2">
            {t('search.focus.exit')}
          </button>
          {ask}
        </div>
        {panel === 'failed' && <p role="alert" className="pb-1 text-[12px] text-catFail">{t('search.focus.failed')}</p>}
      </div>

      {panel === 'review' && count > 0 && createPortal(
        <Sheet
          title={t('search.focus.review', { count })}
          onClose={() => setPanel(undefined)}
          footer={<>
            <button
              type="button"
              onClick={() => onChange([])}
              className="mr-auto min-h-11 text-[13px] text-t2"
            >
              {t('search.focus.clear')}
            </button>
            {ask}
          </>}
        >
          <ol className="divide-y divide-brd">
            {selected.map((row, i) => (
              <ReviewItem
                key={row.entry.id}
                row={row}
                number={i + 1}
                now={now}
                remove={() => onChange(ids.filter(id => id !== row.entry.id))}
              />
            ))}
          </ol>
        </Sheet>,
        document.body,
      )}
    </>
  )
}
