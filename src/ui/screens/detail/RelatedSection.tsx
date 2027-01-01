import { useId, useMemo } from 'react'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import type { Entry, EntryAi } from '@/domain/types'
import { formatTitle } from './helpers'
import { relatedEntries } from './relatedEntries'

export function RelatedSection({ entry, storedAi, onOpen, onAsk }: {
  entry: Entry
  storedAi?: EntryAi
  onOpen: (id: string) => void
  onAsk: (id: string) => void
}) {
  const t = useT()
  const heading = useId()
  const entries = useUiStore(s => s.entries)
  const aiByEntry = useUiStore(s => s.aiByEntry)
  const tags = useUiStore(s => s.tags)
  const matches = useMemo(
    () => relatedEntries(entry, entries, aiByEntry, tags, storedAi),
    [entry, entries, aiByEntry, tags, storedAi],
  )
  if (!matches.length) return null

  return (
    <section className="detail-related" aria-labelledby={heading}>
      <h2 id={heading}>{t('detail.related')}</h2>
      <ul>
        {matches.map(({ id, title, createdAt, reason }, index) => (
          <li key={id}>
            <button className="detail-related__note" type="button" onClick={() => onOpen(id)}>
              <span id={heading + index}>{title || formatTitle(createdAt)}</span>
              <span>{reason.kind === 'originalLink' || reason.kind === 'replyLink'
                ? t(`review.${reason.kind}`) : t(`detail.related.${reason.kind}`, { value: reason.value })}</span>
            </button>
            <button type="button" className="detail-read" aria-describedby={heading + index} onClick={() => onAsk(id)}>
              {t('detail.askBoth')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
