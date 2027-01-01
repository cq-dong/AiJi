import { libraryFields, projectKey, projectName, validProjectName } from '@/domain/library'
import type { Entry, EntryAi } from '@/domain/types'

export interface ReviewPick {
  entry: Entry
  related?: Entry
  reason: 'thread' | 'anniversary' | 'favorite' | 'resurface' | 'milestone'
  topic?: string
  days: number
}

interface ReviewArgs {
  entries: Entry[]
  aiByEntry: Record<string, EntryAi>
  today: Date
  ownerId: string
  labels?: ReadonlyMap<string, string>
  limit?: number
  excludeIds?: ReadonlySet<string>
  onlyIds?: ReadonlySet<string>
}

// Compare local calendar dates, including days with 23 or 25 hours.
function dayNumber(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000
}

function parseDate(iso: string) {
  if (typeof iso !== 'string' || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(iso)) return
  // Date.parse silently rolls e.g. Feb 30 into March.
  const date = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso)
  if (Number.isFinite(date.getTime()) && new Date(iso.slice(0, 10)).getUTCDate() === Number(iso.slice(8, 10))) {
    return date
  }
}

const statuses = new Set<Entry['status']>(['idle', 'processing', 'ready', 'failed', 'offline-pending'])
const milestones = new Set([7, 30, 100, 180, 500, 1000])
const generic = new Set((
  '我 自己 我们 大家 同事 朋友 家人 用户 未知 其他 无 未分类 今天 昨天 明天 早上 上午 中午 下午 晚上 最近 这次 ' +
  '这个 那个 一下 一个 一些 可以 需要 继续 完成 准备 讨论 整理 问题 内容 相关 记录 笔记 日记 随记 随手记 生活 日常 ' +
  '工作 学习 项目 计划 总结 进展 会议 待办 想法 设计 复盘 安排 分享 提醒 语音 录音 照片 图片 视频 测试 更新 ' +
  '会议纪要 项目进展 工作计划 工作记录 工作总结 日常记录 学习笔记 生活日常 灵感 反思 心情 任务 个人 重要 说话人 发言人 ' +
  'these those this that with from about have will were there then what should just need today tomorrow yesterday ' +
  'the and are for our some you has but can not all could would more another please thanks new other unknown ai ' +
  'work life daily study personal design project projects ideas idea notes note meeting meetings minutes plan plans ' +
  'progress update updates todo tasks task reminder journal diary review summary reflection recording speaker photo video test'
).split(' '))

interface DatedNote { entry: Entry; date: Date; days: number }
// 4 = membership, 3 = named facet, 2 = tag, 1 = text. A pair gets
// the weaker side's score, so mentions cannot outrank shared membership.
interface Clue { topic: string; strength: number }
interface Anchor extends Clue { note: DatedNote }

function currentAnalysis(entry: Entry, ai?: EntryAi) {
  if (!ai?.id || ai.entryId !== entry.id || (entry.aiId && entry.aiId !== ai.id)) return
  if (entry.status !== 'ready' && ai.modelUsed !== 'manual') return
  // Editing favorites and projects changes updatedAt without invalidating AI.
  const created = parseDate(ai.createdAt)
  if (created && (!entry.mediaChangedAt || created.getTime() >= Date.parse(entry.mediaChangedAt))) return ai
}

