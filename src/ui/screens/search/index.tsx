import { useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Clock, ListChecks, SlidersHorizontal } from 'lucide-react'
import { cn, EmptyState, Skeleton } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { FOCUS_LIMIT } from '@/app/focusChat'
import { detailPath } from '@/domain/mediaEvidence'
import type { MediaAnchor } from '@/domain/types'
import { useT } from '@/app/i18n/useT'
import { SearchBar } from './SearchBar'
import { FocusBar } from './FocusBar'
import { SearchResultCard } from './SearchResultCard'
import { useRecentSearches } from './useRecentSearches'
import {
  EMPTY_FILTERS,
  filterResults,
  MODALITY_CHIPS,
  searchFacets,
  QUICK_DATE_CHIPS,
  buildSearchIndex,
  searchPattern,
  type SearchFilters,
  type SearchResult,
} from './helpers'
import './search.css'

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
              <Clock size={12} strokeWidth={2.2} className="shrink-0 text-t3" />
              <span className="line-clamp-2">{r}</span>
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

function Results({ results, now, query, restored, onOpen, selectedIds, onToggle }: {
  results: SearchResult[]
  now: Date
  query: string
  restored?: SearchVisit
  selectedIds: string[] | null
  onToggle: (id: string) => void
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
          selected={selectedIds?.includes(r.entry.id)}
          disabled={selectedIds?.length === FOCUS_LIMIT && !selectedIds.includes(r.entry.id)}
          onClick={media => selectedIds
            ? onToggle(r.entry.id)
            : onOpen(r, limit, listRef.current?.closest('main')?.scrollTop ?? 0, media)}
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
  // Drop query, selection and any open review sheet synchronously on account changes.
  const revision = useUiStore(() => getOwnerRevision())
  return <SearchSession key={revision} />
}

function SearchSession() {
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
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null)
  const filterPanelId = useId()
  const { recents, addRecent, clearRecents } = useRecentSearches()

  const keyword = query.trim()
  const hasQuery = keyword.length > 0

  const entries = useUiStore((s) => s.entries)
  const allCategories = useUiStore((s) => s.categories)
  const allTags = useUiStore((s) => s.tags)
  const aiByEntry = useUiStore((s) => s.aiByEntry)

  const { index, catChips, tagChips, moodChips } = useMemo(() => {
    const owner = getCurrentOwner()
    const owned = (item: { ownerId?: string }) => !item.ownerId || item.ownerId === owner
    const categories = allCategories.filter(owned)
    const tags = allTags.filter(owned)
    const index = buildSearchIndex(entries, categories, tags, aiByEntry)
    return { index, ...searchFacets(index, categories, tags) }
  }, [entries, allCategories, allTags, aiByEntry])

  // Resolve IDs against the full public index across searches. Drop unavailable IDs permanently.
  const byId = useMemo(() => new Map(index.map(row => [row.entry.id, row])), [index])
  const selected = selectedIds?.flatMap(id => byId.get(id) ?? [])
  if (selected && selected.length !== selectedIds?.length) {
    setSelectedIds(selected.map(row => row.entry.id))
  }
  const toggle = (id: string) => {
    setSelectedIds(ids => {
      if (!ids || !byId.has(id)) return ids
      if (ids.includes(id)) return ids.filter(item => item !== id)
      return ids.length < FOCUS_LIMIT ? [...ids, id] : ids
    })
  }

  const suggestions = useMemo(
    () => [...new Set([
      ...catChips.slice(0, 4).map((c) => c.label),
      ...tagChips.slice(0, 2).map((tag) => tag.label),
    ])],
    [catChips, tagChips],
  )

  const invalidDates = !!filters.dateFrom && !!filters.dateTo && filters.dateFrom > filters.dateTo
  const hasDate = filters.date !== 'all' &&
    (filters.date !== 'custom' || (!!filters.dateFrom && !!filters.dateTo && !invalidDates))
  const filterCount = [filters.category, filters.tag, filters.mood, filters.modality]
    .filter((value) => value !== 'all').length + Number(hasDate)
  const showResults = hasQuery || filterCount > 0
  const [now] = useState(() => new Date())
  const deferredQuery = useDeferredValue(keyword)
  const searchPending = deferredQuery !== keyword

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
    <div className="folio-page search-page px-4 pt-3">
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

      {selected && <FocusBar selected={selected} now={now} onChange={setSelectedIds} />}

      {showResults && !searchPending && results.length > 0 && (
        <div className="search-result-info mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[12px] text-t2">
          <p role="status" className="font-medium tabular-nums">
            {t('search.resultCount', { count: results.length })}
          </p>
          {selected ? (
            <p role="status" className="text-t2">
              {selected.length === FOCUS_LIMIT
                ? t('search.focus.limit', { limit: FOCUS_LIMIT })
                : t('search.focus.hint')}
            </p>
          ) : (
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="flex min-h-11 items-center gap-1.5 text-[13px] font-medium text-pri active:opacity-70"
            >
              <ListChecks size={17} aria-hidden="true" />
              {t('search.focus.enter')}
            </button>
          )}
        </div>
      )}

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

      <div className="mt-2 flex flex-col gap-3">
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
            <Results
              key={JSON.stringify([deferredQuery, filters])}
              results={results}
              now={now}
              query={deferredQuery}
              restored={restored}
              onOpen={openResult}
              selectedIds={selectedIds}
              onToggle={toggle}
            />
          </div>
        )}
      </div>
    </div>
  )
}
