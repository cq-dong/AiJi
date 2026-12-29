import { useEffect, useRef, useState } from 'react'
import { ArrowUp, CircleAlert, SlidersHorizontal, X } from 'lucide-react'
import { useT } from '@/app/i18n/useT'
import type { Category } from '@/domain/types'
import { monthDayLabel, weekdayLabel, type TimelineFilter } from './helpers'

const kinds = ['all', 'text', 'audio', 'image', 'video'] as const

interface HeaderProps {
  todayKey: string
  todayCount: number
  issueCount: number
  categories: Category[]
  filter: TimelineFilter
  category: string
  onFilter: (filter: TimelineFilter, category: string) => void
  empty: boolean
}

export function HomeHeader({ todayKey, todayCount, issueCount, categories, filter, category, onFilter, empty }: HeaderProps) {
  const t = useT()
  const header = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [away, setAway] = useState(false)
  const active = filter !== 'all' || !!category

  // AppShell 的 main 是实际滚动容器。复用日期行放返回入口，避免再悬浮一颗按钮挡住图文。
  useEffect(() => {
    const main = header.current?.closest('main')
    if (!main) return
    const sync = () => setAway(main.scrollTop > 96)
    sync()
    main.addEventListener('scroll', sync, { passive: true })
    return () => main.removeEventListener('scroll', sync)
  }, [])

  function goToToday() {
    const main = header.current?.closest('main')
    if (main) main.scrollTop = 0
    header.current?.focus({ preventScroll: true })
  }

  return (
    <>
      <header className="home-date" ref={header} tabIndex={-1} data-away={away}>
        <h1 className={away ? 'sr-only' : 'font-print'}>
          <time dateTime={todayKey}>{monthDayLabel(todayKey)}</time>
        </h1>
        {away && (
          <button className="home-today" type="button" onClick={goToToday}>
            <ArrowUp size={16} aria-hidden />{t('home.timeline.today')}
          </button>
        )}
        <p className={away ? 'sr-only' : 'home-count'}>
          {weekdayLabel(todayKey)} · <span className="sr-only">{t('date.today')} </span>
          {todayCount === 1 ? t('home.timeline.one') : t('home.timeline.count', { count: todayCount })}
        </p>
        {!empty && (
          <button
            type="button" className="home-filter-toggle" aria-label={t('search.filters')}
            aria-expanded={expanded} data-active={active}
            onClick={() => {
              if (away) goToToday()
              setExpanded(away || !expanded)
            }}
          >
            <SlidersHorizontal size={17} strokeWidth={1.7} aria-hidden />
          </button>
        )}
      </header>
      {!empty && expanded && (
        <div className="home-filters" role="group" aria-label={t('search.filters')}>
          <div className="home-kinds">
            {kinds.map((kind) => (
              <button
                key={kind} type="button" aria-pressed={filter === kind}
                onClick={() => onFilter(kind, category)}
              >
                {kind === 'all' ? t('search.filter.all') : t(`comp.modality.${kind}`)}
              </button>
            ))}
          </div>
          {categories.length > 0 && (
            <label className="home-category">
              {t('search.filter.category')}
              <select value={category} onChange={(e) => onFilter(filter, e.target.value)}>
                <option value="">{t('search.filter.all')}</option>
                {categories.map((cat) => <option key={cat.slug} value={cat.slug}>{cat.label}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
      {!empty && (issueCount > 0 || active) && (
        <div className="home-selection">
          {issueCount > 0 && (
            <button type="button" aria-pressed={filter === 'issues'}
              onClick={() => onFilter(filter === 'issues' ? 'all' : 'issues', '')}>
              <CircleAlert size={15} aria-hidden />{t('home.timeline.issues')} · {issueCount}
            </button>
          )}
          {active && (
            <button type="button" className="ml-auto" aria-label={t('search.clearFilters')} onClick={() => onFilter('all', '')}>
              <span className="truncate">
                {[
                  filter === 'all' || filter === 'issues' ? '' : t(`comp.modality.${filter}`),
                  categories.find((c) => c.slug === category)?.label,
                ].filter(Boolean).join(' · ') || t('search.clearFilters')}
              </span>
              <X size={15} aria-hidden />
            </button>
          )}
        </div>
      )}
    </>
  )
}
