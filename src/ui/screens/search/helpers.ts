import { t, type I18nKey } from '@/app/i18n'
import { focusAnalysis, visibleNote } from '@/app/focusChat'
import type { Category, Entry, EntryAi, MediaType, Tag } from '@/domain/types'
import { isPhotoPart } from '@/domain/mediaRef'
import { entryTexts, foldWidth, spacedHanPattern, type EntryText } from '@/domain/mediaEvidence'
import { mediaLabelKey } from '@/app/i18n/media'

export interface SearchResult {
  entry: Entry
  ai?: EntryAi
  category?: Category
}

// Filter facet selections. `undefined`/`'all'` means "no filter on this axis".
// `date` is a quick range slug; when 'custom', the dateFrom/dateTo pair holds a
// caller-chosen [start, end] range. Either axis being 'all' means "no filter".
export interface SearchFilters {
  category: string // 'all' or a category slug
  tag: string // 'all' or a tag slug
  mood: string // 'all' or a mood string
  modality: string // 'all' | 'text' | 'audio' | 'image' | 'video'
  date: string // 'all' | 'today' | 'yesterday' | 'thisWeek' | 'thisMonth' | 'custom'
  dateFrom: string // 'YYYY-MM-DD' or '' — consulted only when date === 'custom'
  dateTo: string // 'YYYY-MM-DD' or '' — consulted only when date === 'custom'
}

export const EMPTY_FILTERS: SearchFilters = {
  category: 'all',
  tag: 'all',
  mood: 'all',
  modality: 'all',
  date: 'all',
  dateFrom: '',
  dateTo: '',
}

// Photos and videos share VideoPart on disk.
export const MODALITY_CHIPS: ReadonlyArray<{ slug: MediaType; label: I18nKey }> = [
  { slug: 'text', label: 'search.modality.text' },
  { slug: 'audio', label: 'search.modality.audio' },
  { slug: 'image', label: 'search.modality.image' },
  { slug: 'video', label: 'search.modality.video' },
]

// aiByEntry also holds unlocked private notes. Only offer facets from the public index.
export function searchFacets(index: SearchResult[], categories: Category[], tags: Tag[]) {
  const categorySlugs = new Set<string>()
  const tagSlugs = new Set<string>()
  const moods = new Set<string>()
  for (const { ai } of index) {
    if (!ai) continue
    categorySlugs.add(ai.category)
    for (const tag of ai.tags) tagSlugs.add(tag)
    if (ai.facets.mood) moods.add(ai.facets.mood)
  }
  return {
    catChips: categories.filter(c => categorySlugs.has(c.slug)),
    tagChips: tags.filter(tag => tagSlugs.has(tag.slug)),
    moodChips: Array.from(moods)
      .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
      .map(m => ({ slug: m, label: m })),
  }
}

// Quick relative date chips. One is active at a time; the 全部 button (added by
// ChipRow) clears the axis. The custom from-to inputs live alongside — when both
// are filled, `date` switches to 'custom' and ChipRow shows no quick chip active.
// `label` is an i18n key (today/yesterday reused from common.date).
export const QUICK_DATE_CHIPS: ReadonlyArray<{ slug: DateRangeSlug; label: I18nKey }> = [
  { slug: 'today', label: 'date.today' },
  { slug: 'yesterday', label: 'date.yesterday' },
  { slug: 'thisWeek', label: 'search.date.thisWeek' },
  { slug: 'thisMonth', label: 'search.date.thisMonth' },
]

export type DateRangeSlug = 'today' | 'yesterday' | 'thisWeek' | 'thisMonth'

// [start, end] ms for a relative range anchored to `now`. Every range ends at
// the close of "today" (23:59:59.999) so entries created later today still pass.
// 本周 starts Monday (ISO week).
export function rangeForSlug(slug: DateRangeSlug, now: Date): { start: number; end: number } | null {
  const y = now.getFullYear()
  const m = now.getMonth()
  const d = now.getDate()
  const endToday = new Date(y, m, d, 23, 59, 59, 999).getTime()
  switch (slug) {
    case 'today':
      return { start: new Date(y, m, d, 0, 0, 0, 0).getTime(), end: endToday }
    case 'yesterday':
      return {
        start: new Date(y, m, d - 1, 0, 0, 0, 0).getTime(),
        end: new Date(y, m, d - 1, 23, 59, 59, 999).getTime(),
      }
    case 'thisWeek': {
      const day = new Date(y, m, d).getDay() // 0=Sun..6=Sat
      const daysSinceMonday = (day + 6) % 7
      return { start: new Date(y, m, d - daysSinceMonday, 0, 0, 0, 0).getTime(), end: endToday }
    }
    case 'thisMonth':
      return { start: new Date(y, m, 1, 0, 0, 0, 0).getTime(), end: endToday }
    default:
      return null
  }
}

