import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { isPhotoPart } from '@/domain/mediaRef'
import type { EntryPart, MeetingTurn } from '@/domain/types'
import { detailText } from './helpers'

export interface Citation {
  key: string
  excerpt?: string
  media?: string
  group?: 'images' | 'videos'
}

export function readCitation(key: string, search: string, highlight: unknown): Citation | undefined {
  const params = new URLSearchParams(search)
  const media = params.get('media')
  if (media) return { key, media }
  const group = params.get('mediaGroup')
  if (group === 'images' || group === 'videos') return { key, group }
  if (typeof highlight === 'string') return { key, excerpt: highlight }
}

type Range = { from: number; to: number; first: boolean }
type TurnField = 'time' | 'name' | 'text'

// Offsets refer to the stored transcript, including "[mm:ss] Name" prefixes
// in the original language. Advance monotonically so repeated replies remain
// distinguishable and also accept plain turns joined without speaker labels.
function locateTurns(source: string, turns: MeetingTurn[], range: Range) {
  const hits = new Map<number, Range & { field: TurnField }>()
  let cursor = 0
  for (let i = 0; i < turns.length && cursor < range.to; i++) {
    const { text } = turns[i]
    const prefix = source.slice(cursor, cursor + 64).match(/^\[\d+:\d\d\] [^\n]+?[：:] ?/)?.[0]
    const start = prefix && source.startsWith(text, cursor + prefix.length)
      ? cursor + prefix.length : source.indexOf(text, cursor)
    if (start < 0) break
    const end = start + text.length
    if (end > range.from) {
      const field = range.to > start ? 'text' : range.to <= cursor + 7 ? 'time' : 'name'
      hits.set(i, { field, from: Math.max(0, range.from - start), to: range.to - start, first: range.first && !hits.size })
    }
    cursor = end + (source[end] === '\n' ? 1 : 0)
  }
  return hits
}

// Older citations can span nonempty parts separated by a newline. Only the
// original strings supply rendered text, never the router state or separators.
function findCitation(parts: EntryPart[], excerpt: string) {
  const literal = excerpt.trim()
  const core = literal.replace(/(?:…|\.{3})+/g, (dots, at: number) =>
    at === 0 || at + dots.length === literal.length ? '' : dots,
  ).trim()
  if (!core) return

  const texts = parts.map(detailText)
  const source = texts.filter(Boolean).join('\n')
  const needle = literal !== core && source.includes(literal) ? literal : core
  const start = source.indexOf(needle)
  if (start < 0) return

  const end = start + needle.length
  const ranges = new Map<number, Range & { turns?: ReturnType<typeof locateTurns> }>()
  let offset = 0
  for (let i = 0; i < texts.length && offset < end; i++) {
    const length = texts[i].length
    if (!length) continue
    if (offset + length > start) {
      const range = {
        from: Math.max(0, start - offset),
        to: Math.min(length, end - offset),
        first: ranges.size === 0,
      }
      const part = parts[i]
      const turns = part.type === 'audio' ? part.meeting?.turns : undefined
      ranges.set(i, turns?.length ? { ...range, turns: locateTurns(texts[i], turns, range) } : range)
    }
    offset += length + 1
  }
  return ranges
}

export function useCitationHighlight(parts: EntryPart[] | undefined, citation: Citation | undefined, article: RefObject<HTMLElement | null>) {
  const [cleared, setCleared] = useState<string>()
  const key = citation?.key
  const active = parts && key !== cleared ? citation : undefined
  const { excerpt, media, group } = active ?? {}
  const ranges = useMemo(() => parts && excerpt ? findCitation(parts, excerpt) : undefined, [parts, excerpt])
  const refs = useMemo(() => {
    if (!parts || (!media && !group)) return
    const matches = new Set<string>()
    for (const p of parts) {
      if (p.type === 'text') continue
      if (media ? p.ref === media : p.type === 'video' && isPhotoPart(p) === (group === 'images')) matches.add(p.ref)
    }
    return matches
  }, [parts, media, group])
  const target = useRef<HTMLElement>(null)
  const scrolled = useRef<{ key: string; scrollTop?: number } | null>(null)

  // The entry may arrive after hydration. Once located, don't take the reader
  // back to the quote on sync, language changes or closing an editor.
  useLayoutEffect(() => {
    const body = article.current
    if (!body || !key) return
    // Never interpolate a URL-supplied reference into a CSS selector. A
    // group citation refers to the entire set, only the scroll anchor is first.
    const matches = refs ? Array.from(body.querySelectorAll<HTMLElement>('[data-media-ref]'))
      .filter((node) => refs.has(node.dataset.mediaRef!)) : []
    const mark = ranges ? target.current : matches[0]
    if (!mark) return
    for (const node of matches) node.dataset.cited = group ?? 'media'
    const main = mark.closest('main')
    const locate = () => {
      const tall = main && mark.getBoundingClientRect().height > main.clientHeight * 0.7
      mark.scrollIntoView?.({ block: tall ? 'start' : 'center', inline: 'nearest' })
      scrolled.current = { key, scrollTop: main?.scrollTop }
    }
    if (scrolled.current?.key !== key) locate()

    // A late image or video can push the passage completely out of view.
    // Correct that shift only while the reader is still at our scroll position.
    const observer = main && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (!body.contains(mark) || main.scrollTop !== scrolled.current?.scrollTop) {
        observer?.disconnect()
        return
      }
      const top = mark.getBoundingClientRect().top
      const header = body.closest('.detail-page')?.querySelector('.detail-toolbar')
      if (top < (header?.getBoundingClientRect().bottom ?? 0) || top >= main.getBoundingClientRect().bottom) locate()
    }) : undefined
    observer?.observe(body)
    return () => {
      observer?.disconnect()
      for (const node of matches) delete node.dataset.cited
    }
  }, [key, ranges, refs, group, article])

  if (!ranges && !refs) return
  function marked(text: string, { from, to, first }: Range) {
    return <>
      {text.slice(0, from)}
      <mark className="detail-citation" ref={first ? target : undefined}>{text.slice(from, to)}</mark>
      {text.slice(to)}
    </>
  }
  return {
    group,
    missing: refs?.size === 0,
    clear: () => setCleared(key),
    renderText(text: string, index: number) {
      const range = ranges?.get(index)
      return range ? marked(text, range) : text
    },
    meeting(index: number) {
      const hits = ranges?.get(index)?.turns
      const first = hits?.keys().next().value
      if (!hits || first === undefined) return
      return {
        key, first,
        render(turn: number, field: TurnField, value: string) {
          const hit = hits.get(turn)
          if (hit?.field !== field) return value
          return marked(value, field === 'text' ? hit : { ...hit, from: 0, to: value.length })
        },
      }
    },
  }
}
