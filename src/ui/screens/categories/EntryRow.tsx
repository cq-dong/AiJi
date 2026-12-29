import { useNavigate } from 'react-router-dom'
import type { Category, Entry, EntryAi } from '@/domain/types'
import { Card, Chip, cn } from '@/ui/components'
import { useT } from '@/app/i18n/useT'
import { firstText, modalityLabel, timeLabel } from './helpers'

type Accent = Category['accent']

const BAR: Record<NonNullable<Accent>, string> = {
  catIdea: 'bg-catIdea',
  catProject: 'bg-catProject',
  catPending: 'bg-catPending',
  catFail: 'bg-catFail',
}

const CHIP_TONE: Record<NonNullable<Accent>, 'idea' | 'project' | 'pending' | 'fail'> = {
  catIdea: 'idea',
  catProject: 'project',
  catPending: 'pending',
  catFail: 'fail',
}

// Compact entry row: accent bar + title + preview + time + category chip.
// Shared across TimeLens / FacetLens / CategoryDetail so rendering is consistent.
interface EntryRowProps {
  entry: Entry
  ai?: EntryAi
  category?: Category
}

export function EntryRow({ entry, ai, category }: EntryRowProps) {
  const navigate = useNavigate()
  const t = useT()
  const title = entry.title || ai?.titleSuggestion || firstText(entry.parts) || t('categories.entry.untitled')
  const preview = firstText(entry.parts)
  const bar = category?.accent ? BAR[category.accent] : 'bg-t3'
  const tone = category?.accent ? CHIP_TONE[category.accent] : 'default'

  return (
    <Card
      role="button"
      tabIndex={0}
      onClick={() => navigate(`/detail/${entry.id}`)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          navigate(`/detail/${entry.id}`)
        }
      }}
      padded={false}
      className="relative cursor-pointer p-3 pl-4 shadow-card transition-all duration-base ease-out hover:border-t3/30 hover:shadow-cardHover active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card animate-fade-in-up"
    >
      <span className={cn('absolute left-0 top-0 bottom-0 w-1 rounded-l-card', bar)} />
      <h3 className="line-clamp-1 text-[14px] font-medium leading-tight text-ink">{title}</h3>
      {preview && preview !== title && (
        <p className="mt-0.5 line-clamp-1 text-[12px] leading-tight text-t2">{preview}</p>
      )}
      <div className="mt-1.5 flex items-center gap-1.5">
        {category && <Chip tone={tone}>{category.label}</Chip>}
        <span className="ml-auto text-[11px] text-t3">
          {timeLabel(entry.createdAt)} · {modalityLabel(entry.parts)}
        </span>
      </div>
    </Card>
  )
}
