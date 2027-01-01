import { memo, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowUpRight, BookText, Check, ChevronDown, ChevronRight, Copy, Images, PenLine, RotateCcw, StepForward,
} from 'lucide-react'
import { useUiStore } from '@/app/store'
import { getCurrentLang } from '@/app/currentLang'
import { chat as chatZh } from '@/app/i18n/zh/chat'
import { chat as chatEn } from '@/app/i18n/en/chat'
import { useT } from '@/app/i18n/useT'
import { mediaLabelKey } from '@/app/i18n/media'
import { detailPath } from '@/domain/mediaEvidence'
import { getCurrentOwner } from '@/app/currentOwner'
import type { ChatMessage } from '@/domain/types'
import { QuoteCard } from '@/ui/quoteCard'
import { dateKey, groupLabel, timeLabel } from '@/ui/screens/home/helpers'
import { BubbleMarkdown } from './BubbleMarkdown'
import { answerContent, answerText, cleanReplyText, noteDestination, noteSources, webLinks, type NoteSource } from './bubbleContent'
import './bubble.css'

interface AiBubbleProps {
  msg: ChatMessage
  fresh: boolean
  isLatest: boolean
  onSuggest: (text: string) => void
}

function NoteCard({ note }: { note: NoteSource }) {
  const t = useT()
  const navigate = useNavigate()
  const { title, date, excerpt, media } = note
  const { to, state } = noteDestination(note)
  const stamp = new Date(date)
  const [now] = useState(() => new Date())
  return (
    <button type="button" className="reply-note"
      onClick={() => navigate(to, { state })}>
      <span className="reply-spine">{media ? <Images size={19} aria-hidden /> : <BookText size={19} aria-hidden />}</span>
      <span className="min-w-0">
        <span className="reply-byline">
          <strong>{title || t(media ? mediaLabelKey(media) : 'chat.entryFallback')}</strong>
          {Number.isFinite(stamp.getTime()) && (
            <time dateTime={date}>
              {stamp.getFullYear() !== now.getFullYear() ? dateKey(date) : groupLabel(date, dateKey(now.toISOString()))}
              {' '}{timeLabel(date)}
            </time>
          )}
        </span>
        {media && title && <span className="text-[12px] font-medium text-pri">{t(mediaLabelKey(media))}</span>}
        {excerpt && <span className="reply-excerpt" data-ai={media?.kind === 'ai' || undefined}>{excerpt}</span>}
      </span>
      <ChevronRight size={16} aria-hidden />
    </button>
  )
}

