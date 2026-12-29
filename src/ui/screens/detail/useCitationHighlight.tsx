import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { isPhotoPart } from '@/domain/mediaRef'
import type { EntryPart } from '@/domain/types'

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

// Older citations can span nonempty parts separated by a newline. Only the
// original strings supply rendered text, never the router state or separators.
function findCitation(parts: EntryPart[], excerpt: string) {
  const literal = excerpt.trim()
  const core = literal.replace(/(?:…|\.{3})+/g, (dots, at: number) =>
    at === 0 || at + dots.length === literal.length ? '' : dots,
  ).trim()
  if (!core) return

  const texts = parts.map((part) => part.type === 'text' ? part.content : part.transcript ?? '')
  const source = texts.filter(Boolean).join('\n')
  const needle = literal !== core && source.includes(literal) ? literal : core
  const start = source.indexOf(needle)
  if (start < 0) return

  const end = start + needle.length
  const ranges = new Map<number, { from: number; to: number; first: boolean }>()
  let offset = 0
  for (let i = 0; i < texts.length && offset < end; i++) {
    const length = texts[i].length
    if (!length) continue
    if (offset + length > start) {
      ranges.set(i, {
        from: Math.max(0, start - offset),
        to: Math.min(length, end - offset),
        first: ranges.size === 0,
      })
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
  return {
    group,
    missing: refs?.size === 0,
    clear: () => setCleared(key),
    renderText(text: string, index: number) {
      const range = ranges?.get(index)
      if (!range) return text
      const { from, to, first } = range
      return <>
        {text.slice(0, from)}
        <mark className="detail-citation" ref={first ? target : undefined}>{text.slice(from, to)}</mark>
        {text.slice(to)}
      </>
    },
  }
}
