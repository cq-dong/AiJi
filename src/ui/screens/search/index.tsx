import { useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Clock, SlidersHorizontal } from 'lucide-react'
import { cn, EmptyState, Skeleton } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { getCurrentOwner } from '@/app/currentOwner'
import { detailPath } from '@/domain/mediaEvidence'
import type { MediaAnchor } from '@/domain/types'
import { useT } from '@/app/i18n/useT'
import { SearchBar } from './SearchBar'
import { SearchResultCard } from './SearchResultCard'
import { useRecentSearches } from './useRecentSearches'
import {
  EMPTY_FILTERS,
  filterResults,
  MODALITY_CHIPS,
  moodChipsFrom,
  QUICK_DATE_CHIPS,
  buildSearchIndex,
  searchPattern,
  type SearchFilters,
  type SearchResult,
} from './helpers'

function DocIcon() {
  return (
    <div className="grid size-24 place-items-center rounded-full bg-priS">
      <svg viewBox="0 0 24 24" fill="none" className="size-10 text-pri" aria-hidden="true">
        <path d="M6 3h8l4 4v14H6z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M14 3v4h4" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M9 12h6M9 16h6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </div>
  )
}

function EmptySearch({
  onPick,
  suggestions,
  recents,
  onClearRecents,
}: {
  onPick: (s: string) => void
  suggestions: string[]
  recents: string[]
  onClearRecents: () => void
}) {
  const t = useT()
  return (
    <div className="mt-2 animate-fade-in-up">
      <div className="flex items-center justify-between">
        <p className="text-[13px] font-semibold text-ink">{t('search.recentTitle')}</p>
        {recents.length > 0 && (
          <button
            type="button"
            onClick={onClearRecents}
            className="min-h-8 cursor-pointer px-2 text-[11px] font-medium text-t3 transition duration-base ease-out hover:text-t2 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            {t('search.recentClear')}
          </button>
        )}
      </div>
      {recents.length === 0 ? (
        <p className="mt-3 text-[12px] text-t3">{t('search.recentEmpty')}</p>
      ) : (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {recents.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => onPick(r)}
              className="flex min-h-10 cursor-pointer items-center gap-1.5 rounded-chip border border-brd/80 bg-card px-3.5 text-[12px] font-medium text-t2 shadow-sm transition-all duration-base ease-out hover:border-pri/30 hover:text-pri active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            >
              <Clock size={12} strokeWidth={2.2} className="text-t3" />
              {r}
            </button>
          ))}
        </div>
      )}
      {suggestions.length > 0 && (
        <>
          <p className="mt-6 text-[11px] font-medium uppercase tracking-[0.06em] text-t3">{t('search.tryLabel')}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => onPick(s)}
                className="min-h-10 cursor-pointer rounded-chip border border-brd/80 bg-card px-4 text-[12px] font-medium text-pri shadow-sm transition-all duration-base ease-out hover:border-pri/30 hover:shadow-glowPriSm active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
              >
                {s}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

interface ChipRowProps {
  label: string
  chips: ReadonlyArray<{ slug: string; label: string }>
  active: string
  onPick: (slug: string) => void
}

function ChipRow({ label, chips, active, onPick }: ChipRowProps) {
  const t = useT()
  return (
    <div className="flex items-center gap-2">
      <span className="shrink-0 text-[11px] font-medium text-t3">{label}</span>
      <div role="group" aria-label={label} className="flex min-w-0 gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <button
          type="button"
          onClick={() => onPick('all')}
          aria-pressed={active === 'all'}
          className={cn(
            'min-h-9 shrink-0 cursor-pointer rounded-full border px-3.5 text-[12px] font-medium transition-all duration-base ease-out active:scale-95 focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
            active === 'all'
              ? 'border-transparent bg-pri text-card shadow-glowPriSm'
              : 'border-brd/80 bg-card text-t2 shadow-sm hover:border-t3/40',
          )}
        >
          {t('search.filter.all')}
        </button>
        {chips.map((c) => (
          <button
            key={c.slug}
            type="button"
            onClick={() => onPick(c.slug)}
            aria-pressed={active === c.slug}
            className={cn(
              'min-h-9 shrink-0 cursor-pointer rounded-full border px-3.5 text-[12px] font-medium transition-all duration-base ease-out active:scale-95 focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
              active === c.slug
                ? 'border-transparent bg-pri text-card shadow-glowPriSm'
                : 'border-brd/80 bg-card text-t2 shadow-sm hover:border-t3/40',
            )}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  )
}

const RESULT_PAGE_SIZE = 30

interface SearchVisit {
  owner: string
  query: string
  filters: SearchFilters
  filtersOpen: boolean
  visibleCount: number
  openedId: string
  scrollTop: number
}

function Results({ results, now, query, restored, onOpen }: {
  results: SearchResult[]
  now: Date
  query: string
  restored?: SearchVisit
  onOpen: (result: SearchResult, visibleCount: number, scrollTop: number, media?: MediaAnchor) => void
}) {
  const t = useT()
  const [limit, setLimit] = useState(restored?.visibleCount ?? RESULT_PAGE_SIZE)
  const listRef = useRef<HTMLDivElement>(null)
  const didRestore = useRef(false)

  useLayoutEffect(() => {
    if (!restored || didRestore.current) return
    const position = results.findIndex((result) => result.entry.id === restored.openedId)
    const button = position < limit ? listRef.current?.children[position] : undefined
    didRestore.current = true
    if (button instanceof HTMLButtonElement) button.focus({ preventScroll: true })
    const scroller = listRef.current?.closest('main')
    if (scroller) scroller.scrollTop = restored.scrollTop
  }, [limit, restored, results])

  return (
    <div ref={listRef} className="flex flex-col gap-3">
      {results.slice(0, limit).map((r) => (
        <SearchResultCard
          key={r.entry.id}
          {...r}
          now={now}
          query={query}
          onClick={media => onOpen(r, limit, listRef.current?.closest('main')?.scrollTop ?? 0, media)}
        />
      ))}
      {limit < results.length && (
        <button
          type="button"
          onClick={(e) => {
            // Keep keyboard focus at the previous end of the list as it grows.
            const previous = e.currentTarget.previousElementSibling
            if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
            setLimit(limit + RESULT_PAGE_SIZE)
          }}
          className="min-h-11 rounded-btn border border-brd bg-card px-4 text-[13px] font-medium text-pri focus-visible:ring-2 focus-visible:ring-pri/40"
        >
          {t('search.showMore')}
        </button>
      )}
    </div>
  )
}

export default function Search() {
  const navigate = useNavigate()
  const location = useLocation()
  const t = useT()
  const [restored, setRestored] = useState(() => {
    const saved = (location.state as { searchVisit?: SearchVisit } | null)?.searchVisit
    return saved?.owner === getCurrentOwner() ? saved : undefined
  })
  const [query, setQuery] = useState(restored?.query ?? '')
  const [filters, setFilters] = useState<SearchFilters>(restored?.filters ?? EMPTY_FILTERS)
  const [filtersOpen, setFiltersOpen] = useState(restored?.filtersOpen ?? false)
  const filterPanelId = useId()
  const { recents, addRecent, clearRecents } = useRecentSearches()

  const keyword = query.trim()
  const hasQuery = keyword.length > 0

  const entries = useUiStore((s) => s.entries)
  const categories = useUiStore((s) => s.categories)
  const tags = useUiStore((s) => s.tags)
  const aiByEntry = useUiStore((s) => s.aiByEntry)

  const suggestions = useMemo(
    () => [...new Set([
      ...categories.slice(0, 4).map((c) => c.label),
      ...tags.slice(0, 2).map((tag) => tag.label),
    ])],
    [categories, tags],
  )

  const catChips = useMemo(
    () => categories.map((c) => ({ slug: c.slug, label: c.label })),
    [categories],
  )
  const tagChips = useMemo(
    () => tags.map((t) => ({ slug: t.slug, label: t.label })),
    [tags],
  )
  const moodChips = useMemo(() => moodChipsFrom(aiByEntry), [aiByEntry])

  const invalidDates = !!filters.dateFrom && !!filters.dateTo && filters.dateFrom > filters.dateTo
  const hasDate = filters.date !== 'all' &&
    (filters.date !== 'custom' || (!!filters.dateFrom && !!filters.dateTo && !invalidDates))
  const filterCount = [filters.category, filters.tag, filters.mood, filters.modality]
    .filter((value) => value !== 'all').length + Number(hasDate)
  const showResults = hasQuery || filterCount > 0
  const [now] = useState(() => new Date())
  const deferredQuery = useDeferredValue(keyword)
  const searchPending = deferredQuery !== keyword

  const index = useMemo(
    () => buildSearchIndex(entries, categories, tags, aiByEntry),
    [entries, categories, tags, aiByEntry],
  )
  const matches = useMemo(() => {
    if (!deferredQuery) return index
    const pattern = searchPattern(deferredQuery)
    return index.filter((row) => pattern.test(row.searchText))
  }, [deferredQuery, index])
  const results = useMemo(
    () => showResults
      ? filterResults(matches, invalidDates ? { ...filters, date: 'all' } : filters, aiByEntry, now)
      : [],
    [showResults, matches, filters, invalidDates, aiByEntry, now],
  )

  const openResult = (r: SearchResult, visibleCount: number, scrollTop: number, media?: MediaAnchor) => {
    addRecent(keyword)
    // Replace the search history entry before opening detail. Keep query text out of the URL.
    const searchVisit: SearchVisit = {
      owner: getCurrentOwner(), query, filters, filtersOpen,
      visibleCount, openedId: r.entry.id, scrollTop,
    }
    navigate(location.pathname + location.search + location.hash, { replace: true, state: { searchVisit } })
    navigate(detailPath(r.entry.id, media))
  }

  const changeQuery = (value: string) => {
    setRestored(undefined)
    setQuery(value)
  }

  const updateFilters = (update: (prev: SearchFilters) => SearchFilters) => {
    setRestored(undefined)
    setFilters(update)
  }
  const setFilter = (key: keyof SearchFilters) => (slug: string) => {
    updateFilters((prev) => ({ ...prev, [key]: slug }))
  }
  const pickQuickDate = (slug: string) => {
    updateFilters((prev) => ({ ...prev, date: slug, dateFrom: '', dateTo: '' }))
  }
  const setCustomFrom = (v: string) => {
    updateFilters((prev) => ({ ...prev, date: 'custom', dateFrom: v }))
  }
  const setCustomTo = (v: string) => {
    updateFilters((prev) => ({ ...prev, date: 'custom', dateTo: v }))
  }
  const clearFilters = () => updateFilters(() => EMPTY_FILTERS)

  // Modality / date chip labels are i18n keys on the static arrays; resolve them
  // here each render so they follow the active language (helpers can't, they
  // run before the store hydrates and `t` would freeze the first-seen language).
  const modalityChips = MODALITY_CHIPS.map((c) => ({ slug: c.slug, label: t(c.label) }))
  const dateChips = QUICK_DATE_CHIPS.map((c) => ({ slug: c.slug, label: t(c.label) }))

  return (
    <div className="px-4 pb-6 pt-4">
      <div className="flex items-center gap-2">
        <SearchBar value={query} onChange={changeQuery} onSubmit={() => addRecent(keyword)} />
        <button
          type="button"
          aria-expanded={filtersOpen}
          aria-controls={filterPanelId}
          onClick={() => setFiltersOpen((open) => !open)}
          className={cn(
            'flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium focus-visible:ring-2 focus-visible:ring-pri/40',
            filtersOpen || filterCount > 0 ? 'border-pri/20 bg-priS text-pri' : 'border-brd bg-card text-ink',
          )}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          {t('search.filters')}
          {filterCount > 0 && <span className="rounded-full bg-card px-1.5 py-0.5">{filterCount}</span>}
        </button>
      </div>

      <div id={filterPanelId} hidden={!filtersOpen}>
        <div className="mt-3 flex flex-col gap-2.5 rounded-card border border-brd bg-card/70 p-3">
          {catChips.length > 0 && (
            <ChipRow
              label={t('search.filter.category')}
              chips={catChips}
              active={filters.category}
              onPick={setFilter('category')}
            />
          )}
          {tagChips.length > 0 && (
            <ChipRow
              label={t('search.filter.tag')}
              chips={tagChips}
              active={filters.tag}
              onPick={setFilter('tag')}
            />
          )}
          {moodChips.length > 0 && (
            <ChipRow
              label={t('search.filter.mood')}
              chips={moodChips}
              active={filters.mood}
              onPick={setFilter('mood')}
            />
          )}
          <ChipRow
            label={t('search.filter.modality')}
            chips={modalityChips}
            active={filters.modality}
            onPick={setFilter('modality')}
          />
          <ChipRow
            label={t('search.filter.date')}
            chips={dateChips}
            active={filters.date}
            onPick={pickQuickDate}
          />
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[11px] font-medium text-t3">
              {t('search.filter.custom')}
            </span>
            <input
              type="date"
              value={filters.dateFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              aria-label={t('search.filter.dateFromAria')}
              className="h-9 min-w-0 flex-1 cursor-text rounded-btn border border-brd bg-card px-2 text-[12px] text-ink transition duration-base ease-out focus:border-pri/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            />
            <span className="shrink-0 text-t3">–</span>
            <input
              type="date"
              value={filters.dateTo}
              onChange={(e) => setCustomTo(e.target.value)}
              aria-label={t('search.filter.dateToAria')}
              className="h-9 min-w-0 flex-1 cursor-text rounded-btn border border-brd bg-card px-2 text-[12px] text-ink transition duration-base ease-out focus:border-pri/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            />
          </div>
          {invalidDates && <p role="alert" className="text-[12px] text-catFail">{t('search.invalidDates')}</p>}
          {(filterCount > 0 || filters.dateFrom || filters.dateTo) && (
            <button
              type="button"
              onClick={clearFilters}
              className="self-start min-h-11 cursor-pointer px-2 text-[11px] font-medium text-pri transition duration-base ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            >
              {t('search.clearFilters')}
            </button>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-3">
        {!showResults && (
          <EmptySearch
            onPick={changeQuery}
            suggestions={suggestions}
            recents={recents}
            onClearRecents={clearRecents}
          />
        )}

        {showResults && searchPending && (
          <div className="flex flex-col gap-3" aria-busy="true">
            <Skeleton className="h-[76px]" />
            <Skeleton className="h-[76px]" />
          </div>
        )}

        {showResults && !searchPending && results.length === 0 && (
          <EmptyState
            icon={<DocIcon />}
            title={t('search.emptyTitle')}
            subtitle={hasQuery
              ? t('search.emptySubtitle', { query: keyword })
              : t('search.emptyFilters')}
          />
        )}

        {showResults && results.length > 0 && (
          <div hidden={searchPending}>
            <p role="status" className="text-[12px] font-medium tabular-nums text-t2">
              {t('search.resultCount', { count: results.length })}
            </p>
            <div className="mt-3">
              <Results
                key={JSON.stringify([deferredQuery, filters])}
                results={results}
                now={now}
                query={deferredQuery}
                restored={restored}
                onOpen={openResult}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
