import { isPhotoPart } from './mediaRef'
import type { ChatSource, Entry, EntryAi, MediaAnchor } from './types'

export interface EntryText {
  text: string
  media?: MediaAnchor
}

// Each block is a real substring of one source. Do not split the model's
// description by order, punctuation or guesses about which photo it describes.
export function entryTexts(entry: Entry, ai?: EntryAi): EntryText[] {
  const blocks: EntryText[] = []
  const refs: Record<MediaAnchor['group'], string[]> = { images: [], videos: [] }
  for (const part of entry.parts) {
    if (part.type !== 'video') {
      const text = part.type === 'text' ? part.content : part.transcript
      if (text?.trim()) blocks.push({ text })
      continue
    }
    const group = isPhotoPart(part) ? 'images' : 'videos'
    refs[group].push(part.ref)
    if (part.caption?.trim()) {
      blocks.push({ text: part.caption, media: { kind: 'caption', group, ref: part.ref } })
    }
    if (part.transcript?.trim()) {
      blocks.push({ text: part.transcript, media: { kind: 'transcript', group, ref: part.ref } })
    }
  }
  for (const group of ['images', 'videos'] as const) {
    const text = ai?.mediaDescription?.[group]
    const members = refs[group]
    if (!members.length || !text?.trim()) continue
    const media: MediaAnchor = { kind: 'ai', group }
    if (members.length === 1 && members[0]) media.ref = members[0]
    blocks.push({ text, media })
  }
  return blocks
}

export function detailPath(id: string, media?: MediaAnchor): string {
  const path = '/detail/' + encodeURIComponent(id)
  if (!media) return path
  return path + (media.ref ? '?media=' + encodeURIComponent(media.ref) : '?mediaGroup=' + media.group)
}

// Citations survive a note edit only if the same source still contains the quote.
// Never reassign a group description to a remaining photo, even if the text agrees.
export function liveMediaExcerpt(blocks: EntryText[], source?: ChatSource) {
  const anchor = source?.media
  if (!anchor || !source.excerpt.trim()) return
  const block = blocks.find(({ media, text }) => media?.kind === anchor.kind &&
    media.group === anchor.group && media.ref === anchor.ref && text.includes(source.excerpt))
  if (block?.media) return { media: block.media, text: source.excerpt }
}

// Normalize only equal-width code units so offsets still point into the original.
export function foldWidth(text: string): string {
  return text.replace(/[！-～　]/g, c => c.normalize('NFKC'))
}

export function spacedHanPattern(text: string): RegExp | undefined {
  if (!/^\p{Script=Han}{2,32}$/u.test(text)) return
  return new RegExp(Array.from(text).map((ch, index, chars) => {
    if (!index) return ch
    const separator = index >= 2 && chars.length - index >= 2 ? '(?:\\s{0,3}|的)' : '\\s{0,3}'
    return separator + ch
  }).join(''), 'u')
}
