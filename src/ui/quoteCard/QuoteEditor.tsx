import { useRef, useState } from 'react'
import { Check, Undo2 } from 'lucide-react'
import { useT } from '@/app/i18n/useT'
import { Button } from '@/ui/components'
import { joinSelected, type Fragment } from './content'
import { unitsOf } from './quoteLayout'

export type Draft = { text: string; selection: Set<number> | null }
export type EditMode = 'pick' | 'edit'

export function QuoteEditor({ initial, mode, pieces, onDone, onCancel }: {
  initial: Draft
  mode: EditMode
  pieces: Fragment[]
  onDone: (draft: Draft) => void
  onCancel: () => void
}) {
  const t = useT()
  const [tab, setTab] = useState(mode)
  const [draft, setDraft] = useState(initial)
  const [undo, setUndo] = useState<Draft[]>([])
  const [limit, setLimit] = useState(50)
  const input = useRef<HTMLTextAreaElement>(null)
  const { text, selection } = draft
  const count = selection?.size ?? 0
  const valid = !!text.trim()
  const all = count === pieces.length
  function choose(next: Set<number>) {
    setUndo(history => [...history.slice(-19), draft])
    setDraft({ text: joinSelected(pieces, next), selection: next })
  }
  function toggle(i: number) {
    const next = new Set(selection)
    if (next.has(i)) next.delete(i)
    else next.add(i)
    choose(next)
  }
  function restore() {
    const prev = undo.at(-1)
    if (!prev) return
    setDraft(prev)
    setUndo(undo.slice(0, -1))
  }
  return (
    <>
      <div className="quote-top">
        <button type="button" onClick={onCancel} className="h-11 px-2 text-t2">{t('common.cancel')}</button>
        <h2 id="quote-title">{t('quote.editor')}</h2>
        <button type="button" onClick={() => onDone({ ...draft, text: text.trim() })} disabled={!valid}
          className="h-11 px-2 font-semibold text-pri disabled:opacity-40">{t('common.done')}</button>
      </div>
      {!!pieces.length && (
        <div className="quote-modes">
          <button type="button" aria-pressed={tab === 'pick'} onClick={() => setTab('pick')}>{t('quote.choose')}</button>
          <button type="button" aria-pressed={tab === 'edit'} onClick={() => {
            setTab('edit')
            input.current?.focus()
          }}>{t('quote.edit')}</button>
        </div>
      )}
      <div className="quote-toolbar">
        <span aria-live="polite">{tab === 'pick' ? t('quote.selected', { n: count }) : t('quote.length', { n: unitsOf(text).length })}</span>
        {tab === 'pick' && <>
          <button type="button" disabled={all} onClick={() => choose(new Set(pieces.keys()))}>{t('quote.all')}</button>
          <button type="button" disabled={!valid} onClick={() => choose(new Set())}>{t('quote.clear')}</button>
        </>}
        <button type="button" disabled={!undo.length} onClick={restore}><Undo2 size={15} />{t('quote.undo')}</button>
      </div>
      <div hidden={tab !== 'pick'} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-4">
        {selection === null && <p className="mb-1 pt-2 text-sm text-t2">{t('quote.edited')}</p>}
        {pieces.slice(0, limit).map(({ text }, i) => (
          <div className="quote-line" key={i}>
            <button type="button" aria-pressed={selection?.has(i) ?? false} onClick={() => toggle(i)}>
              <span aria-hidden>{selection?.has(i) && <Check strokeWidth={2.6} size={14} />}</span>
              {text}
            </button>
            <button type="button" onClick={() => choose(new Set([i]))}>{t('quote.only')}</button>
          </div>
        ))}
        {pieces.length > limit && <Button variant="ghost" onClick={() => setLimit(limit + 50)}>{t('home.loadMore')}</Button>}
      </div>
      <textarea ref={input} hidden={tab !== 'edit'} className="quote-text" aria-label={t('quote.edit')}
        placeholder={t('quote.placeholder')} value={text}
        onChange={event => {
          setUndo(history => [...history.slice(-19), draft])
          setDraft({ text: event.target.value, selection: null })
        }} />
      <p className="px-5 py-3 text-center text-xs text-t2">{t('quote.hint')}</p>
    </>
  )
}
