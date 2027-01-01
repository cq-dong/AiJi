import { useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ChevronDown, CircleMinus, ListChecks, Sparkles, Star } from 'lucide-react'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { FOCUS_LIMIT } from '@/app/focusChat'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import type { Entry } from '@/domain/types'
import { Toast, useBackDismiss } from '@/ui/components'
import { NoteList, NoteSearch } from './Notes'
import { notesCount, useNoteSelection } from './noteHelpers'

interface LibraryVisit {
  owner: string
  revision: number
  query: string
  id?: string
  scrollTop: number
  limit?: number
}

function AskBar({ ids, reviewing, onReview, onExit, onAsk }: {
  ids: string[]
  reviewing: boolean
  onReview: () => void
  onExit: () => void
  onAsk: () => boolean
}) {
  const t = useT()
  const [failed, setFailed] = useState(false)
  const count = ids.length
  const canAsk = count > 0 && count <= FOCUS_LIMIT
  useBackDismiss(onExit)
  return (
    <div className="sticky top-0 z-10 border-b border-brd bg-[var(--folio-paper)] py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <button type="button" className="library-tool text-pri disabled:text-t2"
          disabled={!count} aria-pressed={reviewing} onClick={onReview}>
          <span aria-live="polite" className="tabular-nums">{t('search.focus.selected', { count, limit: FOCUS_LIMIT })}</span>
          {!!count && <ChevronDown size={15} aria-hidden className={reviewing ? 'rotate-180' : ''} />}
        </button>
        <button className="library-tool ml-auto text-t2" type="button" onClick={onExit}>{t('search.focus.exit')}</button>
        <button type="button" className="library-primary" disabled={!canAsk} onClick={() => setFailed(!onAsk())}>
          <Sparkles size={15} aria-hidden />{t('search.focus.ask')}
        </button>
      </div>
      <p className="mt-1 text-xs text-t2" aria-live="polite">
        {count >= FOCUS_LIMIT ? t('search.focus.limit', { limit: FOCUS_LIMIT }) :
          reviewing ? t('library.showSelected') : t('search.focus.hint')}
      </p>
      {failed && <p role="alert" className="mt-1 text-[13px] text-catFail dark:text-red-300">{t('search.focus.failed')}</p>}
    </div>
  )
}

export function Collection({ entries, onRemove }: {
  entries: Entry[]
  onRemove?: (id: string) => void
}) {
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  const container = useRef<HTMLDivElement>(null)
  const [visit] = useState(() => {
    const saved: LibraryVisit | undefined = location.state?.libraryVisit
    return saved?.owner === getCurrentOwner() && saved.revision === getOwnerRevision() ? saved : undefined
  })
  const [query, setQuery] = useState(visit?.query ?? '')
  const [mode, setMode] = useState<'read' | 'select' | 'review'>('read')
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const selection = useNoteSelection(entries, FOCUS_LIMIT)
  const selecting = mode !== 'read'
  const reviewing = mode === 'review'
  const favorites = !onRemove
  if (reviewing && !selection.ids.length) setMode('select')

  useLayoutEffect(() => {
    if (!visit || !container.current) return
    const opened = Array.from(container.current.querySelectorAll<HTMLButtonElement>('[data-note-id]'))
      .find(button => button.dataset.noteId === visit.id)
    opened?.focus({ preventScroll: true })
    const main = container.current.closest('main')
    if (main) main.scrollTop = visit.scrollTop
  }, [visit])

  const remember = (id?: string, limit?: number) => {
    const main = container.current?.closest('main')
    const libraryVisit: LibraryVisit = {
      owner: getCurrentOwner(), revision: getOwnerRevision(), id, query, limit,
      scrollTop: id && main ? main.scrollTop : 0,
    }
    navigate(location.pathname + location.search, { replace: true, state: { ...location.state, libraryVisit } })
    if (main) main.scrollTop = 0
  }
  const open = (id: string, limit: number) => {
    remember(id, limit)
    navigate('/detail/' + id, { state: { fromLibrary: true } })
  }
  const ask = () => {
    if (!useUiStore.getState().startFocusChat(selection.ids)) return false
    // Supersede any previous detail visit with the current search, including a cleared one.
    remember()
    if (favorites) navigate('/chat')
    else navigate('/chat', { state: { projectChatId: useUiStore.getState().conversation?.id } })
    return true
  }
  const unfavorite = async (id: string) => {
    if (saving) return
    setSaving(true)
    setFailed(false)
    try {
      await useUiStore.getState().setFavorite(id, false)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }
  const exit = () => {
    setMode('read')
    selection.setIds([])
  }
  return (
    <div ref={container} onKeyDown={event => {
      if (event.key === 'Escape' && selecting && !event.nativeEvent.isComposing) exit()
    }}>
      {selecting ? (
        <AskBar ids={selection.ids} onAsk={ask} reviewing={reviewing} onExit={exit}
          onReview={() => setMode(reviewing ? 'select' : 'review')} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-2 py-1">
          <p className="text-xs tabular-nums text-t2">
            {notesCount(entries.length)}{favorites && <> · {t('library.byFavorite')}</>}
          </p>
          <button className="library-tool ml-auto text-[13px] text-pri" type="button" onClick={() => setMode('select')}>
            <ListChecks size={17} aria-hidden />{t('search.focus.enter')}
          </button>
        </div>
      )}
      {!reviewing && <div className="py-2"><NoteSearch value={query} onChange={setQuery} /></div>}
      <NoteList entries={reviewing ? selection.selected : entries}
        initialLimit={visit?.limit} query={reviewing ? '' : query}
        favorites={favorites} selection={selecting ? selection : undefined} onOpen={open}
        action={({ id }, title) => onRemove ? (
          <button type="button" className="library-icon mt-1.5 text-t2" aria-haspopup="dialog"
            onClick={() => onRemove(id)} aria-label={t('library.removeNote', { title })}>
            <CircleMinus size={18} aria-hidden />
          </button>
        ) : (
          <button type="button" className="library-icon mt-1.5 text-pri" disabled={saving}
            onClick={() => unfavorite(id)} aria-label={t('library.unfavorite', { title })}>
            <Star className="fill-current" size={18} aria-hidden />
          </button>
        )} />
      {failed && <Toast ok={false} message={t('library.favoriteFailed')} onDismiss={() => setFailed(false)} />}
    </div>
  )
}
