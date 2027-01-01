import { projectKey } from '@/domain/library'
import { useState } from 'react'
import { ArrowUpRight, Check, ChevronRight, Star } from 'lucide-react'
import { getCurrentLang } from '@/app/currentLang'
import { getOwnerRevision } from '@/app/currentOwner'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import { entryTexts } from '@/domain/mediaEvidence'
import type { ReviewPick } from '@/domain/rediscovery'
import type { Entry } from '@/domain/types'
import { modalityLabel } from '@/ui/screens/home/helpers'

function NoteDate({ iso }: { iso: string }) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const text = date.toLocaleDateString(getCurrentLang() === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: 'short', day: 'numeric',
  })
  return <time dateTime={iso}>{text}</time>
}

// Keep the source order, including captions and transcripts. An AI summary
// must never appear here as if the user had written it.
function excerpt(entry: Entry, limit: number) {
  let text = ''
  for (const block of entryTexts(entry)) {
    const line = block.text.trim()
    if (!text && line === entry.title?.trim()) continue
    text += (text ? '\n' : '') + line
    if (text.length > limit) return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…'
  }
  return text
}

function Favorite({ entry }: { entry: Entry }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const on = !!entry.favoriteAt
  const revision = getOwnerRevision()

  async function toggle() {
    if (busy || revision !== getOwnerRevision()) return
    setBusy(true)
    setFailed(false)
    try {
      await useUiStore.getState().setFavorite(entry.id, !on)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return <>
    <button type="button" className="review-star" aria-pressed={on} disabled={busy}
      aria-label={t(on ? 'review.favoriteRemove' : 'review.favoriteAdd')} onClick={toggle}>
      <Star size={21} fill={on ? 'currentColor' : 'none'} aria-hidden />
    </button>
    {failed && <p className="review-error" role="alert">{t('review.favoriteError')}</p>}
  </>
}

function RelatedNote({ entry, open }: { entry: Entry; open: (id: string) => void }) {
  const t = useT()
  const title = entry.title?.trim()
  const text = excerpt(entry, 160)
  return (
    <button type="button" className="review-related" onClick={() => open(entry.id)}>
      <span className="review-date">
        {t('review.related')}<span aria-hidden>·</span><NoteDate iso={entry.createdAt} />
      </span>
      {title && <span className="font-print review-related-title" dir="auto">{title}</span>}
      {(text || !title) && <span className="review-related-text" dir="auto">{text || modalityLabel(entry.parts)}</span>}
      <ChevronRight size={17} aria-hidden />
    </button>
  )
}

export function Reading({ pick, read, open }: {
  pick: ReviewPick
  read: boolean
  open: (id: string) => void
}) {
  const t = useT()
  const { entry, related, reason, topic, days } = pick
  const text = excerpt(entry, 520)
  const title = entry.title?.trim() || (!text && modalityLabel(entry.parts))
  const sameProject = topic && [entry, related].every(e => e?.projects?.some(name => projectKey(name) === projectKey(topic)))
  const why = reason === 'thread'
    ? topic ? t(sameProject ? 'review.sameProject' : 'review.thread', { topic }) : t('review.threadNoTopic')
    : t(`review.${reason}`, { days })

  return (
    <article className="review-reading">
      <div className="review-source">
        <button type="button" className="review-original" onClick={() => open(entry.id)}>
          <span className="review-date">
            <NoteDate iso={entry.createdAt} />
            {read && <span className="review-read"><Check size={14} aria-hidden />{t('review.read')}</span>}
          </span>
          {title && <span className="font-print review-title" dir="auto">{title}</span>}
          {text && <span className={title ? 'review-excerpt' : 'font-print review-excerpt review-lead'} dir="auto">{text}</span>}
          <span className="review-link">{t('review.original')}<ArrowUpRight size={15} aria-hidden /></span>
        </button>
        <Favorite entry={entry} />
      </div>
      <section className="review-context">
        <div className="review-why">
          <div>
            <h2>{t('review.why')}</h2>
            <p>{why}</p>
          </div>
          <span aria-hidden className="review-print" />
        </div>
        {related && <RelatedNote entry={related} open={open} />}
      </section>
    </article>
  )
}