// [start 00:00, end 23:59:59] ms for a caller-chosen 'YYYY-MM-DD' pair, inclusive
// on both ends. Returns null if either date is blank or malformed — callers
// treat null as "apply no date filter" (matches the spec: filter only when both set).
export function customRangeFrom(from: string, to: string): { start: number; end: number } | null {
  if (!from || !to) return null
  const a = from.split('-').map(Number)
  const b = to.split('-').map(Number)
  if (a.length !== 3 || b.length !== 3 || a.some(Number.isNaN) || b.some(Number.isNaN)) return null
  return {
    start: new Date(a[0], a[1] - 1, a[2], 0, 0, 0, 0).getTime(),
    end: new Date(b[0], b[1] - 1, b[2], 23, 59, 59, 999).getTime(),
  }
}

// Apply the selected facets to the full-text matches returned by searchEntries.
// A result is kept iff EVERY non-'all' facet matches. No selections => all pass.
// `now` anchors the relative date ranges (今天/昨天/本周/本月) to the wall clock.
export function filterResults(
  results: SearchResult[],
  filters: SearchFilters,
  aiByEntry: Record<string, EntryAi>,
  now: Date,
): SearchResult[] {
  const hasCat = filters.category !== 'all'
  const hasTag = filters.tag !== 'all'
  const hasMood = filters.mood !== 'all'
  const hasMod = filters.modality !== 'all'
  const dateRange =
    filters.date === 'custom'
      ? customRangeFrom(filters.dateFrom, filters.dateTo)
      : filters.date !== 'all'
        ? rangeForSlug(filters.date as DateRangeSlug, now)
        : null
  const hasDate = dateRange !== null
  if (!hasCat && !hasTag && !hasMood && !hasMod && !hasDate) return results
  return results.filter((r) => {
    const ai = focusAnalysis(r.entry, aiByEntry)
    if (hasCat && (ai?.category ?? '') !== filters.category) return false
    if (hasTag && !(ai?.tags ?? []).includes(filters.tag)) return false
    if (hasMood && (ai?.facets.mood ?? '') !== filters.mood) return false
    if (hasMod && !r.entry.parts.some((p) => (p.type === 'video' && isPhotoPart(p) ? 'image' : p.type) === filters.modality)) return false
    if (hasDate) {
      const t = new Date(r.entry.createdAt).getTime()
      if (t < dateRange.start || t > dateRange.end) return false
    }
    return true
  })
}

type AccentTone = 'idea' | 'project' | 'pending' | 'fail'

const ACCENT_TONE: Record<NonNullable<Category['accent']>, AccentTone> = {
  catIdea: 'idea',
  catProject: 'project',
  catPending: 'pending',
  catFail: 'fail',
}

export function accentTone(accent?: Category['accent']): AccentTone {
  return accent ? ACCENT_TONE[accent] : 'idea'
}

export function searchPattern(value: string, global = false): RegExp {
  const literal = foldWidth(value)
  const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const spaced = spacedHanPattern(literal)
  return new RegExp(spaced ? spaced.source : escaped, global ? 'giu' : 'iu')
}

