import { useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ArrowRight, Check, ChevronLeft, ChevronRight, Info, PenLine, RotateCcw, Sparkles, Undo2 } from 'lucide-react'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { focusedEntries, visibleNote } from '@/app/focusChat'
import { useT } from '@/app/i18n/useT'
import { useDailyReview } from '@/app/useDailyReview'
import { useUiStore } from '@/app/store'
import { detailPath } from '@/domain/mediaEvidence'
import type { ReviewPick } from '@/domain/rediscovery'
import { ReviewInfo } from './ReviewInfo'
import { Reading } from './Reading'
import './review.css'

type Daily = ReturnType<typeof useDailyReview>
type Visit = { scope: string; id: string; scrollTop: number }

export default function Review() {
  const daily = useDailyReview()
  const hydrated = useUiStore(s => s.hydrated)
  const t = useT()
  if (!hydrated) return <p className="review-loading" role="status">{t('common.loading')}</p>
  const scope = JSON.stringify([getCurrentOwner(), getOwnerRevision(), daily.day])
  return <ReviewDay key={scope} scope={scope} daily={daily} />
}

function ReviewDay({ scope, daily }: { scope: string; daily: Daily }) {
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  const revision = getOwnerRevision()
  const { readIds, canUndo, markRead, snooze, undoSnooze } = daily
  const picks = daily.picks.filter(p => visibleNote(p.entry))
  const unread = (p: ReviewPick) => !readIds.has(p.entry.id)
  const count = picks.length
  const readCount = count - picks.filter(unread).length
  const firstUnread = picks.find(unread)
  const [visit] = useState(() => {
    const saved = location.state?.reviewVisit as Visit | undefined
    return saved?.scope === scope && picks.some(p => p.entry.id === saved.id) ? saved : undefined
  })
  const [selected, setSelected] = useState(visit?.id ?? firstUnread?.entry.id)
  const [info, setInfo] = useState(false)
  const [writing, setWriting] = useState(false)
  const [blockedId, setBlockedId] = useState<string>()
  const [failedId, setFailedId] = useState<string>()
  const lastSnoozed = useRef<string | undefined>(undefined)
  const scroll = useRef<HTMLDivElement>(null)
  const current = picks.find(p => p.entry.id === selected) ?? firstUnread
  const id = current?.entry.id
  const response = useUiStore(s => id && s.entries.find(e => e.reflectionOf === id && visibleNote(e)))
  const index = current ? picks.indexOf(current) : -1
  const read = id !== undefined && readIds.has(id)
  const nextUnread = [...picks.slice(index + 1), ...picks.slice(0, index)].find(unread)
  // If a note leaves the visible set, don't jump back to it on a later sync.
  if (id !== selected) setSelected(id)

  useLayoutEffect(() => {
    // BareLayout reuses its outer scroll container across detail and chat.
    const main = scroll.current?.closest('main')
    if (main) main.scrollTop = 0
    if (visit && scroll.current) scroll.current.scrollTop = visit.scrollTop
  }, [visit])

  useLayoutEffect(() => {
    const pane = scroll.current
    if (!pane) return
    const update = () => pane.toggleAttribute('data-more', pane.scrollHeight - pane.clientHeight - pane.scrollTop > 1)
    update()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update)
    observer?.observe(pane)
    if (pane.firstElementChild) observer?.observe(pane.firstElementChild)
    pane.addEventListener('scroll', update, { passive: true })
    return () => {
      pane.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [id])

  function select(next?: string) {
    setFailedId(undefined)
    setSelected(next)
  }

  function remember() {
    if (id === undefined) return
    const reviewVisit: Visit = { scope, id, scrollTop: scroll.current?.scrollTop ?? 0 }
    navigate(location.pathname + location.search + location.hash, {
      replace: true, state: { ...location.state, reviewVisit },
    })
  }

  function open(noteId: string) {
    if (revision !== getOwnerRevision() || !focusedEntries([noteId], useUiStore.getState().entries)) return
    remember()
    navigate(detailPath(noteId), { state: { fromLibrary: true } })
  }

  async function write(noteId: string) {
    if (writing || revision !== getOwnerRevision()) return
    setWriting(true)
    const ok = await useUiStore.getState().beginReflection(noteId).catch(() => false)
    if (revision !== getOwnerRevision() || !scroll.current) return
    setWriting(false)
    if (!ok) { setBlockedId(noteId); return }
    remember()
    navigate('/capture?mode=text', { state: { fromReview: true } })
  }

  function ask(pick: ReviewPick) {
    if (revision !== getOwnerRevision()) return
    const ids = [pick.entry.id]
    if (pick.related) ids.push(pick.related.id)
    if (useUiStore.getState().startFocusChat(ids) !== true) {
      setFailedId(pick.entry.id)
      return
    }
    remember()
    navigate('/chat', { state: { reviewId: useUiStore.getState().conversation?.id } })
  }

  function advance(action: 'read' | 'later') {
    if (id === undefined) return
    if (action === 'later') {
      lastSnoozed.current = id
      snooze(id)
    } else if (!read) {
      markRead(id)
    }
    select(nextUnread?.entry.id)
  }

  function undo() {
    undoSnooze()
    select(lastSnoozed.current)
  }

  const back = () => window.history.state?.idx > 0 ? navigate(-1) : navigate('/', { replace: true })
  const pick = current && readingPair(current)
  return (
    <div className="folio-page review-page">
      <header className="review-head">
        <button type="button" aria-label={t('common.back')} onClick={back}><ChevronLeft size={23} aria-hidden /></button>
        <h1 className="font-print">{t('review.title')}</h1>
        {count > 0 && <span className="review-progress" role="status">
          {t('review.progress', { read: readCount, total: count })}
        </span>}
        <button type="button" className="review-info" aria-label={t('review.how')} aria-haspopup="dialog"
          onClick={() => setInfo(true)}><Info size={17} strokeWidth={1.7} aria-hidden /></button>
      </header>
      {info && <ReviewInfo daily={daily} close={() => setInfo(false)} />}
      <div className="review-rule" aria-hidden>
        {picks.map(p => <span key={p.entry.id} data-read={readIds.has(p.entry.id)} />)}
      </div>

      <div className="review-scroll" key={id} ref={scroll}>
        {pick ? (
          <Reading pick={pick} read={read} open={open} />
        ) : (
          <div className="review-end">
            <span className="review-print" aria-hidden />
            <h2 className="font-print" aria-live="polite">{t(count ? 'review.complete' : 'review.empty')}</h2>
            {count ? (
              <button type="button" className="review-link" onClick={() => select(picks[0].entry.id)}>
                <RotateCcw size={16} aria-hidden />{t('review.reread')}
              </button>
            ) : <>
              {!canUndo && <p>{t('review.emptyHint')}</p>}
              <button type="button" className="review-link" onClick={() => navigate('/', { replace: true })}>
                {t('review.home')}<ArrowRight size={16} aria-hidden />
              </button>
            </>}
          </div>
        )}
      </div>

      <footer className="review-footer">
        {canUndo && <div className="review-undo">
          <span role="status">{t('review.snoozed')}</span>
          <button type="button" className="review-link" onClick={undo}><Undo2 size={16} aria-hidden />{t('review.undo')}</button>
        </div>}
        {pick && <>
          {failedId === id && <p className="review-error" role="alert">{t('review.askError')}</p>}
          {blockedId === id && <div role="alert" className="review-undo">
            <span>{t('review.busy')}</span>
            <button type="button" className="review-link" onClick={() => navigate('/capture')}>{t('review.resume')}</button>
          </div>}
          <div className="review-tools" inert={writing}>
            <button type="button" className="review-link" onClick={() => ask(pick)}
              aria-label={t(pick.related ? 'review.askBoth' : 'review.ask')}>
              <Sparkles size={17} aria-hidden />{t(pick.related ? 'review.askBothShort' : 'review.ask')}
            </button>
            <button type="button" className="review-link" onClick={() => response ? open(response.id) : void write(pick.entry.id)}>
              <PenLine size={16} aria-hidden />{t(response ? 'review.saved' : 'review.write')}
            </button>
            <button type="button" onClick={() => advance('later')}>{t('review.snooze')}</button>
          </div>
          <div className="review-controls" inert={writing}>
            {count > 1 && <nav className="review-pages" aria-label={t('review.title')}>
              <button type="button" disabled={index === 0} aria-label={t('review.previous')}
                onClick={() => select(picks[index - 1].entry.id)}><ChevronLeft size={19} aria-hidden /></button>
              <span aria-live="polite" aria-atomic="true">
                <span className="sr-only">{t('review.position', { page: index + 1, total: count })}</span>
                <span className="font-print review-counter" aria-hidden>
                  {String(index + 1).padStart(2, '0')}<i />{String(count).padStart(2, '0')}
                </span>
              </span>
              <button type="button" disabled={index === count - 1} aria-label={t('review.next')}
                onClick={() => select(picks[index + 1].entry.id)}><ChevronRight size={19} aria-hidden /></button>
            </nav>}
            <button type="button" className="review-advance" onClick={() => advance('read')}>
              {read && nextUnread ? <ArrowRight size={17} aria-hidden /> : <Check size={17} aria-hidden />}
              {t(!read ? 'review.mark' : nextUnread ? 'review.nextUnread' : 'review.finish')}
            </button>
          </div>
        </>}
      </footer>
    </div>
  )
}

// The note shown for comparison and the one passed to AI must be identical.
function readingPair(pick: ReviewPick): ReviewPick {
  const related = pick.related
  if (pick.reason === 'thread' && related && related.id !== pick.entry.id && visibleNote(related)) return pick
  return { ...pick, related: undefined, reason: pick.reason === 'thread' ? 'resurface' : pick.reason }
}
