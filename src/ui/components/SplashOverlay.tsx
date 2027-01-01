import { useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useUiStore } from '@/app/store'

// Use the local mark while the store loads. Never delay a ready capture screen.
export function SplashOverlay() {
  const hydrated = useUiStore(s => s.hydrated)
  const reduce = useReducedMotion()
  const [started, setStarted] = useState(hydrated)
  if (hydrated && !started) setStarted(true)
  return (
    <AnimatePresence>
      {!started && (
        <motion.div aria-hidden initial={false} exit={{ opacity: 0 }} transition={{ duration: reduce ? 0 : .16 }}
          className="pointer-events-none fixed inset-0 z-[100] grid place-items-center bg-[var(--folio-paper)]">
          <img src="/favicon.svg" width="84" height="84" alt="" />
        </motion.div>
      )}
    </AnimatePresence>
  )
}
