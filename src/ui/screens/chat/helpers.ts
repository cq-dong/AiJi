import { meetingHeading } from '@/domain/meeting'
import { isPhotoPart } from '@/domain/mediaRef'
// AI Chat · 本地检索。日期、类别限定候选集；关键词决定相关性，时间只打破平局。
import { entryTexts, foldWidth, liveMediaExcerpt, spacedHanPattern, type EntryText } from '@/domain/mediaEvidence'
import { scopeRange } from '@/domain/dateRange'
import type { Category, ChatCite, ChatQuery, ChatSource, Entry, EntryAi, Tag } from '@/domain/types'
import { getCurrentLang } from '@/app/currentLang'

export const RECALL_TOP_K = 15
const EXCERPT_MAX = 240

// 语义召回与本地检索共用。保留输入顺序，不评分、不截断，也不要求关键词命中。
export function filterByScope(
  query: ChatQuery,
  entries: Entry[],
  aiByEntry: Record<string, EntryAi>,
): Entry[] {
  const { scope, categorySlugs } = query
  const categories = categorySlugs?.length ? new Set(categorySlugs) : null
  return entries.filter(entry => {
    if (entry.deletedAt) return false
    if (categories) {
      const category = aiByEntry[entry.id]?.category
      if (!category || !categories.has(category)) return false
    }
    if (!scope) return true
    const date = new Date(entry.createdAt)
    return Number.isFinite(date.getTime()) && scopeRange(scope.type, date) === scope.range
  })
}

// 仅去掉问句边缘的时间/指代包装，不按单字或任意二元片段拆分实体。
const recentPrefix = /^(?:回顾|总结)?(?:我)?(?:最近(?!邻)|近期|近来|最新|这几天|这段时间|recent\b|latest\b)/
const relativeDate = /^我?(?:今天|今日|昨天|昨日|前天|明天|刚才|刚刚|之前|以前|上次|[本这上下]个?月|[本今去明]年|today\b|yesterday\b)/
const week = /^(?:[本这上下]个?(?:周|星期)[一二三四五六日天末]?|(?:周|星期)[一二三四五六日天末](?=$|的|[早晚]上|[上下]午))/
const calendarDate = /^(?:\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?|(?:\d{4}年)?\d{1,2}月(?:\d{1,2}[日号])?)/
const timeOfDay = /^(?:上午|下午|早上|中午|晚上|凌晨|昨晚|今晚)/
const timeOnly = /^(?:\d{4}年?|\d{1,2}:\d{2}|[\d一二两三四五六七八九十]{1,3}点半?)$/
const filler = /^(?:我|了|的|吗|呢|那个|这个|全部|所有|相关|回顾|总结|什么|哪些|东西|记忆|notes?|entr(?:y|ies)|records?|that|this)$/
const review = /^我?都?(?:有|记了|记录了|写了|做了)?(?:什么|哪些|啥)?(?:事|事情|内容|记录|笔记|日记|条目|记忆)?$/
// 宽泛词可单独作普通查询的主题，但不能充当动作定位依据，或稀释同问的具体实体。
const broad = /^(?:想法|项目|工作|生活|学习|计划|待办|提醒|活动|进展|情况|分类|类别|标签|时间|删除|删掉|改分类)(?:记录|笔记)?$/

