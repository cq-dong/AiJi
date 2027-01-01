import { useMemo, useState, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { getCurrentOwner } from '@/app/currentOwner'
import { focusAnalysis } from '@/app/focusChat'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import type { Entry } from '@/domain/types'
import { cn } from '@/ui/components'
import { formatDateTime } from '../detail/helpers'
import { buildSearchIndex, modality, searchPattern } from '../search/helpers'
import { SearchBar } from '../search/SearchBar'
import { noteCopy, type useNoteSelection } from './noteHelpers'

export function NoteSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="library-search flex min-w-0">
      <SearchBar value={value} onChange={onChange} />
    </div>
  )
}

function useMatches(entries: Entry[], query: string) {
  const ai = useUiStore(s => s.aiByEntry)
  const tags = useUiStore(s => s.tags)
  const categories = useUiStore(s => s.categories)
  const searching = !!query
  const index = useMemo(() => {
    if (!searching) return []
    const owner = getCurrentOwner()
    const owned = (item: { ownerId?: string }) => !item.ownerId || item.ownerId === owner
    return buildSearchIndex(entries, categories.filter(owned), tags.filter(owned), ai)
  }, [entries, categories, tags, ai, searching])
  return useMemo(() => {
    if (!query) return entries
    const pattern = searchPattern(query)
    // The search index is sorted by creation time. Preserve favorite/selection order.
    const matches = new Set(index.filter(row => pattern.test(row.searchText)).map(row => row.entry.id))
    return entries.filter(e => matches.has(e.id))
  }, [entries, index, query])
}

const PAGE_SIZE = 30

export function NoteList({ entries, query, selection, favorites, onOpen, action, compact, initialLimit }: {
  entries: Entry[]
  query: string
  selection?: ReturnType<typeof useNoteSelection>
  favorites?: boolean
  onOpen?: (id: string, limit: number) => void
  action?: (entry: Entry, label: string) => ReactNode
  compact?: boolean
  initialLimit?: number
}) {
  const t = useT()
  const ai = useUiStore(s => s.aiByEntry)
  const results = useMatches(entries, query.trim())
  const [limit, setLimit] = useState(initialLimit ?? PAGE_SIZE)
  const checked = new Set(selection?.ids)
  if (!results.length) {
    return (
      <div role="status" className="py-8 text-center">
        <p className="font-print text-[16px]">{t('library.noResults')}</p>
        <p className="mt-2 text-[13px] text-t2">{t('library.tryAgain')}</p>
      </div>
    )
  }
  return (
    <>
      <ul className="divide-y divide-brd">
        {results.slice(0, limit).map(entry => {
          const { title, body, label } = noteCopy(entry, focusAnalysis(entry, ai), query)
          const selected = checked.has(entry.id)
          const disabled = !!selection && !selected && checked.size >= selection.limit
          const date = favorites && entry.favoriteAt ? entry.favoriteAt : entry.createdAt
          return (
            <li key={entry.id} className="flex items-start gap-1">
              <button
                type="button"
                className={cn(
                  'flex min-h-11 min-w-0 flex-1 items-start gap-3 rounded-lg text-left active:bg-priS/50 disabled:opacity-60',
                  compact ? 'py-3' : 'py-4',
                )}
                onClick={() => selection ? selection.toggle(entry.id) : onOpen?.(entry.id, limit)}
                data-note-id={entry.id}
                disabled={disabled}
                aria-pressed={selection ? selected : undefined}
              >
                {selection && (
                  <span aria-hidden className={cn(
                    'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border',
                    selected ? 'border-pri bg-pri text-card' : 'border-t3/70',
                  )}>
                    {selected && <Check size={14} strokeWidth={2.5} />}
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  {(title || !body) && (
                    <span className={cn('font-print line-clamp-2 leading-6 text-ink', compact ? 'text-[15px]' : 'text-[17px]')}>
                      {title || t('home.card.untitled')}
                    </span>
                  )}
                  {body && (
                    <span className={cn(
                      compact ? 'line-clamp-1' : 'line-clamp-2',
                      title ? 'mt-1 text-[14px] leading-[1.65] text-t2' : 'text-[15px] leading-6 text-ink',
                    )}>{body}</span>
                  )}
                  <span className="mt-1.5 block text-[12px] leading-5 tabular-nums text-t2">
                    <time dateTime={date}>
                      {favorites ? t('library.favorited', { date: formatDateTime(date) }) : formatDateTime(date)}
                    </time>
                    {' · '}{modality(entry)}
                  </span>
                </span>
              </button>
              {!selection && action?.(entry, label)}
            </li>
          )
        })}
      </ul>
      {limit < results.length && (
        <button type="button" className="min-h-11 w-full text-sm text-pri"
          onClick={event => {
            event.currentTarget.previousElementSibling?.lastElementChild?.querySelector('button')?.focus({ preventScroll: true })
            setLimit(n => n + PAGE_SIZE)
          }}>
          {t('search.showMore')}
        </button>
      )}
    </>
  )
}
