import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, FileText, Pencil, Play, RotateCw, Search } from 'lucide-react'
import { useT } from '@/app/i18n/useT'
import type { EntryStatus, MeetingInfo, MeetingTurn } from '@/domain/types'
import { MeetingTurnEditor, type TurnEdit } from './MeetingTurnEditor'
import { formatDuration } from './helpers'
import type { useCitationHighlight } from './useCitationHighlight'

export interface MeetingActions {
  status: EntryStatus
  privateRecording?: boolean
  online?: boolean
  onRetry?: () => void
  onRename?: (ref: string, speaker: number, name: string) => Promise<void>
  onCorrect?: (ref: string, index: number, expected: MeetingTurn, speaker: number, text: string) => Promise<void>
  onMinutes?: () => void
}

export function MeetingStatus({ status = 'processing', onRetry, privateRecording, online = true }: Partial<MeetingActions>) {
  const t = useT()
  if (privateRecording) return <p className="text-sm text-t2">{t('detail.meeting.private')}</p>
  if (status === 'processing') return <p role="status" className="text-sm text-t2">{t('detail.meeting.processing')}</p>
  const failed = status === 'failed' || status === 'ready'
  return (
    <div className="text-sm leading-6 text-t2">
      <p role="status">{t(!online ? 'detail.meeting.offline' : failed ? 'detail.meeting.failed' : 'detail.meeting.idle')}</p>
      <p className="text-[13px]">{t('detail.meeting.charge')}</p>
      {onRetry && (
        <button type="button" disabled={!online} onClick={onRetry} className="detail-read">
          {failed && <RotateCw size={14} aria-hidden />}{t(failed ? 'detail.meeting.retry' : 'detail.meeting.submit')}
        </button>
      )}
    </div>
  )
}

export interface Dialogue {
  meeting: MeetingInfo
  highlight?: ReturnType<NonNullable<ReturnType<typeof useCitationHighlight>>['meeting']>
  mediaRef: string
  actions?: MeetingActions
}

const PAGE_SIZE = 6
const emptyFilter = { query: '', speaker: '', page: 0 }

function markMatches(text: string, pattern: RegExp) {
  return text.split(pattern).map((part, i) => i % 2 ? <mark key={i} className="detail-match">{part}</mark> : part)
}