function clue(value: string, scoped: boolean): string {
  const text = value.replace(/[?。!]+$/, '')
  const withoutTime = text.replace(recentPrefix, '').replace(relativeDate, '').replace(week, '')
    .replace(calendarDate, '').replace(timeOfDay, '')
  const rest = (withoutTime === text ? text : withoutTime.replace(/^的/, ''))
    .replace(/^我?(?:写|记录|记|录)的/, '')
    .replace(/^(?:[这那上下]一?|最后一|一|几)[条篇]/, '')
    .replace(/^(?:关于|有关|the )/, '')
    .replace(/(?:的?[那这]一?[条篇](?:记录|笔记|日记|记忆)?|的(?:记录|笔记)| one)$/, '')
    .trim().replace(/^[「『《“"']|[」』》”"']$/g, '').trim()
  if (review.test(rest) || filler.test(rest) || timeOnly.test(rest)) return ''
  // 无结构化日期时保留具体时间和主题之间的联系，防止命中任意日期的同名条目。
  if (!scoped && withoutTime !== text && !recentPrefix.test(text)) return text
  return rest
}

// null 表示没有足够的定位依据；[] 只允许在限定范围内回顾或按最近时间取样。
function searchTerms(query: ChatQuery): string[] | null {
  const action = query.kind === 'action'
  if (action && query.action?.op === 'createReminder') return null
  const input = [...(query.keywords ?? [])]
  if (action && query.action?.entryHint) input.push(query.action.entryHint)
  const raw = input.map(t => foldWidth(t).trim().toLowerCase()).filter(Boolean)
  const terms = [...new Set(raw.map(t => clue(t, !!query.scope)).filter(Boolean))]
  const topics = terms.filter(t => !broad.test(t))

  if (action) {
    // 目标类别不是条目线索。单字、时间和指代词均不能单独触发删除或改分类。
    const categories = new Set([
      ...(query.categorySlugs ?? []), query.action?.categorySlug ?? '', query.action?.categoryLabel ?? '',
    ].map(t => foldWidth(t).trim().toLowerCase()))
    const specific = topics.filter(t => !categories.has(t) && /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(t))
    return specific.length ? specific : null
  }
  if (topics.length) return topics
  if (terms.length) return terms
  if (!raw.length || raw.some(t => recentPrefix.test(t)) || query.scope || query.categorySlugs?.length) return []
  return null
}

type Term = { text: string; pattern: RegExp; spaced?: RegExp }

function compileTerm(text: string, strict: boolean): Term {
  // 只对拉丁字母和数字设置词界，以便「用AI记」能中，paid 不能中。
  const left = /^[a-z0-9]/.test(text) ? '(?<![a-z0-9])' : ''
  const right = /[a-z0-9]$/.test(text) ? '(?![a-z0-9])' : ''
  const literal = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Speech-to-text inserts spaces. A model can also collapse “项目的验收” to “项目验收”.
  // Only allow 的 between two multi-character chunks, never for a write operation.
  const spaced = strict ? undefined : spacedHanPattern(text)
  return { text, pattern: new RegExp(left + literal + right, 'iu'), spaced }
}

export function excerptMatchIndex(source: string, keywords: string[]) {
  const text = foldWidth(source)
  for (const word of [...keywords].filter(Boolean).sort((a, b) => b.length - a.length)) {
    const term = compileTerm(foldWidth(word.trim()), false)
    const match = term.pattern.exec(text) ?? term.spaced?.exec(text)
    if (match) return match.index
  }
  return 0
}

// The source preview and detail highlight must be the same exact substring.
export function sourcePreview(text: string, keywords: string[]) {
  if (text.length <= 72) return text
  const terms = searchTerms({ scope: null, keywords }) ?? []
  const match = excerptMatchIndex(text, [...terms, ...keywords])
  const boundary = text.slice(0, match).search(/[^。！？.!?\n]*$/)
  const start = Math.max(boundary, match - 16)
  return text.slice(start, start + 96).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '').trim()
}

function matchEntry(entry: Entry, ai: EntryAi | undefined, labels: Map<string, string>, terms: Term[]) {
  const titles = [entry.title, ai?.titleSuggestion].map(t => foldWidth(t?.trim() ?? ''))
  const summary = foldWidth(ai?.summary ?? '')
  const facets = ai?.facets
  const blocks = entryTexts(entry, ai)
  const metadata = [
    ...blocks.filter(b => b.media?.kind === 'ai').map(b => b.text),
    entry.location?.address, entry.location?.label, facets?.place, facets?.event,
    facets?.project, facets?.mood, ...(facets?.person ?? []),
    ...(ai?.tags ?? []).flatMap(slug => [slug, labels.get(slug)]),
  ].map(s => foldWidth(s ?? ''))
  const parts = blocks.filter(b => b.media?.kind !== 'ai').map(b => foldWidth(b.text))

  // 每个不同的关键词只记最强证据。先比覆盖词数，再比字段权重。
  let hits = 0
  let score = 0
  for (const { text, pattern, spaced } of terms) {
    if (titles[0].length === text.length && pattern.test(titles[0])) score += 13
    else if (titles[1].length === text.length && pattern.test(titles[1])) score += 12
    else if (titles.some(t => pattern.test(t))) score += 9
    else if (pattern.test(summary)) score += 6
    else if (metadata.some(t => pattern.test(t))) score += 5
    else if (parts.some(t => pattern.test(t))) score += 4
    else if (spaced && (titles.some(t => spaced.test(t)) || spaced.test(summary) ||
      metadata.some(t => spaced.test(t)) || parts.some(t => spaced.test(t)))) score += 2
    else continue
    hits++
  }
  return { hits, score }
}

// 窗口只截取一个原文块，保留真实空白、大小写和标点，边界避开代理对。
function windowAt(source: string, position: number, length: number): string {
  if (source.length <= EXCERPT_MAX) return source
  const before = Math.max(0, Math.floor((EXCERPT_MAX - length) / 2))
  let start = Math.max(0, Math.min(position - before, source.length - EXCERPT_MAX))
  let end = start + EXCERPT_MAX
  if (/[\uDC00-\uDFFF]/.test(source.charAt(start))) start++
  if (/[\uDC00-\uDFFF]/.test(source.charAt(end))) end--
  return source.slice(start, end)
}

function matchedExcerpt(blocks: EntryText[], terms: Term[]): EntryText | undefined {
  if (!terms.length) return
  let best: EntryText | undefined
  let bestScore = 0
  let longest = 0
  for (const { text: part, media } of blocks) {
    const text = foldWidth(part)
    // 每个词至多提议一个窗口，避免长转写中的高频词产生大量切片。
    for (const term of terms) {
      const exact = term.pattern.exec(text)
      const match = exact ?? term.spaced?.exec(text)
      if (!match) continue
      const candidate = windowAt(part, match.index, match[0].length)
      let score = exact ? 2 : 1
      if (terms.length > 1) {
        const folded = foldWidth(candidate)
        for (const other of terms) {
          if (other !== term) score += other.pattern.test(folded) ? 2 : other.spaced?.test(folded) ? 1 : 0
        }
      }
      const preferCaption = media?.kind === 'caption' && best?.media?.kind !== 'caption'
      if (score > bestScore || (score === bestScore &&
          (term.text.length > longest || (term.text.length === longest && preferCaption)))) {
        best = { text: candidate, media }
        bestScore = score
        longest = term.text.length
      }
    }
  }
  return best
}

function cite(entry: Entry, ai: EntryAi | undefined, terms: Term[], question = '', prior?: ChatSource): ChatCite {
  const blocks = entryTexts(entry, ai)
  const originals = blocks.filter(b => !b.media || b.media.kind === 'transcript')
  const descriptions: NonNullable<ChatCite['mediaDescription']> = {}
  const groups: NonNullable<ChatCite['groupDescriptions']> = []
  const captions: string[] = []
  const sequence = new Map<string,string>()
  let pictures = 0, videos = 0
  for (const part of entry.parts) {
    if (part.type !== 'video') continue
    const ordinal = isPhotoPart(part) ? '第' + (++pictures) + '张图片' : '第' + (++videos) + '段视频'
    // Legacy data can reuse a ref. Never assign it a unique ordinal in that case.
    sequence.set(part.ref, sequence.has(part.ref) ? '' : ordinal)
  }

  const group = /视频|录像|\bvideos?\b/i.test(question) ? 'videos'
    : /图片|照片|图中|图里|图上|图注|相片|\b(?:photos?|images?|pictures?)\b/i.test(question) ? 'images' : undefined
  // Semantic hits may have no matching words. A group description is valid
  // evidence; the first of several different captions is not a safe guess.
  const visual = blocks.filter(b => b.media && (!group || b.media.group === group))
  const requested = group && visual.length > 0
  const match = matchedExcerpt(requested ? visual : blocks, terms)
  const priorHit = liveMediaExcerpt(visual, prior)
  const fallback = visual.find(b => b.media?.kind === 'ai') ?? (visual.length === 1 ? visual[0] : undefined)
  const selected = match ?? priorHit ?? (requested || !originals.length ? fallback : undefined)
  const mediaExcerpt = selected?.media ? { media: selected.media, text: windowAt(selected.text, 0, 0) } : undefined
  for (const { text, media } of blocks) {
    if (media?.kind === 'ai') {
      descriptions[media.group] = text
      if (!media.ref) groups.push(media.group)
    } else if (media?.kind === 'caption' && (selected?.media?.kind !== 'caption' || media.ref !== selected.media.ref)) {
      const ordinal = media.ref && sequence.get(media.ref)
      captions.push((ordinal ? ordinal + ' · ' : '') + windowAt(text, 0, 0))
    }
  }
  // AI observations never enter the original-text field. Keep short, multi-part
  // originals for reviews and a contiguous window for a specific lookup.
  const short = !terms.length && originals.reduce((n, part) => n + part.text.length + 1, -1) <= EXCERPT_MAX
  const textExcerpt = selected && selected.media?.kind !== 'ai'
    ? windowAt(selected.text, 0, 0)
    : short ? originals.map(b => b.text).join('\n') : windowAt(originals[0]?.text ?? '', 0, 0)
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    title: entry.title?.trim() || ai?.titleSuggestion?.trim() || meetingHeading(entry.parts),
    categorySlug: ai?.category ?? '',
    tags: ai?.tags ?? [],
    summary: ai?.summary,
    textExcerpt,
    ...(mediaExcerpt ? { mediaExcerpt } : {}),
    ...(mediaExcerpt?.media.kind === 'caption' && mediaExcerpt.media.ref && sequence.get(mediaExcerpt.media.ref)
      ? { captionOrdinal: sequence.get(mediaExcerpt.media.ref) } : {}),
    ...(captions.length ? { captions } : {}),
    ...(groups.length ? { groupDescriptions: groups } : {}),
    ...(descriptions.images || descriptions.videos ? { mediaDescription: descriptions } : {}),
    place: ai?.facets?.place?.trim() || entry.location?.address?.trim() || entry.location?.label?.trim() || undefined,
  }
}

