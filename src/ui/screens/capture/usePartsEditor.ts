import { useRef, useState } from 'react'
import { useUiStore } from '@/app/store'
import type { EntryPart, TextPart } from '@/domain/types'
import { isPhotoPart } from '@/domain/mediaRef'

type Undo =
  | { kind: 'remove'; index: number; part: EntryPart }
  | { kind: 'insert'; index: number; split?: boolean }
  | { kind: 'move'; index: number; to: number }
  | { kind: 'caption'; index: number; caption?: string }

const get = useUiStore.getState
const text = (content: string): TextPart => ({ type: 'text', mediaType: 'text', content })
export const hasContent = (part: EntryPart) => part.type !== 'text' || !!part.content.trim()

// Only reverse the affected operation. Restoring an entire parts snapshot would
// silently roll back later typing and recordings that finished in the meantime.
export function usePartsEditor() {
  const [history, setHistory] = useState<Undo[]>([])
  const [selectedIndex, select] = useState<number>()
  const [captioning, setCaptioning] = useState(false)
  const captionStarted = useRef(false)
  // The picker returns a single file. Repeated picks at the same insertion
  // point belong together even when the first photo split a paragraph.
  const inserted = useRef<EntryPart | null>(null)
  const caret = useRef<{ index: number; offset: number } | null>(null)

  function deselect() {
    select(undefined)
    setCaptioning(false)
  }
  function pick(index: number) {
    setCaptioning(false)
    select(index === selectedIndex ? undefined : index)
  }
  function remember(action: Undo) {
    inserted.current = null
    setHistory(previous => [...previous.slice(-19), action])
  }
  function reset() {
    deselect()
    inserted.current = null
    setHistory([])
    caret.current = null
  }
  function changeText(index: number, value: string) {
    inserted.current = null
    const next = get().capture.parts.slice()
    const part = next[index]
    if (part && part.type !== 'text') return
    next[index] = part ? { ...part, content: value } : text(value)
    get().setCaptureParts(next)
  }
  function remove(index: number) {
    const next = get().capture.parts.slice()
    const [part] = next.splice(index, 1)
    if (!part) return
    remember({ kind: 'remove', index, part })
    deselect()
    get().setCaptureParts(next)
  }
  function move(delta: number) {
    if (selectedIndex === undefined) return
    const next = get().capture.parts.slice()
    const to = selectedIndex + delta
    if (!next[to]) return
    remember({ kind: 'move', index: selectedIndex, to })
    next.splice(to, 0, ...next.splice(selectedIndex, 1))
    get().setCaptureParts(next)
    select(to)
  }
  function beginCaption() {
    captionStarted.current = false
    setCaptioning(true)
  }
  function changeCaption(caption: string) {
    if (selectedIndex === undefined) return
    const next = get().capture.parts.slice()
    const part = next[selectedIndex]
    if (part?.type !== 'video' || !isPhotoPart(part)) return
    if (!captionStarted.current) {
      remember({ kind: 'caption', index: selectedIndex, caption: part.caption })
      captionStarted.current = true
    }
    next[selectedIndex] = { ...part, caption: caption || undefined }
    get().setCaptureParts(next)
  }
  function insertText(after?: number) {
    const next = get().capture.parts.slice()
    if (after !== undefined && !next[after]) return next.length
    const index = after === undefined ? next.length : after + 1
    if (index === next.length && next.at(-1)?.type !== 'text') return index
    if (next[index]?.type === 'text' && !hasContent(next[index])) return index
    remember({ kind: 'insert', index })
    next.splice(index, 0, text(''))
    get().setCaptureParts(next)
    return index
  }
  // Capture the selection before the native picker steals focus. addPart
  // registers the Blob first, then setCaptureParts places that same object.
  function rememberCaret(field: HTMLTextAreaElement | null) {
    caret.current = field?.dataset.index
      ? { index: Number(field.dataset.index), offset: field.selectionEnd }
      : null
  }
  function insertMedia(part: EntryPart, blob: Blob) {
    const next = get().capture.parts.slice()
    const anchor = caret.current
    caret.current = null
    const target = anchor && next[anchor.index]
    const previous = inserted.current ? next.indexOf(inserted.current) : -1
    let index = !anchor && previous >= 0 ? previous + 1 : next.length
    let split = false
    if (anchor && target?.type === 'text') {
      index = anchor.index
      if (anchor.offset >= target.content.length) index++
      else if (anchor.offset > 0) {
        const left = { ...target, content: target.content.slice(0, anchor.offset) }
        const right = { ...target, content: target.content.slice(anchor.offset) }
        next.splice(index, 1, left, right)
        index++
        split = true
      }
    }
    get().addPart(part, blob)
    if (index !== next.length) {
      next.splice(index, 0, part)
      get().setCaptureParts(next)
    }
    remember({ kind: 'insert', index, split })
    inserted.current = part
  }
  function undo() {
    const last = history.at(-1)
    if (!last) return
    const next = get().capture.parts.slice()
    const { index } = last
    switch (last.kind) {
      case 'remove':
        next.splice(index, 0, last.part)
        break
      case 'insert': {
        next.splice(index, 1)
        const left = next[index - 1]
        const right = next[index]
        if (last.split && left?.type === 'text' && right?.type === 'text') {
          next.splice(index - 1, 2, { ...left, content: left.content + right.content })
        }
        break
      }
      case 'move':
        next.splice(index, 0, ...next.splice(last.to, 1))
        break
      case 'caption': {
        const part = next[index]
        if (part?.type === 'video') next[index] = { ...part, caption: last.caption }
        break
      }
    }
    inserted.current = null
    setHistory(h => h.slice(0, -1))
    deselect()
    get().setCaptureParts(next)
  }
  function prepareSave() {
    const { parts } = get().capture
    const filled = parts.filter(hasContent)
    if (!filled.length) return false
    if (filled.length !== parts.length) {
      // Dropping blank lines changes indices referenced by the undo stack.
      reset()
      get().setCaptureParts(filled)
    }
    return true
  }
  return {
    selectedIndex, captioning, pick, deselect, beginCaption, changeCaption,
    changeText, remove, move, rememberCaret, insertMedia, insertText, prepareSave,
    undo, history, reset,
  }
}