export function MeetingTranscript({ meeting, highlight, mediaRef, actions, duration, playingMs, disabled, onPlay }: Dialogue & {
  duration: number
  playingMs?: number
  disabled: boolean
  onPlay: (seconds: number) => void
}) {
  const t = useT()
  const turns = meeting.turns!
  const speakers = useMemo(() => [...new Set(turns.map(turn => turn.speaker))].sort((a, b) => a - b), [turns])
  const nameOf = (id: number) => meeting.names?.[id] || t('detail.meeting.speaker', { n: id })
  const searchable = turns.length > PAGE_SIZE
  const [filter, setFilter] = useState<typeof emptyFilter>()
  const query = filter?.query.trim() ?? ''
  const selected = Number(filter?.speaker) || 0
  const { onRename, onCorrect } = actions ?? {}
  const pattern = useMemo(() => query ? new RegExp('(' + query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'iu') : null, [query])
  // Index only when the filter changes. A playback tick only renders the
  // visible rows, still keyed to the original turn for citations and jumps.
  const matches = useMemo(() => {
    if (!pattern && !selected) return
    const indices: number[] = []
    turns.forEach((turn, i) => {
      if ((!selected || turn.speaker === selected) && (!pattern || pattern.test(turn.text))) indices.push(i)
    })
    return indices
  }, [turns, pattern, selected])
  const total = matches?.length ?? turns.length
  const pages = Math.ceil(total / PAGE_SIZE)
  const [edit, setEdit] = useState<TurnEdit>()
  const [expanded, setExpanded] = useState(true)
  const [page, setPage] = useState(0)
  const [located, setLocated] = useState<string>()
  const heading = useRef<HTMLButtonElement>(null)
  const pageChanged = useRef(false)
  const listId = useId()
  const filterId = useId()
  // Render the target page before the article's layout effect locates its mark.
  // Keep the reading position after clearing the highlight or changing a name.
  const target = highlight && JSON.stringify([highlight.key, highlight.first])
  if (target && located !== target) {
    setLocated(target)
    setPage(Math.floor(highlight.first / PAGE_SIZE))
    setExpanded(true)
    setFilter(undefined)
  }
  if (filter && !searchable) setFilter(undefined)
  else if (filter && selected && !speakers.includes(selected)) setFilter({ ...filter, speaker: '', page: 0 })
  const current = Math.max(0, Math.min(matches && filter ? filter.page : page, pages - 1))
  const start = current * PAGE_SIZE
  const visible = matches?.slice(start, start + PAGE_SIZE)
    ?? Array.from({ length: Math.min(PAGE_SIZE, total - start) }, (_, i) => start + i)
  const turnPage = (next: number, scroll = true) => {
    pageChanged.current = scroll
    if (matches && filter) setFilter({ ...filter, page: next })
    else setPage(next)
  }
  useLayoutEffect(() => {
    if (!pageChanged.current) return
    pageChanged.current = false
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView?.({ block: 'start' })
  }, [current])

  return (
    <section className="detail-meeting">
      <div className="flex flex-wrap items-center gap-x-1">
        <button type="button" ref={heading} className="detail-meeting__toggle" aria-expanded={expanded}
          aria-controls={listId} onClick={() => setExpanded(value => !value)}>
          {t('detail.meeting.title')}
          <span className="detail-meeting__count">{t('detail.meeting.count', { n: speakers.length })}</span>
          <ChevronDown size={15} className={expanded ? 'rotate-180' : ''} aria-hidden />
        </button>
        {searchable && (
          <button type="button" className="detail-read" aria-controls={filterId}
            aria-expanded={!!filter && expanded} onClick={() => {
              setFilter(filter && expanded ? undefined : emptyFilter)
              setExpanded(true)
            }}>
            <Search size={15} aria-hidden />{t('detail.meeting.find')}
          </button>
        )}
        {actions?.onMinutes && !actions.privateRecording && (
          <button type="button" className="detail-read shrink-0" onClick={actions.onMinutes}>
            <FileText size={15} aria-hidden />{t('detail.meeting.minutes')}
          </button>
        )}
      </div>
      <div id={listId} hidden={!expanded}>
        {onRename && onCorrect && meeting.speakerCount !== undefined && meeting.speakerCount > speakers.length && (
          <p className="mb-1 text-sm leading-6 text-t2">
            {t('detail.meeting.fewerSpeakers', { expected: meeting.speakerCount, actual: speakers.length })}
          </p>
        )}
        {searchable && <div id={filterId} hidden={!filter}>
          {filter && expanded && <>
            <div className="detail-meeting__filters">
              <input type="search" autoFocus value={filter.query} maxLength={120}
                placeholder={t('detail.meeting.keyword')} aria-label={t('detail.meeting.keyword')}
                onChange={event => setFilter({ ...filter, query: event.target.value, page: 0 })} />
              <select aria-label={t('detail.meeting.filter')} value={filter.speaker}
                onChange={event => setFilter({ ...filter, speaker: event.target.value, page: 0 })}>
                <option value="">{t('detail.meeting.all')}</option>
                {speakers.map(id => <option key={id} value={id}>{nameOf(id)}</option>)}
              </select>
            </div>
            <div className="flex items-center justify-between text-sm text-t2">
              <span role="status">{total ? t('detail.meeting.matches', { n: total }) : t('detail.meeting.noMatches')}</span>
              <button type="button" className="detail-read" disabled={!filter.query && !filter.speaker}
                onClick={() => setFilter(emptyFilter)}>{t('detail.meeting.clear')}</button>
            </div>
          </>}
        </div>}
        {expanded && <ol start={start + 1}>
          {visible.map(index => {
            const turn = turns[index]
            const name = nameOf(turn.speaker)
            const time = formatDuration(turn.startMs / 1000)
            const active = playingMs !== undefined && playingMs >= turn.startMs && playingMs < turn.endMs
            const canPlay = !disabled && turn.startMs < duration * 1000
            const listen = () => onPlay(turn.startMs / 1000)
            const label = highlight?.render(index, 'name', name) ?? name
            return (
              <li key={index} className="detail-turn" aria-current={active ? 'true' : undefined}>
                <div className="flex items-center justify-between gap-2">
                  {onRename ? (
                    <button type="button" className="detail-turn__name" onClick={() => setEdit({ index, expected: { ...turn } })}
                      aria-label={t('detail.meeting.rename') + ' · ' + name}>
                      <span className="truncate">{label}</span><Pencil size={12} aria-hidden />
                    </button>
                  ) : <span className="detail-turn__name truncate">{label}</span>}
                  <button type="button" className="detail-turn__time" onClick={listen} disabled={!canPlay}
                    aria-label={t('detail.meeting.play', { time })}>
                    <Play size={11} fill="currentColor" aria-hidden />
                    {highlight?.render(index, 'time', time) ?? time}
                  </button>
                </div>
                <button type="button" className="detail-turn__text" onClick={listen} disabled={!canPlay}>
                  {pattern ? markMatches(turn.text, pattern) : highlight?.render(index, 'text', turn.text) ?? turn.text}
                </button>
              </li>
            )
          })}
        </ol>}
        {pages > 1 && (
          <div className="detail-meeting__pages">
            <button type="button" className="detail-icon-button" aria-label={t('detail.meeting.previous')}
              disabled={current === 0} onClick={() => turnPage(current - 1)}><ChevronLeft size={18} /></button>
            <span aria-live="polite">{current + 1} / {pages}</span>
            {pages > 2 && <input type="range" min={1} max={pages} value={current + 1}
              className="h-11 w-1/3 min-w-0 accent-pri" aria-label={t('detail.meeting.page')}
              onChange={event => turnPage(Number(event.target.value) - 1, false)} />}
            <button type="button" className="detail-icon-button" aria-label={t('detail.meeting.next')}
              disabled={current === pages - 1} onClick={() => turnPage(current + 1)}><ChevronRight size={18} /></button>
          </div>
        )}
      </div>
      {edit && onRename && (
        <MeetingTurnEditor edit={edit} speakers={speakers} nameOf={nameOf}
          name={meeting.names?.[edit.expected.speaker] ?? ''}
          onRename={name => onRename(mediaRef, edit.expected.speaker, name)}
          onCorrect={onCorrect && ((speaker, text) => onCorrect(mediaRef, edit.index, edit.expected, speaker, text))}
          onClose={() => setEdit(undefined)} />
      )}
    </section>
  )
}
