import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Copy, Download, PenLine, Share2, X } from 'lucide-react'
import type { Entry } from '@/domain/types'
import type { I18nKey } from '@/app/i18n'
import { useT } from '@/app/i18n/useT'
import { canShareQuote, saveQuote, shareQuote } from '@/adapters/quoteImage'
import { Button, Spinner, useBackDismiss } from '@/ui/components'
import { useDialogFocus } from '@/ui/components/useDialogFocus'
import { dateLine, fragments, joinSelected } from './content'
import { QuoteEditor, type Draft, type EditMode } from './QuoteEditor'
import { prepareQuote, themes, type CardArt, type Theme } from './render'
import './quote.css'

interface Preview {
  art: CardArt
  file: File
  url: string
  page: number
  count: number
  long: boolean
  label: string
}

function usePreview(art: CardArt, page: number) {
  const [preview, setPreview] = useState<Preview>()
  const [failure, setFailure] = useState<{ art: CardArt; key: I18nKey }>()
  const [attempt, retry] = useState(0)
  const job = useRef<{ art: CardArt; request: ReturnType<typeof prepareQuote> } | undefined>(undefined)
  useEffect(() => {
    if (!art.text) return
    let cancelled = false
    let url: string | undefined
    if (job.current?.art !== art) job.current = { art, request: prepareQuote(art) }
    void job.current.request.then(async layout => {
      if (cancelled) return
      const rendered = await layout.render(page)
      if (cancelled) return
      url = URL.createObjectURL(rendered.file)
      setPreview({ ...rendered, url, art, page, count: layout.count })
    }).catch(err => {
      if (!cancelled) setFailure({ art, key: err instanceof RangeError ? 'quote.tooTall' : 'quote.failedRender' })
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [art, attempt, page])
  // Disable stale exports immediately, before any effect or PNG encoding completes.
  return {
    preview: preview?.art === art && preview.page === page ? preview : undefined,
    error: failure?.art === art ? failure.key : undefined,
    retry: () => { job.current = undefined; setFailure(undefined); retry(n => n + 1) },
  }
}

export default function QuoteCard({ entry, fullText, onClose }: { entry: Pick<Entry, 'createdAt' | 'parts' | 'title'>; fullText?: boolean; onClose: () => void }) {
  const t = useT()
  // Freeze the candidates for this edit, even if a transcription arrives in the background.
  const [pieces] = useState(() => fragments(entry))
  const [draft, setDraft] = useState<Draft>(() => {
    const selection = fullText ? new Set(pieces.keys()) : new Set(pieces.length ? [0] : [])
    return { selection, text: joinSelected(pieces, selection) }
  })
  const { text } = draft
  const [editing, setEditing] = useState<EditMode | null>(text ? null : 'edit')
  const [page, setPage] = useState(0)
  const [theme, setTheme] = useState<Theme>('sail')
  const [showDate, setShowDate] = useState(true)
  const [signature, setSignature] = useState(true)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ key: I18nKey; file: File }>()
  const art = useMemo(() => ({ text, theme, date: showDate ? dateLine(entry.createdAt) : '', signature }),
    [text, theme, showDate, entry.createdAt, signature])
  const { preview, error, retry } = usePreview(art, page)
  const close = () => {
    if (editing && text) {
      setEditing(null)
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
    const target = editing === 'edit' ? dialog.current?.querySelector('textarea') : editing ? dialog.current : edit.current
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
          <QuoteEditor pieces={pieces} initial={draft} mode={editing} onCancel={close}
            onDone={value => { setDraft(value); setPage(0); setEditing(null) }} />
        ) : <>
          <div className="quote-top">
            <button type="button" className="grid size-11 place-items-center rounded-full hover:bg-brd" aria-label={t('common.close')} onClick={close}>
              <X size={21} />
            </button>
            <h2 id="quote-title">{t('quote.open')}</h2>
            <button type="button" ref={edit} disabled={busy} className="flex min-h-11 items-center gap-1 whitespace-nowrap px-2 text-[14px] font-medium text-pri" onClick={() => setEditing('edit')}>
              <PenLine size={16} />{t('quote.edit')}
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
            <div className="quote-stage" key={page} data-long={preview?.long || undefined}>
              {preview ? (
                <button type="button" className="quote-sheet" disabled={busy} aria-label={t('quote.preview')} onClick={() => setEditing('edit')}>
                  <img key={preview.url} src={preview.url} alt={preview.label} draggable={false} />
                </button>
              ) : error ? (
                <div role="alert" className="max-w-[280px] text-center text-sm text-t2">
                  <p>{t(error)}</p>
                  <Button className="mt-4" variant="secondary" onClick={error === 'quote.tooTall' ? () => setEditing('edit') : retry}>
                    {t(error === 'quote.tooTall' ? 'quote.edit' : 'quote.retry')}
                  </Button>
                </div>
              ) : <Spinner size={26} />}
              {notice && notice.file === preview?.file && <p role="status" className="absolute bottom-5 rounded-full bg-ink px-4 py-2 text-sm text-card shadow-pop">{t(notice.key)}</p>}
            </div>
            {preview && preview.count > 1 && (
              <div className="quote-pager">
                <button type="button" aria-label={t('quote.previous')} disabled={busy || !page} onClick={() => setPage(page - 1)}><ChevronLeft size={19} /></button>
                <span aria-live="polite">{t('quote.page', { page: page + 1, count: preview.count })}</span>
                <button type="button" aria-label={t('quote.next')} disabled={busy || page + 1 === preview.count} onClick={() => setPage(page + 1)}><ChevronRight size={19} /></button>
              </div>
            )}
            <fieldset disabled={busy} className="rounded-t-[24px] border-t border-brd bg-card px-5 pb-1">
              {!!pieces.length && <div className="quote-toolbar quote-source">
                <span>{draft.selection ? t('quote.selected', { n: draft.selection.size }) : t('quote.custom')}</span>
                <button type="button" aria-pressed={draft.selection?.size === pieces.length}
                  disabled={draft.selection?.size === pieces.length || draft.selection === null}
                  onClick={() => { setPage(0); setDraft({ selection: new Set(pieces.keys()), text: joinSelected(pieces) }) }}>{t('quote.full')}</button>
                <button type="button" onClick={() => setEditing('pick')}>{t('quote.choose')}<ChevronRight size={15} /></button>
              </div>}
              {!pieces.length && <div className="h-5" />}
              <div role="group" aria-label={t('quote.themes')} className="grid grid-cols-4 gap-3">
                {themes.map(item => (
                  <button key={item} type="button" aria-pressed={theme === item} className="quote-swatch" onClick={() => { setPage(0); setTheme(item) }}>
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
              {t(shareable ? preview && preview.count > 1 ? 'quote.savePage' : 'quote.save' : 'quote.copy')}
            </Button>}
            <Button size="lg" className="flex-1 px-1" disabled={!preview || busy} onClick={() => void deliver(shareable ? 'share' : 'save')}>
              {shareable ? <Share2 size={18} /> : <Download size={18} />}
              {t(preview && preview.count > 1 ? shareable ? 'quote.sharePage' : 'quote.savePage' : shareable ? 'quote.share' : 'quote.save')}
            </Button>
          </div>
        </>}
      </div>
    </div>,
    document.body,
  )
}
