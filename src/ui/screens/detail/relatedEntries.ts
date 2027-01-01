import { projectKey } from '@/domain/library'
import { getCurrentOwner } from '@/app/currentOwner'
import { focusAnalysis, visibleNote } from '@/app/focusChat'
import { entryTexts } from '@/domain/mediaEvidence'
import type { Entry, EntryAi, Tag } from '@/domain/types'

type Reason = { kind: 'originalLink' | 'replyLink' | 'project' | 'person' | 'tags' | 'text'; value: string }
type Match = { id: string; title: string; createdAt: string; reason: Reason; score: number }

const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'word' })
  : undefined
const generic = new Set((
  '自己 我们 大家 同事 朋友 用户 未知 其他 今天 昨天 明天 早上 上午 中午 下午 晚上 最近 这次 这个 那个 一下 一个 一些 ' +
  '可以 需要 继续 完成 准备 讨论 整理 问题 内容 相关 记录 笔记 日记 随记 生活 工作 学习 项目 计划 总结 进展 会议 待办 想法 ' +
  'me my we us it is to at on of in by as an be do or so if the and for this that with from about have will was are you our ' +
  'your they their has had were there then what how all can should just need today tomorrow work project notes note meeting plan update'
).split(' '))

function key(value: string) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

function specific(word: string) {
  return word.length >= 2 && /\p{L}/u.test(word) && !generic.has(word)
}

function terms(title: string, body: string, probe?: string[]) {
  const words = new Map<string, string>()
  // Skip segmentation when there is no possible overlap. Only whole words
  // count as evidence (e.g. "orbit" must not match "orbital").
  if (probe) {
    const text = key(title + '\n' + body)
    if (!probe.some(word => text.includes(word))) return words
  }
  function add(word: string) {
    const normalized = key(word)
    if (specific(normalized) && !words.has(normalized)) words.set(normalized, word)
  }
  // Keep the original spelling for the explanation. Repetition and an
  // automatically copied first line must not count as independent clues.
  for (const text of [title, body]) {
    if (segmenter) {
      for (const part of segmenter.segment(text)) if (part.isWordLike && part.segment.length > 1) add(part.segment)
    } else {
      for (const word of text.match(/[\p{L}\p{N}]+/gu) ?? []) add(word)
    }
  }
  return words
}

function clues(entry: Entry, ai: EntryAi | undefined, labels: Map<string, string>, probe?: string[]) {
  const title = entry.title?.trim() || ai?.titleSuggestion?.trim() || ''
  const body = entryTexts(entry).map(block => block.text.trim()).join('\n')
  const tags = new Map<string, string>()
  for (const slug of ai?.tags ?? []) {
    const label = labels.get(slug)?.trim() || slug.trim()
    const normalized = key(label)
    if (specific(normalized)) tags.set(normalized, label)
  }
  return {
    title, body, tags, words: terms(title, body, probe),
    project: ai?.facets.project?.trim() ?? '',
    people: (ai?.facets.person ?? []).map(name => name.trim()).filter(name => specific(key(name))),
  }
}

type Clues = ReturnType<typeof clues>

function compare(a: Clues, b: Clues) {
  const project = specific(key(a.project)) && key(a.project) === key(b.project)
  const person = a.people.find(name => b.people.some(other => key(name) === key(other)))
  const tags = [...a.tags].filter(([name]) => b.tags.has(name)).map(([, label]) => '#' + label)
  const [small, large] = a.words.size <= b.words.size ? [a.words, b.words] : [b.words, a.words]
  const shared = [...small.keys()].filter(word => large.has(word))
  const dice = 2 * shared.length / (a.words.size + b.words.size || 1)
  const title = key(a.title)
  const sameTitle = title.length >= 4 && title === key(b.title) && shared.some(word => title.includes(word))
  const similar = sameTitle || (shared.length >= 2 && dice >= 0.2)

  // A named project/person is direct evidence. Otherwise require multiple
  // independent tags or substantial word overlap. Never fill by recency.
  let reason: Reason
  if (project) reason = { kind: 'project', value: a.project }
  else if (person) reason = { kind: 'person', value: person }
  else if (tags.length >= 2) reason = { kind: 'tags', value: tags.slice(0, 2).join(' · ') }
  else if (similar) reason = {
    kind: 'text',
    value: sameTitle ? a.title : shared.slice(0, 2).map(word => a.words.get(word)).join(' · '),
  }
  else return

  const score = (project ? 8 : 0) + (person ? 6 : 0) + 2 * Math.min(3, tags.length)
    + (sameTitle ? 4 : 0) + 4 * dice + Math.min(3, shared.length)
  return { reason, score }
}

export function relatedEntries(
  current: Entry, entries: Entry[], aiByEntry: Record<string, EntryAi>, tags: Tag[], storedAi?: EntryAi,
): Match[] {
  if (!visibleNote(current)) return []
  const owner = getCurrentOwner()
  const labels = new Map(tags.filter(tag => !tag.ownerId || tag.ownerId === owner).map(tag => [tag.slug, tag.label]))
  const analysis = storedAi && !aiByEntry[current.id] ? { [current.id]: storedAi } : aiByEntry
  const source = clues(current, focusAnalysis(current, analysis), labels)
  // Do not scan a candidate once per word of a long transcript.
  const probe = source.words.size <= 64 ? [...source.words.keys()] : undefined
  const projects = new Set(current.projects?.map(projectKey))
  const seen = new Set([current.id])
  const matches: Match[] = []
  for (const entry of entries) {
    if (seen.has(entry.id) || !visibleNote(entry)) continue
    seen.add(entry.id)
    const candidate = clues(entry, focusAnalysis(entry, aiByEntry), labels, probe)
    const shared = entry.projects?.find(p => projects.has(projectKey(p)))
    const explicit: Reason | undefined = current.reflectionOf === entry.id ? { kind: 'originalLink', value: '' }
      : entry.reflectionOf === current.id ? { kind: 'replyLink', value: '' }
      : shared ? { kind: 'project', value: shared } : undefined
    const match = explicit ? { reason: explicit, score: explicit.kind === 'project' ? 40 : 60 }
      : compare(source, candidate)
    if (!match) continue
    const title = candidate.title || candidate.body.slice(0, 96).split('\n', 1)[0].replace(/[\uD800-\uDBFF]$/, '')
    matches.push({ id: entry.id, title, createdAt: entry.createdAt, ...match })
  }
  return matches.sort((a, b) => b.score - a.score || Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, 3)
}