function ReplyActions({ body, msg }: { body: RefObject<HTMLDivElement | null>; msg: ChatMessage }) {
  const { createdAt } = msg
  const t = useT()
  const navigate = useNavigate()
  const saveChatNote = useUiStore(s => s.saveChatNote)
  const [justSaved, setSaved] = useState('')
  const savedId = msg.savedEntryId || justSaved
  const saved = useUiStore(s => savedId && (!s.hydrated || s.entries.some(e =>
    e.id === savedId && !e.privateAt && !e.deletedAt && (!e.ownerId || e.ownerId === getCurrentOwner()))))
  const selected = useRef('')
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const [quote, setQuote] = useState('')
  const [failure, setFailure] = useState<'chat.bubble.copyFailed' | 'chat.bubble.saveFailed' | 'chat.bubble.noText'>()
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  function read() {
    const text = body.current ? answerText(body.current) : ''
    setFailure(text ? undefined : 'chat.bubble.noText')
    return text
  }

  async function copy() {
    const text = read()
    if (!text) return
    setCopied(false)
    try {
      await navigator.clipboard.writeText(text)
      if (!body.current) return
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setFailure('chat.bubble.copyFailed')
    }
  }

  async function save() {
    if (saved) {
      void navigate(detailPath(savedId))
      return
    }
    if (saving) return
    const text = read()
    if (!text) return
    setSaving(true)
    try {
      setSaved(await saveChatNote(text, msg))
    } catch {
      setFailure('chat.bubble.saveFailed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <button type="button" onClick={copy} aria-live="polite">
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}{t(copied ? 'chat.bubble.copied' : 'chat.bubble.copy')}
      </button>
      <button type="button" onClick={save} disabled={saving} aria-live="polite">
        {saved ? <Check aria-hidden /> : <PenLine aria-hidden />}
        {t(saved ? 'chat.bubble.saved' : saving ? 'chat.bubble.saving' : 'chat.bubble.save')}
      </button>
      <button type="button" onPointerDown={() => {
        // Touching a button can collapse the system text selection before click.
        const selection = window.getSelection()
        selected.current = selection?.rangeCount && !selection.isCollapsed &&
          body.current?.contains(selection.getRangeAt(0).commonAncestorContainer)
          ? selection.toString().trim() : ''
      }} onPointerCancel={() => { selected.current = '' }} onClick={event => {
        const picked = event.detail ? selected.current : ''
        selected.current = ''
        setQuote(picked || read())
      }}>
        <Images aria-hidden />{t('chat.bubble.card')}
      </button>
      {failure && <p className="reply-notice" role="status">{t(failure)}</p>}
      {quote && <QuoteCard fullText entry={{ createdAt, parts: [{ type: 'text', content: quote }] }} onClose={() => setQuote('')} />}
    </>
  )
}

// Persisted legacy failures can contain a raw provider response. Only show
// known user-facing messages, translated back into the current language.
const ERROR_KEYS = ['chat.flow.config', 'chat.flow.quota', 'chat.flow.network', 'chat.flow.retry'] as const

function InterruptedReply({ msg, isLatest, partial }: Pick<AiBubbleProps, 'msg' | 'isLatest'> & { partial: boolean }) {
  const t = useT()
  const retryChat = useUiStore(s => s.retryChat)
  const online = useUiStore(s => s.online)
  const loading = useUiStore(s => s.chatLoading !== 'idle')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const stopped = msg.interrupted === 'stopped'
  const canResume = !!msg.interrupted && partial
  const disabled = !online || loading || busy
  const errorKey = ERROR_KEYS.find(key => msg.content === chatZh[key] || msg.content === chatEn[key])
  const hint = msg.interrupted ? t(`chat.bubble.${msg.interrupted}`)
    : t(online ? errorKey ?? 'chat.bubble.failed' : 'chat.errOffline')

  async function retry(mode: 'retry' | 'continue') {
    if (disabled) return
    setBusy(true)
    setFailed(false)
    try {
      await retryChat(msg.id, mode)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="reply-interruption">
      <p role="status">{hint}</p>
      {isLatest && msg.retryable !== false && (
        <div className="reply-tools">
          {canResume && (
            <button type="button" disabled={disabled} onClick={() => retry('continue')}>
              <StepForward aria-hidden />{t('chat.bubble.continue')}
            </button>
          )}
          <button type="button" disabled={disabled} onClick={() => retry('retry')}>
            <RotateCcw aria-hidden />{t(stopped ? 'chat.bubble.regenerate' : 'chat.bubble.retry')}
          </button>
          {failed && <p className="reply-notice" role="status">{t('chat.bubble.retryFailed')}</p>}
        </div>
      )}
    </div>
  )
}

const VISIBLE_NOTES = 2

export const AiBubble = memo(function AiBubble({ msg, fresh, isLatest, onSuggest }: AiBubbleProps) {
  const t = useT()
  const entries = useUiStore(s => s.entries)
  const ai = useUiStore(s => s.aiByEntry)
  const body = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const panel = useId()
  const { markdown, ids, citations, matched } = useMemo(() => answerContent(msg, entries), [msg, entries])
  const links = useMemo(() => webLinks(msg.error ? undefined : msg.webSources), [msg.error, msg.webSources])
  const interrupted = !!msg.interrupted || !!msg.error
  const streaming = msg.streaming && !interrupted
  const completed = !streaming && !interrupted && !!markdown
  const actions = completed && msg.retryable !== false
  const retry = useUiStore(s => s.retryChat)
  const available = useUiStore(s => s.online && s.chatLoading === 'idle')
  const keywords = msg.trace?.intent?.keywords
  const notes = useMemo(() => msg.error ? [] : noteSources(ids, msg.sources, entries, ai, keywords),
    [msg.error, ids, msg.sources, entries, ai, keywords])
  const extra = notes.length - VISIBLE_NOTES
  const kind = msg.trace?.intent?.kind
  const evidence = streaming || (actions && (!!msg.trace || notes.length > 0 || links.size > 0))
  const suggestions = completed && isLatest
    ? [...new Set(msg.followUps?.map(question => cleanReplyText(question, ids).trim()).filter(Boolean))]
    : []

  return (
    <article className={'chat-reply' + (fresh && !streaming ? ' chat-reply-fresh' : '')}>
      {markdown && <BubbleMarkdown message={msg} bodyRef={body} markdown={markdown} links={links} citations={citations} notes={notes} />}
      {!streaming && notes.slice(0, interrupted ? notes.length : VISIBLE_NOTES).map(note => <NoteCard key={note.id} note={note} />)}
      {interrupted && <InterruptedReply msg={msg} isLatest={isLatest} partial={!!markdown} />}
      {(actions || streaming) && (
        <div className="reply-tools" lang={getCurrentLang()}>
          {actions && <ReplyActions key={msg.createdAt} body={body} msg={msg} />}
          {actions && isLatest && msg.replyToMessageId && (
            <button type="button" disabled={!available} className="reply-regenerate"
              onClick={() => void retry(msg.id, 'retry')} aria-label={t('chat.bubble.regenerate')} title={t('chat.bubble.regenerate')}>
              <RotateCcw aria-hidden />
            </button>
          )}
          {evidence && (
            <button type="button" className="reply-toggle" aria-expanded={expanded} aria-controls={panel}
              onClick={() => setExpanded(open => !open)}>
              {streaming && <span className="reply-pulse" aria-hidden />}
              {streaming ? t('chat.bubble.writing')
                : extra > 0 ? t('chat.bubble.more', { n: extra }) : t('chat.bubble.evidence')}
              <ChevronDown aria-hidden />
            </button>
          )}
        </div>
      )}
      {evidence && expanded && (
        <div className="reply-evidence" id={panel}>
          {(kind === 'weather' || kind === 'search') && <p>{t(`chat.trace.kind.${kind}`)}</p>}
          {matched > 0 && <p>{t('chat.bubble.matched', { n: matched })}</p>}
          {completed && notes.length > 0 && <p>{t('chat.bubble.cited', { n: notes.length })}</p>}
          {links.size > 0 && <p>{t('chat.bubble.web', { n: links.size })}</p>}
          {!matched && !links.size && !notes.length && kind !== 'weather' && kind !== 'search' &&
            <p>{t('chat.bubble.context')}</p>}
          {completed && notes.slice(VISIBLE_NOTES).map(note => <NoteCard key={note.id} note={note} />)}
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="reply-followups" role="group" aria-label={t('chat.bubble.suggest')}>
          {suggestions.map(question => (
            <button type="button" key={question} onClick={() => onSuggest(question)}>
              {question}<ArrowUpRight size={16} aria-hidden />
            </button>
          ))}
        </div>
      )}
    </article>
  )
})
