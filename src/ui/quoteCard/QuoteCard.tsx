import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, Download, PenLine, Share2, X } from 'lucide-react'
import type { Entry } from '@/domain/types'
import type { I18nKey } from '@/app/i18n'
import { useT } from '@/app/i18n/useT'
import { canShareQuote, saveQuote, shareQuote } from '@/adapters/quoteImage'
import { Button, Spinner, useBackDismiss } from '@/ui/components'
import { useDialogFocus } from '@/ui/components/useDialogFocus'
import { dateLine, excerpts, MAX_LENGTH } from './content'
import { unitsOf } from './quoteLayout'
import { renderQuote, themes, type CardArt, type Theme } from './render'
import './quote.css'

interface Preview {
  art: CardArt
  file: File
  url: string
}

function usePreview(art: CardArt) {
  const [preview, setPreview] = useState<Preview>()
  const [failure, setFailure] = useState<{ art: CardArt; key: I18nKey }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!art.text) return
    let cancelled = false
    let url: string | undefined
    void renderQuote(art).then(file => {
      if (cancelled) return
      url = URL.createObjectURL(file)
      setPreview({ file, url, art })
    }).catch(err => {
      if (!cancelled) setFailure({ art, key: err instanceof RangeError ? 'quote.tooTall' : 'quote.failedRender' })
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [art, attempt])
  // Disable stale exports immediately, before any effect or PNG encoding completes.
  return {
    preview: preview?.art === art ? preview : undefined,
    error: failure?.art === art ? failure.key : undefined,
    retry: () => { setFailure(undefined); retry(n => n + 1) },
  }
}

function Editor({ value, choices, onDone, onCancel }: {
  value: string
  choices: string[]
  onDone: (text: string) => void
  onCancel: () => void
}) {
  const t = useT()
  const [draft, setDraft] = useState(value)
  const [limit, setLimit] = useState(50)
  const editor = useRef<HTMLDivElement>(null)
  const length = unitsOf(draft).length
  const valid = Boolean(draft.trim()) && length <= MAX_LENGTH
  return (
    <>
      <div className="quote-top">
        <button type="button" onClick={onCancel} className="h-11 px-2 text-t2">{t('common.cancel')}</button>
        <h2 id="quote-title">{t('quote.edit')}</h2>
        <button type="button" onClick={() => onDone(draft.trim())} disabled={!valid} className="h-11 px-2 font-semibold text-pri disabled:opacity-40">
          {t('common.done')}
        </button>
      </div>
      <div ref={editor} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-6">
        <textarea
          maxLength={4096}
          aria-label={t('quote.edit')}
          placeholder={t('quote.placeholder')}
          value={draft}
          onChange={event => setDraft(event.target.value)}
          rows={4}
          className="mt-3 w-full resize-none rounded-card border border-brd bg-card p-4 text-base leading-relaxed text-ink outline-pri"
        />
        <div className="mt-1 flex items-center justify-between gap-2 px-1 text-[12px] text-t2">
          <p>{t('quote.hint')}</p>
          <span className={length > MAX_LENGTH ? 'text-catFail' : ''}>{length}/{MAX_LENGTH}</span>
        </div>
        {choices.length > 0 && <>
          <h3 className="mb-2 mt-7 font-semibold">{t('quote.choose')}</h3>
          {choices.slice(0, limit).map((sentence, i) => (
            <button key={i} type="button" aria-pressed={draft === sentence} onClick={() => {
              setDraft(sentence)
              if (editor.current) editor.current.scrollTop = 0
            }}
              className="flex w-full items-center justify-between gap-3 border-b border-brd py-4 text-left text-[15px] leading-relaxed text-t2 aria-pressed:text-pri">
              <span className="break-words [overflow-wrap:anywhere]">{sentence}</span>
              {draft === sentence && <Check className="shrink-0" size={18} />}
            </button>
          ))}
          {choices.length > limit && <Button variant="ghost" onClick={() => setLimit(limit + 50)}>{t('home.loadMore')}</Button>}
        </>}
      </div>
    </>
  )
}

