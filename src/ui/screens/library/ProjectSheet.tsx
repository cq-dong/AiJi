import { useId, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { FolderMinus, PencilLine } from 'lucide-react'
import { getOwnerRevision } from '@/app/currentOwner'
import { focusAnalysis, visibleNote } from '@/app/focusChat'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import {
  PROJECT_NAME_LIMIT, projectKey, projectName, validProjectName,
  type ProjectChange, type projectsOf,
} from '@/domain/library'
import type { Entry } from '@/domain/types'
import { Button, Sheet, cn } from '@/ui/components'
import { NoteList, NoteSearch } from './Notes'
import { noteCopy, notesCount, useNoteSelection } from './noteHelpers'
import './library.css'

export type Project = ReturnType<typeof projectsOf>[number]
export type ProjectPanel = 'create' | 'add' | 'manage' | 'rename' | 'dissolve' | { remove: string }
type OnSaved = (change: ProjectChange) => void

interface ProjectSheetProps {
  panel: ProjectPanel
  project?: Project
  entries: Entry[]
  projects: Project[]
  onPanel: (panel: ProjectPanel | null) => void
  onSaved: OnSaved
  /** Only applied when opening the creation form. The user can edit both. */
  initialName?: string
  initialIds?: readonly string[]
}

function EditSheet({ title, action, change, onSaved, onClose, children, destructive, selection }: {
  title: string
  action: string
  change?: ProjectChange
  onSaved: OnSaved
  onClose: () => void
  children: ReactNode
  destructive?: boolean
  selection?: ReactNode
}) {
  const t = useT()
  const revision = getOwnerRevision()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const save = async () => {
    if (!change || pending || revision !== getOwnerRevision()) return
    setPending(true)
    setFailed(false)
    try {
      await useUiStore.getState().editProject(change)
    } catch {
      setPending(false)
      setFailed(true)
      return
    }
    if (revision === getOwnerRevision()) onSaved(change)
  }
  return (
    <Sheet title={title} dismissible={!pending} onClose={onClose} footer={
      <div className="min-w-0 flex-1">
        {failed && <p role="alert" className="pb-2 text-sm text-catFail dark:text-red-300">{t('library.failed')}</p>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {selection ? <div inert={pending}>{selection}</div> : (
            <button type="button" className="library-tool px-2 text-t2" disabled={pending} onClick={onClose}>
              {t('common.cancel')}
            </button>
          )}
          <Button type="button" size="lg" disabled={!change || pending} onClick={save}
            className={cn('ml-auto h-auto min-h-11 px-4 shadow-none', destructive && 'bg-red-700 text-white')}>
            {pending ? t('common.loading') : action}
          </Button>
        </div>
      </div>
    }>
      <div inert={pending} aria-busy={pending} className="min-w-0 shrink-0 text-ink [overflow-wrap:anywhere]">
        {children}
      </div>
    </Sheet>
  )
}

function ProjectEditor({ mode, entries, projects, project, onClose, onSaved, initialName, initialIds }: {
  mode: 'create' | 'add' | 'rename'
  onClose: () => void
} & Omit<ProjectSheetProps, 'panel' | 'onPanel'>) {
  const t = useT()
  const hint = useId()
  const [draft, setDraft] = useState((mode === 'create' ? initialName : project?.name) ?? '')
  const [query, setQuery] = useState('')
  const [onlySelected, setOnlySelected] = useState(!!initialIds?.length)
  const candidates = useMemo(() => {
    if (mode === 'rename') return []
    const members = new Set(project?.entries.map(e => e.id))
    return entries.filter(e => visibleNote(e) && !members.has(e.id))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  }, [entries, project, mode])
  const selection = useNoteSelection(candidates, Infinity, mode !== 'rename' ? initialIds : undefined)
  const count = selection.ids.length
  if (!count && onlySelected) setOnlySelected(false)

  const name = projectName(draft)
  const length = [...name].length
  const duplicate = projects.some(p => p !== project && projectKey(p.name) === projectKey(name))
  let issue = ''
  if (!name && draft) issue = t('library.blank')
  else if (length > PROJECT_NAME_LIMIT) issue = t('library.tooLong', { limit: PROJECT_NAME_LIMIT })
  else if (name && !validProjectName(name)) issue = t('library.invalid')
  else if (duplicate) issue = t('library.duplicate')

  let change: ProjectChange | undefined
  if (mode === 'rename') {
    if (project && name && !issue && project.name !== name) change = { type: 'rename', name: project.name, to: name }
  } else if (mode === 'add') {
    if (project && count) change = { type: 'add', name: project.name, ids: selection.ids }
  } else if (name && !issue && count) {
    change = { type: 'create', name, ids: selection.ids }
  }
  const choosing = mode !== 'rename' && candidates.length > 0
  const title = mode === 'add' ? t('library.add') : mode === 'rename' ? t('library.rename') : t('library.create')
  const action = mode === 'add' ? t('library.addAction') : mode === 'rename' ? t('common.save') : t('library.createAction')
  return (
    <EditSheet title={title} action={action} change={change} onClose={onClose} onSaved={onSaved}
      selection={choosing && (
        <button type="button" className="library-tool flex-col !gap-0 text-[13px] text-pri disabled:text-t2"
          disabled={!count} aria-pressed={onlySelected} onClick={() => setOnlySelected(!onlySelected)}>
          <span aria-live="polite" className="tabular-nums">{t('library.selected', { count })}</span>
          {!!count && <span className="text-xs">{t(onlySelected ? 'library.showAll' : 'library.showSelected')}</span>}
        </button>
      )}>
      {mode === 'add' ? (
        <p className="mb-3 line-clamp-2 font-print text-[17px]">{project?.name}</p>
      ) : (
        <div className="mb-3">
          <label className="block text-[13px] text-t2">
            {t('library.name')}
            <input type="text" value={draft} data-dialog-initial-focus autoComplete="off"
              aria-invalid={!!issue} aria-describedby={hint} enterKeyHint="done"
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur()
              }}
              className="mt-1 block min-h-11 w-full rounded-btn border border-brd bg-card px-3 text-base text-ink" />
          </label>
          <div className="mt-1 flex items-baseline gap-2 text-xs text-t2">
            <span id={hint} aria-live="polite" className={cn(issue && 'text-catFail dark:text-red-300')}>
              {issue || (mode === 'create' && choosing && !count ? t('library.choose') : '')}
            </span>
            <span className="ml-auto tabular-nums">{length}/{PROJECT_NAME_LIMIT}</span>
          </div>
        </div>
      )}
      {choosing && (
        <>
          {!onlySelected && <div className="sticky top-0 z-10 bg-card pb-1"><NoteSearch value={query} onChange={setQuery} /></div>}
          <NoteList key={onlySelected ? 'selected' : 'all'} entries={onlySelected ? selection.selected : candidates}
            selection={selection} query={onlySelected ? '' : query} compact />
        </>
      )}
      {!choosing && mode !== 'rename' && (
        <p className="py-4 text-sm text-t2">{t(mode === 'add' ? 'library.allAdded' : 'library.noNotes')}</p>
      )}
    </EditSheet>
  )
}

