import { localDayKey, useLocalDay } from '@/app/useLocalDay'
import { Link } from 'react-router-dom'
import { BookOpen } from 'lucide-react'
import { useDailyReview } from '@/app/useDailyReview'
import { useEffect, useMemo, useState } from 'react'
import type { Aggregate, AggregateScopeType } from '@/domain/types'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import type { I18nKey } from '@/app/i18n'
import { DigestCard } from './DigestCard'
import { lastRanges, scopeRange } from './aggregate'
import * as summaryCache from '@/adapters/summaryCache'
import '@/ui/folio/screen.css'

type Scope = AggregateScopeType

const SCOPES: { key: Scope; labelKey: I18nKey }[] = [
  { key: 'day', labelKey: 'summary.scope.day' },
  { key: 'week', labelKey: 'summary.scope.week' },
  { key: 'month', labelKey: 'summary.scope.month' },
]

const DETAIL_LEVELS: { level: 1 | 2 | 3 | 4 | 5; labelKey: I18nKey }[] = [
  { level: 1, labelKey: 'summary.detailLevel.1' },
  { level: 2, labelKey: 'summary.detailLevel.2' },
  { level: 3, labelKey: 'summary.detailLevel.3' },
  { level: 4, labelKey: 'summary.detailLevel.4' },
  { level: 5, labelKey: 'summary.detailLevel.5' },
]

// Limited-concurrency enqueue: avoid LLM stampede when many periods need recompute.
const RECOMPUTE_CONCURRENCY = 2

function ReviewLink() {
  const t = useT()
  const { picks, readIds } = useDailyReview(true)
  const read = picks.filter(p => readIds.has(p.entry.id)).length
  return <Link to="/review" className="flex min-h-11 items-center gap-2 text-[14px] text-pri">
    <BookOpen size={17} strokeWidth={1.7} aria-hidden />
    <span>{t('review.title')}</span>
    {picks.length > 0 && <span className="text-xs tabular-nums text-t2" aria-label={t('review.progress', { read, total: picks.length })}>
      {read}/{picks.length}
    </span>}
  </Link>
}

