import { lazy, Suspense } from 'react'
import type { Entry } from '@/domain/types'

const Card = lazy(() => import('./QuoteCard'))

export function QuoteCard(props: { entry: Pick<Entry, 'createdAt' | 'parts' | 'title'>; fullText?: boolean; onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <Card {...props} />
    </Suspense>
  )
}