export function ProjectSheet(props: ProjectSheetProps) {
  return createPortal(
    <div className="library-modal text-ink"><ProjectPanelContent {...props} /></div>,
    document.body,
  )
}

function ProjectPanelContent({ panel, onPanel, ...props }: ProjectSheetProps) {
  const t = useT()
  const { project, onSaved } = props
  const ai = useUiStore(s => s.aiByEntry)
  const onClose = () => onPanel(null)
  if (panel === 'create' || panel === 'add' || panel === 'rename') {
    return <ProjectEditor key={panel} mode={panel} {...props} onClose={onClose} />
  }
  if (!project) return null
  if (panel === 'manage') {
    return (
      <Sheet title={t('library.manage')} onClose={onClose}>
        <div className="divide-y divide-brd">
          <button type="button" className="library-menu-item" onClick={() => onPanel('rename')}>
            <PencilLine size={18} aria-hidden />{t('library.rename')}
          </button>
          <button type="button" className="library-menu-item text-catFail dark:text-red-300" onClick={() => onPanel('dissolve')}>
            <FolderMinus size={18} aria-hidden />{t('library.dissolve')}
          </button>
        </div>
      </Sheet>
    )
  }
  const { name, entries: members } = project
  if (panel === 'dissolve') {
    return (
      <EditSheet title={t('library.dissolveTitle')} action={t('library.dissolve')} destructive
        change={{ type: 'dissolve', name }} onSaved={onSaved} onClose={onClose}>
        <p className="font-print text-[17px]">{name}</p>
        <p className="mt-1 text-[13px] text-t2">{notesCount(members.length)}</p>
        <p className="mt-3 text-sm leading-6">{t('library.dissolveHint')}</p>
      </EditSheet>
    )
  }
  const entry = members.find(e => e.id === panel.remove)
  if (!entry) return null
  const last = members.length === 1
  return (
    <EditSheet title={t('library.removeTitle')} action={t(last ? 'library.removeLast' : 'library.remove')} destructive={last}
      change={{ type: 'remove', name, ids: [entry.id] }} onSaved={onSaved} onClose={onClose}>
      <p className="font-print text-[17px]">{noteCopy(entry, focusAnalysis(entry, ai)).label}</p>
      <p className="mt-3 text-sm leading-6">{t(last ? 'library.lastNote' : 'library.removeHint')}</p>
    </EditSheet>
  )
}
