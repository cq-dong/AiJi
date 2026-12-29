import { useEffect, useRef } from 'react'

// Simple selector preserves document order in browsers and the test DOM;
// eligibility is checked after collection (including explicit negative tabindex).
const focusableSelector = 'button, a[href], input, textarea, select, [tabindex]'

// Keep keyboard focus inside the topmost modal and restore its opener on close.
export function useDialogFocus(onDismiss: () => void | false) {
  const dialog = useRef<HTMLDivElement>(null)
  const dismiss = useRef(onDismiss)
  useEffect(() => { dismiss.current = onDismiss }, [onDismiss])

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusable = () => Array.from(element.querySelectorAll<HTMLElement>(focusableSelector))
      .filter((candidate) => {
        if (candidate.tabIndex < 0 || candidate.matches(':disabled, input[type="hidden"]') || candidate.closest('[hidden], [inert], [aria-hidden="true"]')) return false
        for (let node: HTMLElement | null = candidate; node; node = node.parentElement) {
          const style = getComputedStyle(node)
          if (style.display === 'none' || style.visibility === 'hidden') return false
          if (node === element) break
        }
        return true
      })
    const initial = element.querySelector<HTMLElement>('[data-dialog-initial-focus]') ?? focusable()[0] ?? element
    if (!element.contains(document.activeElement)) initial.focus({ preventScroll: true })

    const onKeyDown = (event: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]')
      if (event.defaultPrevented || dialogs[dialogs.length - 1] !== element) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        dismiss.current()
      } else if (event.key === 'Tab') {
        const targets = focusable()
        if (targets.length === 0) {
          event.preventDefault()
          element.focus({ preventScroll: true })
          return
        }
        const first = targets[0]
        const last = targets[targets.length - 1]
        const outside = !element.contains(document.activeElement)
        if (event.shiftKey && (document.activeElement === first || outside)) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (document.activeElement === last || outside)) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      const remaining = [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')].filter((node) => node !== element)
      const top = remaining.at(-1)
      if (opener?.isConnected && !opener.matches(':disabled') && !opener.closest('[inert], [aria-hidden="true"]') && (!top || top.contains(opener))) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [])

  return dialog
}