export default function QuoteCard({ entry, onClose }: { entry: Pick<Entry, 'createdAt' | 'parts' | 'title'>; onClose: () => void }) {
  const t = useT()
  // Freeze the candidates for this edit, even if a transcription arrives in the background.
  const [choices] = useState(() => excerpts(entry))
  const [text, setText] = useState(choices[0] ?? '')
  const [editing, setEditing] = useState(!text)
  const [theme, setTheme] = useState<Theme>('sail')
  const [showDate, setShowDate] = useState(true)
  const [signature, setSignature] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ key: I18nKey; file: File }>()
  const art = useMemo(() => ({ text, theme, date: showDate ? dateLine(entry.createdAt) : '', signature }),
    [text, theme, showDate, entry.createdAt, signature])
  const { preview, error, retry } = usePreview(art)
  const close = () => {
    if (editing && text) {
      setEditing(false)
      return false // Android should keep the back handler for the preview.
    }
    onClose()
  }
  useBackDismiss(close)
  const dialog = useDialogFocus(close)
  const edit = useRef<HTMLButtonElement>(null)
  const previousMode = useRef(editing)
  useEffect(() => {
    if (previousMode.current === editing) return
    previousMode.current = editing
    const target = editing ? dialog.current?.querySelector('textarea') : edit.current
    target?.focus({ preventScroll: true })
  }, [editing, dialog])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), 2600)
    return () => clearTimeout(timer)
  }, [notice])
  const [shareable] = useState(() => canShareQuote(new File([], 'AiJi.png', { type: 'image/png' })))
  const copyable = typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function'

  async function deliver(action: 'share' | 'save' | 'copy') {
    if (!preview || busy) return
    const { file } = preview
    setBusy(true)
    setNotice(undefined)
    try {
      if (action === 'share') {
        if (!canShareQuote(file)) throw new Error('UNSUPPORTED_FILE')
        await shareQuote(file)
      }
      if (action === 'save') {
        const result = await saveQuote(file)
        if (result !== 'cancelled') setNotice({ key: result === 'saved' ? 'quote.saved' : 'quote.download', file })
      }
      if (action === 'copy') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })])
        setNotice({ key: 'quote.copied', file })
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) setNotice({ key: 'quote.failed', file })
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="quote-title" tabIndex={-1}
      className="quote-dialog fixed inset-0 z-50 flex justify-center bg-ink/25 text-ink backdrop-blur-sm">
      <div className="quote-panel flex min-h-0 w-full max-w-[480px] flex-col bg-page">
        {editing ? (
          <Editor choices={choices} value={text} onCancel={close} onDone={value => { setText(value); setEditing(false) }} />
        ) : <>
          <div className="quote-top">
            <button type="button" className="grid size-11 place-items-center rounded-full hover:bg-brd" aria-label={t('common.close')} onClick={close}>
              <X size={21} />
            </button>
            <h2 id="quote-title">{t('quote.open')}</h2>
            <button type="button" ref={edit} className="flex min-h-11 items-center gap-1 whitespace-nowrap px-2 text-[14px] font-medium text-pri" onClick={() => setEditing(true)}>
              <PenLine size={16} />{t('quote.edit')}
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
            <div className="quote-stage">
              {preview ? (
                <button type="button" className="quote-sheet" aria-label={t('quote.preview')} onClick={() => setEditing(true)}>
                  <img key={preview.url} src={preview.url} alt={text} draggable={false} />
                </button>
              ) : error ? (
                <div role="alert" className="max-w-[280px] text-center text-sm text-t2">
                  <p>{t(error)}</p>
                  <Button className="mt-4" variant="secondary" onClick={error === 'quote.tooTall' ? () => setEditing(true) : retry}>
                    {t(error === 'quote.tooTall' ? 'quote.edit' : 'quote.retry')}
                  </Button>
                </div>
              ) : <Spinner size={26} />}
              {notice && notice.file === preview?.file && <p role="status" className="absolute bottom-5 rounded-full bg-ink px-4 py-2 text-sm text-card shadow-pop">{t(notice.key)}</p>}
            </div>
            <fieldset disabled={busy} className="rounded-t-[26px] border-t border-brd bg-card px-5 pt-5">
              <div role="group" aria-label={t('quote.themes')} className="grid grid-cols-4 gap-3">
                {themes.map(item => (
                  <button key={item} type="button" aria-pressed={theme === item} className="quote-swatch" onClick={() => setTheme(item)}>
                    <span aria-hidden data-theme={item} />
                    {t(`quote.${item}`)}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex justify-center gap-6 text-[13px] text-t2">
                <label className="flex min-h-11 items-center gap-2">
                  <input type="checkbox" checked={showDate} onChange={e => setShowDate(e.target.checked)} />{t('quote.date')}
                </label>
                <label className="flex min-h-11 items-center gap-2">
                  <input type="checkbox" checked={signature} onChange={e => setSignature(e.target.checked)} />{t('quote.brand')}
                </label>
              </div>
            </fieldset>
          </div>
          <div className="flex gap-3 bg-card px-5 pb-4 pt-2">
            {(shareable || copyable) && <Button size="lg" variant="secondary" className="flex-1 px-1" disabled={!preview || busy}
              onClick={() => void deliver(shareable ? 'save' : 'copy')}>
              {shareable ? <Download size={18} /> : <Copy size={18} />}
              {t(shareable ? 'quote.save' : 'quote.copy')}
            </Button>}
            <Button size="lg" className="flex-1 px-1" disabled={!preview || busy} onClick={() => void deliver(shareable ? 'share' : 'save')}>
              {shareable ? <Share2 size={18} /> : <Download size={18} />}
              {t(shareable ? 'quote.share' : 'quote.save')}
            </Button>
          </div>
        </>}
      </div>
    </div>,
    document.body,
  )
}
