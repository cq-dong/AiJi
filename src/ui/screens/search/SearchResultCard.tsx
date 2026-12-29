import { useT } from '@/app/i18n/useT'
import type { Category, Entry, EntryAi, MediaAnchor } from '@/domain/types'
import { mediaLabelKey } from '@/app/i18n/media'
import { Chip } from '@/ui/components'
import { accentTone, formatRelativeTime, highlightParts, modality, searchPreview } from './helpers'

interface SearchResultCardProps {
  entry: Entry
  ai?: EntryAi
  category?: Category
  now: Date
  onClick: (media?: MediaAnchor) => void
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

export function SearchResultCard({ entry, ai, category, now, onClick, query = '' }: SearchResultCardProps) {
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
      className="group flex w-full cursor-pointer rounded-card border border-brd/80 bg-card text-left shadow-card flex-col gap-1.5 p-4 transition-all duration-base ease-out hover:border-t3/30 hover:shadow-cardHover active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
    >
      {(title || !preview) && (
        <span className="line-clamp-1 text-[13px] font-semibold text-ink transition-colors duration-base group-hover:text-pri">
          <Highlight text={title || t('home.card.untitled')} query={query} />
        </span>
      )}
      {preview && (
        <span className="line-clamp-2 break-words text-[12px] leading-relaxed text-t2">
          {media && <span className="mr-1.5 font-medium text-pri">{t(mediaLabelKey(media))}</span>}
          <Highlight text={preview} query={query} />
        </span>
      )}
      <span className="mt-1 flex items-center gap-2">
        {category && <Chip tone={accentTone(category.accent)}>{category.label}</Chip>}
        <span className="text-[11px] tabular-nums text-t3">
          {formatRelativeTime(entry.createdAt, now)} · {type}
        </span>
      </span>
    </button>
  )
}