export default function Summary() {
  const t = useT()
  // lang 作为 periods useMemo 依赖：切换语言时 lastRanges 内的 t()/Intl 标签须重算，
  // 否则 memo 命中旧语言标签（今日/昨日/本周… / Today/Yesterday/…）。
  const lang = useUiStore((s) => s.settings.language)
  const [scope, setScope] = useState<Scope>('week')
  const aggregates = useUiStore((s) => s.aggregates)
  const recalculatingMap = useUiStore((s) => s.recalculating)
  const recomputeAggregate = useUiStore((s) => s.recomputeAggregate)
  const aiByEntry = useUiStore((s) => s.aiByEntry)
  const categories = useUiStore((s) => s.categories)
  const entries = useUiStore((s) => s.entries)
  const detailLevel = useUiStore((s) => s.settings.aggregateDetailLevel)
  const setSettings = useUiStore((s) => s.setSettings)
  const hydrated = useUiStore((s) => s.hydrated)

  const entryAi = useMemo(() => Object.values(aiByEntry), [aiByEntry])
  // Precompute entryIds by range key for the active scope (avoids O(n×m) per render
  // and gives both count + ids for cache freshness + synthesis).
  const entryIdsByRange = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const e of entries) {
      const r = scopeRange(scope, new Date(e.createdAt))
      const arr = m.get(r)
      if (arr) arr.push(e.id)
      else m.set(r, [e.id])
    }
    return m
  }, [entries, scope])
  const today = localDayKey(useLocalDay())
  const periods = useMemo(() => lastRanges(scope, undefined, new Date(today + 'T12:00:00'), lang), [scope, today, lang])

  // Sweep: on scope / detailLevel / hydrate change, enqueue recompute for every
  // visible period that is missing OR stale OR generated at a different detail level.
  // D6: skip recompute when no Dexie aggregate exists BUT the localStorage cache is
  // fresh (shouldRefresh false + detailLevel matches) — 秒开 from cache, no wasted
  // LLM call. The sweep still recomputes genuinely-stale periods (new entries filed,
  // cross-day/cross-week rollover, detail-level change).
  useEffect(() => {
    if (!hydrated) return
    // Read the latest state without retriggering this sweep on each response.
    const { aggregates: latest, recalculating } = useUiStore.getState()
    const missing: string[] = []
    for (const { range } of periods) {
      const cur = latest.find(
        (a) => a.scope.type === scope && a.scope.range === range,
      )
      const key = `${scope}:${range}`
      if (recalculating[key] === true) continue
      const needsRecompute = !cur || cur.stale || (cur.detailLevel ?? 3) !== detailLevel
      if (!needsRecompute) continue
      // D6/D18: no Dexie aggregate OR stale but cache fresh → skip LLM recompute (秒开 from cache).
      // D18 关键修复：原先只在 `!cur` 时查缓存，stale 时直接 push missing → recomputeAggregate
      // → LLM 失败 → catch restore stale=true → 下次进页面又 stale 又不查缓存 → 死循环「生成中」。
      // 扩展到 `!cur || cur.stale` 后，stale 时也查缓存：shouldRefresh 对 day scope 比较 entryCount，
      // 新条目 entryCount 变 → shouldRefresh=true → fresh=false → 仍重算（设计意图保留）；LLM 失败后
      // entryCount 未变 → shouldRefresh=false → fresh=true → continue 跳过 LLM，显示旧摘要。
      // D27: 缓存按 detailLevel 分桶——cur 是别的 lvl（切换 3→4→3 回到 3）时也查本 lvl 缓存，
      // 命中即秒开跳过付费 LLM。条件从 `(!cur || cur.stale)` 放宽到 needsRecompute 即查。
      if (needsRecompute) {
        const count = entryIdsByRange.get(range)?.length ?? 0
        const cached = summaryCache.get(scope, range, detailLevel)
        const fresh =
          cached !== null &&
          !summaryCache.shouldRefresh(scope, range, count, detailLevel)
        if (fresh) continue
      }
      missing.push(range)
    }
    if (missing.length === 0) return
    void (async () => {
      for (let i = 0; i < missing.length; i += RECOMPUTE_CONCURRENCY) {
        const batch = missing.slice(i, i + RECOMPUTE_CONCURRENCY)
        await Promise.all(
          batch.map((range) => recomputeAggregate(scope, range, detailLevel)),
        )
      }
    })()
  }, [scope, detailLevel, hydrated, periods, recomputeAggregate, entryIdsByRange])

  // D6: persist fresh aggregates to localStorage cache. When recompute completes and
  // a fresh aggregate lands in store, mirror it to the cache so the next page entry
  // reads from cache (秒开) without re-hitting the LLM. Also backfills the cache
  // from pre-existing fresh Dexie aggregates on scope switch / entries change.
  // D27: 缓存按 detailLevel 分桶——用 ag 自身的 detailLevel 作 key，每档各自保留。
  useEffect(() => {
    for (const ag of aggregates) {
      if (ag.scope.type !== scope) continue
      if (ag.stale) continue
      if (ag.summary.trim().length === 0) continue
      const count = entryIdsByRange.get(ag.scope.range)?.length ?? 0
      const lvl = ag.detailLevel ?? 3
      summaryCache.set(scope, ag.scope.range, lvl, {
        content: ag.summary,
        generatedAt: ag.createdAt,
        entryCount: count,
        highlights: ag.highlights,
        modelUsed: ag.modelUsed,
        detailLevel: lvl,
      })
    }
  }, [aggregates, scope, entryIdsByRange])

  const onScopeChange = (s: Scope) => setScope(s)
  const onLevelChange = (lvl: 1 | 2 | 3 | 4 | 5) => {
    setSettings({ aggregateDetailLevel: lvl })
  }

  // D6: manual refresh — clear cache (无视缓存) + trigger recompute. The store's
  // fresh-skip guard may still short-circuit if the Dexie aggregate is fresh; that's
  // the store's prerogative (out of this file's scope). Clearing the cache ensures
  // the next entry re-evaluates freshness from scratch and the watch effect backfills
  // from the latest Dexie aggregate.
  // D27: clear 按 detailLevel 分桶——只清当前 lvl，其它 lvl 的缓存保留。
  const onRegen = (range: string) => {
    summaryCache.clear(scope, range, detailLevel)
    void recomputeAggregate(scope, range, detailLevel)
  }

  return (
    <div className="folio-screen">
      <div className="folio-screen-head">
        <div>
          <h1 className="folio-screen-title">{t('summary.title')}</h1>
          <p className="folio-screen-sub">{t('summary.entryCount', { count: entries.length })}</p>
        </div>
        <ReviewLink />
      </div>

      {/* scope tabs: 日/周/月 —— 与类别页一致的细线下划线 tab */}
      <div className="folio-tabs" role="group" aria-label={t('summary.title')}>
        {SCOPES.map((s) => {
          const active = s.key === scope
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => onScopeChange(s.key)}
              aria-pressed={active}
              className={['folio-tab flex-1', active ? 'is-active' : ''].join(' ')}
            >
              {t(s.labelKey)}
            </button>
          )
        })}
      </div>

      {/* detail level selector: 极简/简洁/标准/详细/详尽 */}
      <div className="mt-4">
        <div className="mb-2 text-[11px] font-medium tracking-[0.04em] text-t3">{t('summary.detailLevel')}</div>
        <div className="folio-pill-row">
          {DETAIL_LEVELS.map(({ level, labelKey }) => {
            const active = level === detailLevel
            return (
              <button
                key={level}
                type="button"
                aria-pressed={active}
                onClick={() => onLevelChange(level)}
                className={['folio-pill cursor-pointer', active ? 'is-active' : ''].join(' ')}
              >
                {t(labelKey)}
              </button>
            )
          })}
        </div>
      </div>

      {/* reverse-chrono period list (newest-on-top)。stagger 入场 45ms/张封顶 8 张（与 home/search 同律）。 */}
      <div className="mt-5 flex flex-col gap-3.5">
        {periods.map((p, periodIdx) => {
          const key = `${scope}:${p.range}`
          const current = aggregates.find(
            (a) => a.scope.type === scope && a.scope.range === p.range,
          ) ?? null
          const isRecalculating = recalculatingMap[key] === true
          const entryIds = entryIdsByRange.get(p.range) ?? []
          const hasEntries = entryIds.length > 0

          // D6: cache fallback for 秒开. When the Dexie aggregate is missing or stale,
          // consult the localStorage cache. If the cache is fresh (shouldRefresh false
          // + detailLevel matches), synthesize an Aggregate from it and show content
          // immediately — no spinner, no wasted LLM call.
          // D27: 缓存按 detailLevel 分桶，get/shouldRefresh 传当前 detailLevel。
          const cached = summaryCache.get(scope, p.range, detailLevel)
          const cacheFresh =
            cached !== null &&
            !summaryCache.shouldRefresh(scope, p.range, entryIds.length, detailLevel)

          // Display priority: fresh Dexie aggregate (同 lvl) > fresh cache > stale/wrong-lvl Dexie aggregate > null.
          // D27: Dexie 聚合是别的 lvl 时不算 fresh——回落到本 lvl 缓存秒开，避免显错 lvl 内容。
          let display: Aggregate | null
          let recalculating = isRecalculating
          if (current && !current.stale && (current.detailLevel ?? 3) === detailLevel) {
            display = current
          } else if (cacheFresh && cached) {
            // 秒开: show cached content, suppress spinner (recompute may still run
            // in the background for stale Dexie aggregate — when it lands, it replaces).
            display = synthesizeFromCache(scope, p.range, cached, entryIds)
            recalculating = false
          } else {
            display = current // may be stale (shows 已过期 chip) or null
          }

          const showSkeleton = !display && (isRecalculating || hasEntries)

          // stagger 外壳：key 与 delay 只挂外壳，DigestCard 内部状态不受包/拆影响。
          const stagger = (card: React.ReactNode) => (
            <div
              key={key}
              className="animate-fade-in-up"
              style={periodIdx < 8 ? { animationDelay: `${periodIdx * 45}ms` } : undefined}
            >
              {card}
            </div>
          )

          if (display) {
            return stagger(
              <DigestCard
                aggregate={display}
                entryAi={entryAi}
                categories={categories}
                recalculating={recalculating}
                onRegen={() => onRegen(p.range)}
                label={p.label}
                rangeLabel={p.dateLabel}
              />,
            )
          }
          if (showSkeleton) {
            return stagger(
              <DigestCard
                aggregate={placeholderAggregate(scope, p.range)}
                entryAi={entryAi}
                categories={categories}
                recalculating={isRecalculating}
                onRegen={() => onRegen(p.range)}
                label={p.label}
                rangeLabel={p.dateLabel}
              />,
            )
          }
          return stagger(
            <DigestCard
              aggregate={placeholderAggregate(scope, p.range)}
              entryAi={entryAi}
              categories={categories}
              empty
              label={p.label}
              rangeLabel={p.dateLabel}
            />,
          )
        })}
      </div>
    </div>
  )
}

// D6: synthesize a display-only Aggregate from a cache hit. entryIds come from the
// current entries list (not cached) so the card's "{n} 条 · 挂链" count stays live.
function synthesizeFromCache(
  scope: Scope,
  range: string,
  cached: summaryCache.CachedSummary,
  entryIds: string[],
): Aggregate {
  return {
    id: `cache-${scope}-${range}`,
    scope: { type: scope, range },
    summary: cached.content,
    highlights: cached.highlights ?? [],
    entryIds,
    modelUsed: cached.modelUsed ?? '',
    createdAt: cached.generatedAt,
    stale: false,
    detailLevel: cached.detailLevel ?? 3,
  }
}

// Placeholder lets the recalculating skeleton render before the real aggregate
// arrives (covers the gap when current is undefined but recompute is in-flight).
function placeholderAggregate(scope: Scope, range: string): Aggregate {
  return {
    id: `placeholder-${scope}-${range}`,
    scope: { type: scope, range },
    summary: '',
    entryIds: [],
    modelUsed: '',
    createdAt: new Date().toISOString(),
    stale: false,
  }
}