function excerpt(text: string, index: number, length: number): string {
  let start = Math.max(0, index - 12)
  let end = Math.min(text.length, index + length + 44)
  // Avoid slicing a surrogate pair when clipping text that includes emoji.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start--
  if (/[\uDC00-\uDFFF]/.test(text.charAt(end))) end++
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

export function searchPreview(entry: Entry, ai?: EntryAi, query = ''): EntryText {
  const keyword = query.trim()
  const blocks = entryTexts(entry, ai)
  if (keyword) {
    const pattern = searchPattern(keyword)
    // As in recall, an exact match wins over relaxed spacing. A hand-written
    // caption breaks ties with a duplicated summary or a group description.
    let best: EntryText | undefined
    let bestScore = -1
    const literal = foldWidth(keyword)
    for (const { text, media } of blocks) {
      const folded = foldWidth(text)
      const exact = folded.indexOf(literal)
      const match = exact < 0 ? pattern.exec(folded) : undefined
      if (exact < 0 && !match) continue
      const score = (match && match[0].length !== literal.length ? 0 : 2) + Number(media?.kind === 'caption')
      if (score > bestScore) {
        bestScore = score
        best = { media, text: excerpt(text, match?.index ?? exact, match?.[0].length ?? literal.length) }
      }
    }
    if (best) return best
    for (const text of [ai?.summary, entry.title && ai?.titleSuggestion]) {
      if (!text) continue
      const match = pattern.exec(foldWidth(text))
      if (match) return { text: excerpt(text, match.index, match[0].length) }
    }
  }
  const body = blocks.filter(b => !b.media).map(b => b.text).join(' ')
  if (ai?.summary || body) return { text: ai?.summary || body }
  // A filter or a title alone does not identify one photo in a set.
  return blocks.find(b => b.media?.kind === 'ai') ?? (blocks.length === 1 ? blocks[0] : { text: '' })
}

export function previewText(entry: Entry, ai?: EntryAi, query = ''): string {
  const { text, media } = searchPreview(entry, ai, query)
  return media ? t(mediaLabelKey(media)) + ' · ' + text : text
}

export function modality(entry: Entry): string {
  if (entry.parts.some(p => p.type === 'video' && isPhotoPart(p))) return t('search.modality.image')
  if (entry.parts.some(p => p.type === 'video')) return t('search.modality.video')
  if (entry.parts.some(p => p.type === 'audio')) return t('search.modality.audio')
  return t('search.modality.text')
}

export function formatRelativeTime(iso: string, now: Date): string {
  const d = new Date(iso)
  const startNow = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const startD = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const dayDiff = Math.round((startNow.getTime() - startD.getTime()) / 86_400_000)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (dayDiff <= 0) return t('search.time.todayAt', { time: `${hh}:${mm}` })
  if (dayDiff === 1) return t('date.yesterday')
  return `${d.getMonth() + 1}/${d.getDate()}`
}

// Prepare the searchable text once per archive snapshot, including user titles.
export function buildSearchIndex(
  entries: Entry[],
  categories: Category[],
  tags: Tag[],
  aiByEntry: Record<string, EntryAi>,
): Array<SearchResult & { searchText: string }> {
  const catBySlug = new Map(categories.map((c) => [c.slug, c]))
  const tagLabel = new Map(tags.map((t) => [t.slug, t.label]))
  return entries.filter(visibleNote)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .map((entry) => {
      const ai = focusAnalysis(entry, aiByEntry)
      const category = ai ? catBySlug.get(ai.category) : undefined
      const searchText = [
        entry.title,
        ...entryTexts(entry, ai).map(block => block.text),
        ai?.titleSuggestion,
        ai?.summary,
        ...(ai?.tags ?? []).flatMap((slug) => [slug, tagLabel.get(slug)]),
        ai?.category,
        category?.label,
      ].map(value => foldWidth(value ?? '')).join('\0')
      return { entry, ai, category, searchText }
    })
}

// 关键词高亮：在原文中查找命中区间并合并重叠，保留原有字符及大小写。
export type HighlightSegment = { text: string; match: boolean }

export function highlightParts(text: string, query: string): HighlightSegment[] {
  if (!query.trim() || !text) return [{ text, match: false }]
  const terms = new Set(query.trim().split(/\s+/))

  const ranges: [number, number][] = []
  const folded = foldWidth(text)
  for (const term of terms) {
    const pattern = searchPattern(term, true)
    for (const match of folded.matchAll(pattern)) {
      ranges.push([match.index, match.index + match[0].length])
    }
  }
  if (ranges.length === 0) return [{ text, match: false }]
  ranges.sort((a, b) => a[0] - b[0])

  const merged: [number, number][] = []
  for (const range of ranges) {
    const last = merged.at(-1)
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1])
    else merged.push(range)
  }
  const segs: HighlightSegment[] = []
  let pos = 0
  for (const [s, e] of merged) {
    if (s > pos) segs.push({ text: text.slice(pos, s), match: false })
    segs.push({ text: text.slice(s, e), match: true })
    pos = e
  }
  if (pos < text.length) segs.push({ text: text.slice(pos), match: false })
  return segs
}
