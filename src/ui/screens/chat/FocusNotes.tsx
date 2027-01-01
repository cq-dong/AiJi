import { meetingHeading } from '@/domain/meeting'
import { useDeferredValue, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ArrowUpLeft, ArrowUpRight, BookOpen, CalendarCheck, MessagesSquare, Check, ChevronDown, Files, GitCompareArrows, ListChecks, NotebookPen, Search, TextQuote } from 'lucide-react'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import { FOCUS_LIMIT, focusAnalysis, focusedEntries, missingFocusText, visibleNote } from '@/app/focusChat'
import { detailPath, entryTexts } from '@/domain/mediaEvidence'
import type { Entry, EntryAi } from '@/domain/types'
import { Button, Sheet } from '@/ui/components'
import { dateKey } from '@/ui/screens/home/helpers'
import './focus.css'

function heading(entry: Entry, ai: Record<string, EntryAi>, fallback: string) {
  const analysis = focusAnalysis(entry, ai)
  const title = entry.title?.trim() || analysis?.titleSuggestion?.trim() || meetingHeading(entry.parts) ||
    entryTexts(entry, analysis).find(b => b.text.trim())?.text.trim() || analysis?.summary?.trim()
  if (!title || title === entry.id) return fallback
  return Array.from(title.slice(0, 160)).slice(0, 60).join('')
}

export function FocusPicker({ ids, close, onStart }: {
  ids?: string[]
  close: () => void
  onStart: (ids: string[]) => void
}) {
  const t = useT()
  const all = useUiStore(s => s.entries)
  const ai = useUiStore(s => s.aiByEntry)
  const entries = useMemo(() => all.filter(visibleNote), [all])
  const [picked, setPicked] = useState(() => ids?.filter(id => entries.some(e => e.id === id)) ?? [])
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(48)
  const query = useDeferredValue(filter.trim().toLowerCase())
  const matches = useMemo(() => {
    if (!query) return entries
    return entries.filter(e => {
      const analysis = focusAnalysis(e, ai)
      return [e.title, analysis?.titleSuggestion, ...entryTexts(e, analysis).map(b => b.text)]
        .some(value => value?.toLowerCase().includes(query))
    })
  }, [entries, ai, query])
  const valid = focusedEntries(picked, entries)
  function toggle(id: string) {
    setPicked(current => current.includes(id) ? current.filter(item => item !== id)
      : current.length < FOCUS_LIMIT ? [...current, id] : current)
  }
  return (
    <Sheet title={t('focus.pick')} onClose={close} footer={<>
      <button type="button" className="min-h-11 px-3 text-sm text-t2 disabled:opacity-40" disabled={!picked.length}
        onClick={() => setPicked([])}>{t('focus.clear')}</button>
      <Button size="lg" className="flex-1" disabled={!valid} onClick={() => onStart(picked)}>
        {t('focus.start')} {picked.length ? '· ' + picked.length : ''}
      </Button>
    </>}>
      <div className="sticky top-0 z-10 bg-card pb-1">
        <label className="flex h-11 items-center gap-2 rounded-btn bg-page px-3 text-t2">
          <Search size={17} aria-hidden />
          <input type="search" className="min-w-0 flex-1 bg-transparent text-base text-ink"
            value={filter} onChange={e => { setFilter(e.target.value); setLimit(48) }}
            placeholder={t('focus.search')} aria-label={t('focus.search')} />
        </label>
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-t2">
          <span>{t('focus.limit', { n: FOCUS_LIMIT })}</span>
          {picked.length > 0 && <span aria-live="polite">{t('focus.selected', { n: picked.length })}</span>}
        </div>
      </div>
      <div className="divide-y divide-brd">
        {matches.slice(0,limit).map(entry => {
          const selected = picked.includes(entry.id)
          return <button type="button" key={entry.id} aria-pressed={selected}
            className="focus-choice" onClick={() => toggle(entry.id)} disabled={!selected && picked.length >= FOCUS_LIMIT}>
            <span className="focus-check">{selected && <Check size={14} strokeWidth={2.5} aria-hidden />}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{heading(entry, ai, t('chat.entryFallback'))}</span>
              <time className="mt-1 block text-xs text-t2" dateTime={entry.createdAt}>{dateKey(entry.createdAt)}</time>
            </span>
          </button>
        })}
        {matches.length > limit && <Button variant="ghost" onClick={() => setLimit(n => n + 48)}>{t('home.loadMore')}</Button>}
        {!matches.length && <p className="py-10 text-center text-sm text-t2">{t(query ? 'focus.noResults' : 'focus.none')}</p>}
      </div>
    </Sheet>
  )
}

