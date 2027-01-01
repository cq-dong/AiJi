import { useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronRight, Folder, FolderCheck, FolderPlus, Star } from 'lucide-react'
import { getOwnerRevision } from '@/app/currentOwner'
import { visibleNote } from '@/app/focusChat'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import { libraryFields, PROJECT_NAME_LIMIT, projectKey, projectName, projectsOf, validProjectName } from '@/domain/library'
import type { Entry } from '@/domain/types'
import { Sheet } from '@/ui/components'

export function LibraryActions({ entry, disabled, onError }: {
  entry: Entry
  disabled: boolean
  onError: (message: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const revision = getOwnerRevision()
  const { favoriteAt, projects } = libraryFields(entry)
  const favorite = !!favoriteAt
  const label = t(favorite ? 'detail.unfavorite' : 'detail.favorite')
  // Sync or an account switch can invalidate the note before the next render.
  const available = () => revision === getOwnerRevision() &&
    useUiStore.getState().entries.some(note => note.id === entry.id && visibleNote(note))

  const toggleFavorite = async () => {
    if (pending.current || !available()) return
    pending.current = true
    setSaving(true)
    try {
      await useUiStore.getState().setFavorite(entry.id, !favorite)
    } catch {
      if (available()) onError(t('detail.favoriteFailed'))
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return <>
    <div className="detail-library">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} disabled={disabled || saving}
        onClick={() => { if (!pending.current && available()) setOpen(true) }}
        className={projects ? 'text-pri' : 'text-t2'}>
        {projects
          ? <><FolderCheck size={16} aria-hidden="true" />{t('detail.projects.count', { n: projects.length })}</>
          : <><FolderPlus size={16} aria-hidden="true" />{t('detail.projects.addTo')}</>}
      </button>
      <button type="button" aria-label={label} title={label} aria-pressed={favorite}
        disabled={disabled || saving} onClick={toggleFavorite}>
        <Star size={19} aria-hidden="true" className={favorite ? 'text-pri fill-current' : 'text-t2'} />
      </button>
    </div>
    {open && <ProjectSheet id={entry.id} available={available} onClose={() => setOpen(false)} />}
  </>
}

function ProjectSheet({ id, available, onClose }: {
  id: string
  available: () => boolean
  onClose: () => void
}) {
  const t = useT()
  const navigate = useNavigate()
  const entries = useUiStore(s => s.entries)
  const groups = useMemo(() => projectsOf(entries.filter(visibleNote)), [entries])
  const field = useRef<HTMLInputElement>(null)
  const hintId = useId()
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)
  const [feedback, setFeedback] = useState<'added' | 'removed' | 'failed'>()
  const name = projectName(draft)
  const key = projectKey(name)
  let invalid = ''
  if ([...name].length > PROJECT_NAME_LIMIT) invalid = t('detail.projects.tooLong', { limit: PROJECT_NAME_LIMIT })
  else if (draft && !validProjectName(name)) invalid = t('detail.projects.invalid')
  else if (key && groups.some(group => projectKey(group.name) === key)) invalid = t('detail.projects.duplicate')

  const update = async (type: 'create' | 'add' | 'remove', project: string) => {
    if (pending.current || !available()) return
    pending.current = true
    setSaving(true)
    setFeedback(undefined)
    try {
      await useUiStore.getState().editProject({ type, name: project, ids: [id] })
      if (type === 'create') {
        setDraft('')
        field.current?.blur()
      }
      setFeedback(type === 'remove' ? 'removed' : 'added')
    } catch {
      setFeedback('failed')
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return (
    <Sheet title={t('detail.projects.title')} onClose={onClose} dismissible={!saving} footer={
      <>
        <p role={feedback === 'failed' ? 'alert' : 'status'}
          className={`flex-1 text-[13px] leading-5 ${feedback === 'failed' ? 'text-catFail dark:text-red-300' : 'text-t2'}`}>
          {saving ? t('detail.saving') : t(`detail.projects.${feedback ?? (groups.length ? 'hint' : 'first')}`)}
        </p>
        <button type="button" className="detail-read shrink-0 font-medium" disabled={saving} onClick={onClose}>
          {t('common.done')}
        </button>
      </>
    }>
      <form onSubmit={event => {
        event.preventDefault()
        if (name && !invalid) void update('create', name)
      }}>
        <div className="flex items-center gap-2">
          <input ref={field} type="text" autoComplete="off" enterKeyHint="done" value={draft} readOnly={saving}
            aria-label={t('detail.projects.name')} placeholder={t('detail.projects.name')}
            aria-invalid={!!invalid} aria-describedby={invalid ? hintId : undefined}
            className="h-11 min-w-0 flex-1 rounded-btn bg-page px-3 text-base text-ink placeholder:text-t3 focus-visible:outline-pri"
            onChange={event => { setDraft(event.target.value); setFeedback(undefined) }} />
          <button type="submit" disabled={saving || !name || !!invalid} className="detail-read shrink-0 font-medium">
            {t('detail.projects.create')}
          </button>
        </div>
        {invalid && <p id={hintId} role="alert" className="mt-2 text-[13px] text-catFail dark:text-red-300">{invalid}</p>}
      </form>
      {!!groups.length && (
        <ul className="divide-y divide-brd">
          {groups.map((group, index) => {
            const joined = group.entries.some(note => note.id === id)
            const lastHint = joined && group.entries.length === 1 ? `${hintId}-last-${index}` : undefined
            const Icon = joined ? FolderCheck : Folder
            return (
              <li key={projectKey(group.name)} className="flex items-center gap-3 py-1">
                <button type="button" disabled={saving} aria-label={t('detail.projects.open', { name: group.name })}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 py-2 text-left text-[15px] text-ink"
                  onClick={event => {
                    if (pending.current || !available()) return
                    const main = event.currentTarget.closest('main')
                    if (main) main.scrollTop = 0
                    navigate('/library?' + new URLSearchParams({ project: group.name }))
                  }}>
                  <Icon size={18} aria-hidden="true" className={joined ? 'shrink-0 text-pri' : 'shrink-0 text-t3'} />
                  <span className="min-w-0">
                    <bdi>{group.name}</bdi>
                    {lastHint && <span id={lastHint} className="mt-1 block text-xs leading-5 text-t2">{t('detail.projects.last')}</span>}
                  </span>
                  <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-t3" />
                </button>
                <button type="button" disabled={saving} data-joined={joined || undefined} aria-describedby={lastHint}
                  aria-label={t(joined ? 'detail.projects.removeFrom' : 'detail.projects.join', { name: group.name })}
                  className="detail-read shrink-0 font-medium"
                  onClick={() => void update(joined ? 'remove' : 'add', group.name)}>
                  {t(joined ? 'detail.projects.remove' : 'detail.projects.add')}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Sheet>
  )
}