export function toCite(entry: Entry, ai: EntryAi | undefined, keywords: string[] = [], question = '', prior?: ChatSource): ChatCite {
  const terms = searchTerms({ scope: null, keywords }) ?? []
  return cite(entry, ai, terms.map(t => compileTerm(t, false)), question, prior)
}

export function localRecall(
  query: ChatQuery,
  entries: Entry[],
  aiByEntry: Record<string, EntryAi>,
  tags: Tag[],
  question = '',
): ChatCite[] {
  const keywords = searchTerms(query)
  if (!keywords) return []
  const terms = keywords.map(t => compileTerm(t, query.kind === 'action'))
  const labels = new Map(tags.map(t => [t.slug, t.label]))
  const collect = (activeTerms: Term[], requireHits = 1) => {
    const out: { entry: Entry; ai: EntryAi | undefined; hits: number; score: number; time: number }[] = []
    for (const entry of filterByScope(query, entries, aiByEntry)) {
      const ai = aiByEntry[entry.id]
      const { hits, score } = activeTerms.length ? matchEntry(entry, ai, labels, activeTerms) : { hits: 0, score: 0 }
      if (activeTerms.length && hits < requireHits) continue
      if (query.kind === 'action' && hits !== activeTerms.length) continue
      const time = Date.parse(entry.createdAt)
      out.push({ entry, ai, hits, score, time: Number.isFinite(time) ? time : -Infinity })
    }
    out.sort((a, b) => b.hits - a.hits || b.score - a.score || b.time - a.time)
    return out
  }
  let candidates = collect(terms, query.kind === 'action' ? terms.length : 1)
  // Conversational fallback for non-action lookups: exact multi-char phrases like
  // "色块图" or "颜色" can miss notes phrased as "色块" or "配色". Retry with trimmed
  // core nouns and attribute synonyms instead of returning an empty recall.
  if (!candidates.length && query.kind !== 'action' && keywords.length) {
    const fallback = new Set<string>()
    for (const raw of keywords) {
      const clean = raw.trim()
      if (/^[\p{Script=Han}]{3,12}$/u.test(clean)) {
        const core = clean.replace(/(?:的)?(?:图片|照片|截图|笔记|记录|条目|事情|东西|内容|场景|画面|图)$/u, '').trim()
        if (core.length >= 2 && core !== clean) fallback.add(core)
      }
      if (/颜色|色彩/.test(clean)) fallback.add('颜色|配色|色彩')
      else if (/配色/.test(clean)) fallback.add('颜色|配色|色彩')
    }
    if (fallback.size) {
      const softTerms = [...fallback].map((t) => ({
        text: t,
        pattern: new RegExp(t.includes('|') ? t : t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu'),
      }))
      candidates = collect(softTerms, 1)
    }
  }
  return candidates.slice(0, RECALL_TOP_K).map(({ entry, ai }) => cite(entry, ai, terms, question))
}

// ── 能力大补（2026-09-29）：store 编排复用的纯函数 ─────────────────────────

// 本地日键 YYYY-MM-DD：经 new Date(iso) 取本地年月日，兼容 +08:00 与 Z 两种 ISO
// （与 home/helpers localDateKey 同算法；chatHistory 给每条历史带日期前缀用）。
export function dateKey(iso: string): string {
  const d = new Date(iso)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// timeIntent 时注入 answer 轮的当前时间行（extraSystem 第一行）：
// zh「当前时间：2026-09-29 周二 10:30」/ en「Current time: 2026-09-29 Tue 10:30」。
export function currentTimeLine(now: Date): string {
  const key = dateKey(now.toISOString())
  const [y, m, d] = key.split('-').map(Number)
  const zh = getCurrentLang() === 'zh'
  const weekday = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', { weekday: 'short' }).format(new Date(y, m - 1, d))
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  return zh ? `当前时间：${key} ${weekday} ${hh}:${mm}` : `Current time: ${key} ${weekday} ${hh}:${mm}`
}

// action 分支新类别 slug 化：小写、空白→连字符、去 [^a-z0-9一-龥-]；清洗后为空 →
// 'cat-'+label 再清洗兜底（'cat-' 字符全在允许集，结果至少 'cat-'，永不返空串）。
export function slugifyCategoryLabel(label: string): string {
  const clean = (s: string): string =>
    s.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9一-龥-]/g, '')
  return clean(label) || clean(`cat-${label}`)
}

// action 分支类别解析：categorySlug 命中现有类别 → 用；否则 categoryLabel 对现有类别的
// label/aliases 做大小写不敏感匹配；都不中 → 新涌现类别（slug 化 categoryLabel）。
export function resolveActionCategory(
  action: { categorySlug?: string; categoryLabel?: string },
  categories: Category[],
): { slug: string; label: string; isNew: boolean } {
  if (action.categorySlug) {
    const hit = categories.find((c) => c.slug === action.categorySlug)
    if (hit) return { slug: hit.slug, label: hit.label, isNew: false }
  }
  const want = (action.categoryLabel ?? '').trim().toLowerCase()
  if (want) {
    const hit = categories.find(
      (c) =>
        c.label.trim().toLowerCase() === want ||
        c.aliases.some((al) => al.trim().toLowerCase() === want),
    )
    if (hit) return { slug: hit.slug, label: hit.label, isNew: false }
  }
  const label = action.categoryLabel?.trim() || action.categorySlug || ''
  return { slug: slugifyCategoryLabel(label), label, isNew: true }
}