export function FocusBar({ ids, onPick }: { ids: string[]; onPick: () => void }) {
  const t = useT()
  const entries = useUiStore(s => s.entries)
  const ai = useUiStore(s => s.aiByEntry)
  const list = focusedEntries(ids, entries)
  const [open, setOpen] = useState(false)
  return (
    <div className="focus-bar">
      <button type="button" className="flex min-h-11 w-full items-center gap-2 px-4 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Files size={16} aria-hidden className="shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium">{t('focus.selected', { n: ids.length })}
          {list?.length === 1 && ' · ' + heading(list[0], ai, t('chat.entryFallback'))}</span>
        <ChevronDown size={16} aria-hidden className={open ? 'rotate-180' : ''} />
      </button>
      {open && list && <div className="max-h-[28dvh] overflow-y-auto px-4 pb-3">
        {list.map(e => <Link className="focus-source" key={e.id} to={detailPath(e.id)}>
          <span>{heading(e, ai, t('chat.entryFallback'))}</span><ArrowUpRight size={15} />
        </Link>)}
        <p className="mt-2 text-xs leading-relaxed text-t2">{t('focus.notice')}</p>
      </div>}
      {!list && <div className="px-4 pb-2 text-t2" role="status">
        {t('focus.unavailable')} <button type="button" className="min-h-10 text-pri" onClick={onPick}>{t('focus.change')}</button>
      </div>}
    </div>
  )
}

export function FocusIntro({ ids, onSuggest }: { ids: string[]; onSuggest: (text: string) => void }) {
  const t = useT()
  const entries = useUiStore(s => s.entries)
  const ai = useUiStore(s => s.aiByEntry)
  const notes = focusedEntries(ids, entries)
  const [more, setMore] = useState(false)
  const conversationId = useUiStore(s => s.conversation?.id)
  const { state } = useLocation()
  const review = conversationId && state?.reviewId === conversationId
  const project = conversationId && state?.projectChatId === conversationId
  if (!notes) return null
  const meeting = notes.length === 1 && notes[0].parts.some(p => p.type === 'audio' && p.meeting?.turns?.length)
  const prompts = review ? [
    notes.length > 1 ? ['thenNow', GitCompareArrows] as const : ['revisit', BookOpen] as const,
    ['openQuestions', MessagesSquare], ['nextStep', ListChecks], ['reflect', NotebookPen],
  ] as const : project ? [
    ['projectBrief', TextQuote], ['decisions', GitCompareArrows], ['tasks', ListChecks], ['openQuestions', MessagesSquare],
  ] as const : meeting ? [
    ['minutes', TextQuote], ['owners', ListChecks], ['views', MessagesSquare], ['review', CalendarCheck],
  ] as const : [
    notes.length === 1 ? ['outline', TextQuote] as const : ['compare', GitCompareArrows] as const,
    ['tasks', ListChecks], ['study', BookOpen], ['write', NotebookPen],
  ] as const
  return <section className="focus-intro">
    <div className="chat-print flex flex-col justify-center rounded-[18px]">
      <h2 className="max-w-[64%] font-print text-[23px] leading-tight">{t(review ? 'focus.rediscover' : project ? 'focus.project' : meeting ? 'focus.meeting' : notes.length === 1 ? 'focus.one' : 'focus.many')}</h2>
    </div>
    <div className="mt-3">
      {notes.slice(0, more ? notes.length : 3).map(e => (
        <Link key={e.id} to={detailPath(e.id)} className="focus-source">
          <time dateTime={e.createdAt}>{dateKey(e.createdAt).slice(5).replace('-', ' / ')}</time>
          <span>{heading(e, ai, t('chat.entryFallback'))}</span>
          <ArrowUpRight size={16} aria-hidden />
        </Link>
      ))}
      {notes.length > 3 && <button type="button" onClick={() => setMore(!more)} className="min-h-11 text-sm text-pri">
        {more ? t('focus.less') : t('focus.more', { n: notes.length - 3 })}
      </button>}
    </div>
    {!missingFocusText(notes, ai) && <><h3 className="mb-3 mt-6 text-[13px] text-t2">{t('focus.hint')}</h3>
    <div className="focus-prompts">
      {prompts.map(([name, Icon]) => (
        <button type="button" key={name} onClick={() => onSuggest(t(`focus.${name}Q`))}>
          <Icon size={18} strokeWidth={1.7} aria-hidden />{t(`focus.${name}`)}<ArrowUpLeft size={14} aria-hidden />
        </button>
      ))}
    </div></>}
    <p className="mt-5 text-xs leading-relaxed text-t2">{t(meeting ? 'focus.meetingNotice' : 'focus.notice')}</p>
  </section>
}
