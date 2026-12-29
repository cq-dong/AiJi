import { useLayoutEffect, useRef } from 'react'

// Android injects --safe-ime after focus. A mobile browser may instead shrink
// or pan its visual viewport. Use the larger occlusion only once, and reveal
// the field again when the editor's actual scrollable area changes.
export function useEditorViewport() {
  const viewport = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroll = viewport.current
    const editor = scroll?.closest<HTMLElement>('.detail-editor')
    if (!scroll || !editor) return
    const visual = window.visualViewport
    const reveal = () => {
      const field = document.activeElement
      if (!(field instanceof HTMLElement) || !scroll.contains(field)) return
      const box = field.getBoundingClientRect()
      const bounds = scroll.getBoundingClientRect()
      if (box.bottom > bounds.bottom - 12 || box.top < bounds.top + 8) {
        field.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      }
    }
    const resize = () => {
      const occluded = visual && visual.scale === 1 && window.innerHeight - visual.height > 80
      const top = occluded ? visual.offsetTop : 0
      const bottom = occluded ? Math.max(0, window.innerHeight - visual.height - top) : 0
      editor.style.setProperty('--detail-visual-top', top + 'px')
      editor.style.setProperty('--detail-visual-bottom', bottom + 'px')
      reveal()
    }
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(reveal)
    const focus = () => {
      observer?.disconnect()
      observer?.observe(scroll)
      // A growing caption can cross the keyboard edge after focus.
      const field = document.activeElement
      if (field instanceof HTMLTextAreaElement && scroll.contains(field)) observer?.observe(field)
      reveal()
    }
    focus()
    visual?.addEventListener('resize', resize)
    visual?.addEventListener('scroll', resize)
    scroll.addEventListener('focusin', focus)
    resize()
    return () => {
      observer?.disconnect()
      visual?.removeEventListener('resize', resize)
      visual?.removeEventListener('scroll', resize)
      scroll.removeEventListener('focusin', focus)
    }
  }, [])
  return viewport
}