function clues(entry: Entry, ai: EntryAi | undefined, labels: ReviewArgs['labels'], fields = libraryFields(entry)) {
  const terms = new Map<string, Clue>()
  function add(value: unknown, strength: number) {
    if (!validProjectName(value)) return
    const topic = projectName(value)
    const key = projectKey(topic)
    if (strength < 4 && !key.split(/[^\p{L}\p{N}]+/u).some(
      w => [...w].length >= 2 && /\p{L}/u.test(w) && !generic.has(w),
    )) return
    if ((terms.get(key)?.strength ?? 0) < strength) terms.set(key, { topic, strength })
  }
  for (const name of fields.projects ?? []) add(name, 4)
  const current = currentAnalysis(entry, ai)
  if (current) {
    add(current.facets?.project, 3)
    add(current.facets?.event, 3)
    if (Array.isArray(current.facets?.person)) for (const person of current.facets.person.slice(0, 6)) add(person, 3)
    if (Array.isArray(current.tags)) {
      for (const tag of current.tags.slice(0, 16)) {
        if (typeof tag !== 'string') continue
        const label = labels?.get(tag) || tag
        if (/^(?:[a-f0-9-]{20,}|(?:tag|cat|aji_ref)[-_]?\d+)$/i.test(label)) continue
        add(label.replace(/^#+/, ''), 2)
      }
    }
  }
  // Bound work even for hour-long recordings. Keep source boundaries so two
  // unrelated blocks cannot accidentally form a phrase.
  let text = (entry.title || current?.titleSuggestion || '').slice(0, 96)
  for (const part of entry.parts.slice(0, 8)) {
    if (text.length >= 256) break
    if (part.type === 'video' && part.caption) text += '\n' + part.caption.slice(0, 96)
    const body = part.type === 'text' ? part.content : part.transcript
    if (body) text += '\n' + body.slice(0, 160)
  }
  text = text.slice(0, 256).normalize('NFKC')
  for (const tag of text.matchAll(/#([\p{L}\p{N}_-]+)/gu)) add(tag[1], 2)
  return { terms, text }
}

// Comparing a prefix could collapse different long notes or media recordings.
function copyKey(entry: Entry) {
  const part = entry.parts[0]
  if (entry.parts.length !== 1 || part?.type !== 'text' || part.content.length > 256 || (entry.title?.length ?? 0) > 256) return
  const body = projectKey(part.content)
  if (body.length >= 12) return projectKey(entry.title ?? '') + '\n' + body
}

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : undefined

// Segment only a small recent sample. Copy contiguous phrases, never stitch
// two keywords into a topic that did not appear in the note.
function phrases(text: string) {
  const terms = new Set<string>()
  const words = segmenter?.segment(text) ?? text.matchAll(/[\p{L}\p{N}]+/gu)
  let last = ''
  let end = 0
  for (const part of words) {
    const word = 'segment' in part ? part.segment : part[0]
    if (/^\s+$/u.test(word)) continue
    if (word.length < 2 || !/^[\p{L}\p{N}]+$/u.test(word) || !/\p{L}/u.test(word) || generic.has(word.toLowerCase())) {
      last = ''
      continue
    }
    const han = /\p{Script=Han}/u.test(word)
    if (last && part.index - end <= 1 && (han || last.length >= 3 && word.length >= 3)) {
      terms.add(text.slice(end - last.length, part.index + word.length))
    }
    if (han ? word.length >= 3 : word.length >= 4 && /[A-Z]/.test(word)) terms.add(word)
    if (terms.size >= 12) break
    last = word
    end = part.index + word.length
  }
  return terms
}

function recentIndex(notes: DatedNote[], ai: Record<string, EntryAi>, labels: ReviewArgs['labels']) {
  const index = new Map<string, Anchor>()
  const patterns = new Set<string>()
  let sampled = 0
  for (const note of notes) {
    const { terms, text } = clues(note.entry, ai[note.entry.id], labels)
    if (sampled++ < 32 && patterns.size < 160) {
      for (const topic of phrases(text)) {
        const key = topic.toLowerCase()
        if (key.length > 36 || !/^[\p{L}\p{N} ]+$/u.test(key)) continue
        patterns.add(key)
        if (!terms.has(key)) terms.set(key, { topic, strength: 1 })
      }
    }
    // Notes arrive newest first. Retain one witness per term, even when
    // thousands of recent notes share the same tag.
    for (const [key, clue] of terms) {
      if ((index.get(key)?.strength ?? 0) < clue.strength) index.set(key, { note, ...clue })
    }
  }
  // Only letters, digits and spaces reach this literal alternation. Match
  // longer phrases first and avoid "orbit" matching inside "orbital".
  const alternatives = [...patterns].sort((a, b) => b.length - a.length).join('|')
  const pattern = alternatives ? new RegExp('(?<![a-z0-9])(?:' + alternatives + ')(?![a-z0-9])', 'gu') : undefined
  return { index, pattern }
}

function connections(note: DatedNote, { terms, text }: ReturnType<typeof clues>, recent: ReturnType<typeof recentIndex>) {
  if (recent.pattern) {
    for (const [key] of text.toLowerCase().matchAll(recent.pattern)) {
      if (!terms.has(key)) terms.set(key, { topic: key, strength: 1 })
    }
  }
  // A second independent witness can still explain this note if another pick
  // already uses the first one. Repeated mentions never increase strength.
  const matches = new Map<string, { anchor: Anchor; strength: number }>()
  for (const [key, clue] of terms) {
    const anchor = recent.index.get(key)
    if (!anchor || anchor.note.days >= note.days) continue
    const strength = Math.min(clue.strength, anchor.strength)
    const id = anchor.note.entry.id
    const best = matches.get(id)
    if (!best || strength > best.strength || (strength === best.strength && anchor.topic.length > best.anchor.topic.length)) {
      matches.set(id, { anchor, strength })
    }
  }
  return [...matches.values()].sort((a, b) => b.strength - a.strength ||
    b.anchor.note.date.getTime() - a.anchor.note.date.getTime()).slice(0, 3)
}

// A reproducible daily tie-breaker even for sequential IDs. No clock or RNG.
function dailyWeight(id: string, day: number) {
  let hash = day
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619)
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b)
  return ((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32
}

export function rankRediscoveries({
  entries, aiByEntry, today, ownerId, labels, limit = 3, excludeIds, onlyIds,
}: ReviewArgs): ReviewPick[] {
  const day = dayNumber(today)
  if (!ownerId || !Number.isFinite(day) || !(limit >= 1) || onlyIds?.size === 0) return []

  const recent: DatedNote[] = []
  const candidates: DatedNote[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const { id } = entry
    if (!id || id.startsWith('draft-') || !statuses.has(entry.status) || entry.privateAt || entry.deletedAt ||
        (entry.ownerId ?? 'local') !== ownerId || excludeIds?.has(id) || seen.has(id)) continue
    const date = parseDate(entry.createdAt)
    if (!date) continue
    const days = day - dayNumber(date)
    if (days < 0) continue
    seen.add(id)
    const note = { entry, date, days }
    if (days < 7) recent.push(note)
    // Reopening today's picks must not narrow the evidence pool.
    if (days > 0 && (!onlyIds || onlyIds.has(id))) candidates.push(note)
  }
  if (!candidates.length) return []
  const byDate = (a: DatedNote, b: DatedNote) => b.date.getTime() - a.date.getTime() || (a.entry.id < b.entry.id ? -1 : 1)
  const evidence = recentIndex(recent.sort(byDate), aiByEntry, labels)
  const haveHistory = candidates.some(n => n.days >= 7)
  const count = !onlyIds && !haveHistory ? 1 : Math.floor(limit)
  const ranked: { pick: ReviewPick; score: number; projects?: string[]; backup?: boolean }[] = []
  for (const note of candidates) {
    const { entry, days, date } = note
    if (!onlyIds && haveHistory && days < 7) continue
    const fields = libraryFields(entry)
    const projects = fields.projects?.map(projectKey)
    const anniversary = date.getMonth() === today.getMonth() && date.getDate() === today.getDate()
    const favorite = fields.favoriteAt && parseDate(fields.favoriteAt)
    const saved = favorite && dayNumber(favorite) <= day
    const reason = anniversary ? 'anniversary' : milestones.has(days) ? 'milestone' : saved ? 'favorite' : 'resurface'
    const base = { anniversary: 100, milestone: 65, favorite: 50, resurface: 20 }[reason]
    const weight = dailyWeight(entry.id, day) * 8 + (saved ? 2 : 0)
    const age = reason === 'resurface' ? Math.min(8, Math.log2(days) - 2) : 0
    const matches = anniversary || !evidence.index.size ? [] :
      connections(note, clues(entry, aiByEntry[entry.id], labels, fields), evidence)
    ranked.push({
      pick: { entry, days, reason }, score: base + weight + age, projects, backup: !!matches.length,
    })
    for (const { anchor, strength } of matches) {
      ranked.push({
        pick: { entry, days, reason: 'thread', related: anchor.note.entry, topic: anchor.topic },
        score: 72 + strength * 4 + weight - anchor.note.days / 2, projects,
      })
    }
  }

  // First spread picks across reasons, projects and dates. Keep a non-thread option
  // for a note whose witness or topic was already used by a stronger pick.
  ranked.sort((a, b) => b.score - a.score ||
    (a.pick.entry.id === b.pick.entry.id ? 0 : a.pick.entry.id < b.pick.entry.id ? -1 : 1))
  const picks: ReviewPick[] = []
  const used = new Set<string>()
  const topics = new Set<string>()
  const copies = new Set<string>()
  const seenProjects = new Set<string>()
  const reasons = new Set<ReviewPick['reason']>()
  const dates = new Set<number>()
  for (const diverse of [true, false]) {
    for (const { pick, projects, backup } of ranked) {
      const { entry, related, topic, reason, days } = pick
      if (used.has(entry.id) || (related && used.has(related.id)) || (topic && topics.has(projectKey(topic)))) continue
      if (diverse && (backup || reasons.has(reason) || dates.has(days) || projects?.some(k => seenProjects.has(k)))) continue
      const copy = !onlyIds && copyKey(entry)
      if (copy && copies.has(copy)) continue
      picks.push(pick)
      if (picks.length === count) return picks
      used.add(entry.id)
      if (related) used.add(related.id)
      if (topic) topics.add(projectKey(topic))
      if (copy) copies.add(copy)
      for (const project of projects ?? []) seenProjects.add(project)
      reasons.add(reason)
      dates.add(days)
    }
  }
  return picks
}
