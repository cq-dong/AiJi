import { Check } from 'lucide-react'
import { useT } from '@/app/i18n/useT'
import type { Category, Entry, EntryAi, MediaAnchor } from '@/domain/types'
import { mediaLabelKey } from '@/app/i18n/media'
import { Chip, cn } from '@/ui/components'
import { accentTone, formatRelativeTime, highlightParts, modality, searchPreview } from './helpers'

interface SearchResultCardProps {
  entry: Entry
  ai?: EntryAi
  category?: Category
  now: Date
  onClick: (media?: MediaAnchor) => void
  selected?: boolean
  disabled?: boolean
  /** 当前查询词——命中片段高亮（priS 底 pri 字）。空串不高亮。 */
  query?: string
}

// 高亮段渲染：命中词包 <mark>（bg-priS/text-pri，与 chip 同族视觉）。
function Highlight({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>
  const segs = highlightParts(text, query)
  return (
    <>
      {segs.map((s, i) =>
        s.match ? (
          <mark key={i} className="rounded-[3px] bg-priS px-0.5 font-medium text-pri">
            {s.text}
          </mark>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  )
}

export function SearchResultCard({ entry, ai, category, now, onClick, selected, disabled, query = '' }: SearchResultCardProps) {
  // 订阅语言切换：本卡片的翻译文案走 helpers（formatRelativeTime/modality）里的模块级 t()，
  // 组件本身不直接调 t，但需在语言变更时重渲以重算这些 helper 输出。
  const t = useT()
  const title = entry.title || ai?.titleSuggestion
  const { text: preview, media } = searchPreview(entry, ai, query)
  const type = media ? t(media.group === 'images' ? 'search.modality.image' : 'search.modality.video') : modality(entry)
  return (
    <button
      type="button"
      onClick={() => onClick(media)}
      aria-pressed={selected}
      disabled={disabled}
      className={cn(
        'group relative flex w-full scroll-mt-20 flex-col gap-1.5 rounded-card border p-4 text-left transition-colors focus-visible:ring-2 focus-visible:ring-pri/40 disabled:cursor-default',
        selected === undefined ? 'border-brd/80 bg-card shadow-card hover:border-t3/30' : 'pl-12',
        selected === false && 'border-brd/80 bg-card enabled:hover:border-pri/40',
        selected && 'border-pri/40 bg-priS/50',
      )}
    >
      {selected !== undefined && (
        <span
          aria-hidden="true"
          className={cn(
            'absolute left-3.5 top-4 grid size-5 place-items-center rounded-full border transition-colors',
            selected ? 'border-pri bg-pri text-card' : 'border-t3/60',
            disabled && 'border-brd bg-page',
          )}
        >
          {selected && <Check size={14} strokeWidth={2.5} />}
        </span>
      )}
      {(title || !preview) && (
        <span className="font-print line-clamp-1 text-[15px] leading-5 text-ink">
          <Highlight text={title || t('home.card.untitled')} query={query} />
        </span>
      )}
      {preview && (
        <span className={cn('line-clamp-2 leading-relaxed', title ? 'text-[13px] text-t2' : 'text-[14px] text-ink')}>
          {media && <span className="mr-1.5 font-medium text-pri">{t(mediaLabelKey(media))}</span>}
          <Highlight text={preview} query={query} />
        </span>
      )}
      <span className="mt-1 flex max-w-full flex-wrap items-center gap-2">
        {category && <Chip tone={accentTone(category.accent)} className="max-w-full"><span className="truncate">{category.label}</span></Chip>}
        <span className="text-[11px] tabular-nums text-t3">
          {formatRelativeTime(entry.createdAt, now)} · {type}
        </span>
      </span>
    </button>
  )
}
