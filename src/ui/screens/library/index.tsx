import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Ellipsis, FolderOpen, Plus, Star } from 'lucide-react'
import { getOwnerRevision } from '@/app/currentOwner'
import { focusAnalysis, visibleNote } from '@/app/focusChat'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import { projectKey, projectsOf, type ProjectChange } from '@/domain/library'
import { EmptyState, Skeleton, Toast } from '@/ui/components'
import { formatDateTime } from '../detail/helpers'
import { Collection } from './Collection'
import { noteCopy, notesCount } from './noteHelpers'
import { ProjectSheet, type Project, type ProjectPanel } from './ProjectSheet'
import '@/ui/folio/screen.css'
import './library.css'

function projectPath(name: string) {
  return '/library?' + new URLSearchParams({ project: name })
}

const prints = ['coast', 'sail', 'night', 'bloom'] as const

function ProjectCover({ name }: { name: string }) {
  let hash = 0
  for (const c of projectKey(name)) hash = Math.imul(hash, 31) + c.codePointAt(0)!
  const print = prints[(hash >>> 0) % prints.length]
  return (
    <span className="library-cover" aria-hidden>
      <img src={'/print/' + print + '.webp'} data-print={print} loading="lazy" alt="" />
    </span>
  )
}

function ProjectList({ projects, canCreate, onCreate }: {
  projects: Project[]
  canCreate: boolean
  onCreate: () => void
}) {
  const t = useT()
  const ai = useUiStore(s => s.aiByEntry)
  const count = projects.length
  const create = (
    <button type="button" aria-haspopup="dialog" className="library-primary" onClick={onCreate}>
      <Plus size={17} aria-hidden />{t('library.create')}
    </button>
  )
  if (!count) {
    return (
      <EmptyState icon={<FolderOpen size={34} strokeWidth={1.4} aria-hidden />}
        title={t('library.emptyProjects')} subtitle={t(canCreate ? 'library.projectHint' : 'library.noNotes')}
        action={canCreate ? create : <Link to="/" replace className="library-tool text-sm text-pri">{t('nav.home')}</Link>} />
    )
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 pt-4">
        <p className="text-[13px] tabular-nums text-t2">
          {count === 1 ? t('library.oneProject') : t('library.projectsCount', { count })}
        </p>
        {create}
      </div>
      <ul className="divide-y divide-brd">
        {projects.map(({ name, entries }) => {
          const latest = entries[0]
          const { label } = noteCopy(latest, focusAnalysis(latest, ai))
          return (
            <li key={projectKey(name)}>
              <Link to={projectPath(name)} state={{ fromProjects: true }}
                className="flex items-start gap-3.5 rounded-lg py-5 active:bg-priS/50">
                <ProjectCover name={name} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start gap-2">
                    <h2 className="font-print line-clamp-2 min-w-0 flex-1 text-[18px] leading-7" title={name}><bdi>{name}</bdi></h2>
                    <span className="flex shrink-0 items-center gap-1 text-xs leading-7 tabular-nums text-t2">
                      {notesCount(entries.length)}<ChevronRight size={14} aria-hidden />
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm leading-6 text-t2">{label}</p>
                  <p className="mt-2 text-xs leading-5 tabular-nums text-t2">
                    {t('library.latest')} · <time dateTime={latest.createdAt}>{formatDateTime(latest.createdAt)}</time>
                  </p>
                </div>
              </Link>
            </li>
          )
        })}
      </ul>
    </>
  )
}

export default function Library() {
  const t = useT()
  const [params] = useSearchParams()
  const hydrated = useUiStore(s => s.hydrated)
  const revision = useUiStore(() => getOwnerRevision())
  if (!hydrated) {
    return (
      <div role="status" aria-label={t('common.loading')} className="space-y-4 p-4">
        <Skeleton className="h-10 w-40" /><Skeleton className="h-24" /><Skeleton className="h-24" />
      </div>
    )
  }
  // Search, drafts and selections belong to one owner and one collection.
  return <LibraryPage key={revision + ':' + params.toString()} projectParam={params.get('project')}
    favorites={params.get('tab') === 'favorites'} />
}

function LibraryPage({ projectParam, favorites }: { projectParam: string | null; favorites: boolean }) {
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  const page = useRef<HTMLDivElement>(null)
  const [panel, setPanel] = useState<ProjectPanel | null>(null)
  const [added, setAdded] = useState(false)
  const all = useUiStore(s => s.entries)
  const entries = useMemo(() => all.filter(visibleNote), [all])
  const projects = useMemo(() => projectsOf(entries), [entries])
  const starred = useMemo(() => entries.filter(e =>
    typeof e.favoriteAt === 'string' && Number.isFinite(Date.parse(e.favoriteAt)),
  ).sort((a, b) => Date.parse(b.favoriteAt!) - Date.parse(a.favoriteAt!)), [entries])
  const detail = projectParam !== null
  const project = detail ? projects.find(p => projectKey(p.name) === projectKey(projectParam)) : undefined
  if (panel && panel !== 'create' && (!project ||
    (typeof panel === 'object' && !project.entries.some(e => e.id === panel.remove)))) setPanel(null)

  const [restoring] = useState(() => !!location.state?.libraryVisit)
  useLayoutEffect(() => {
    const main = page.current?.closest('main')
    if (main && !restoring) main.scrollTop = 0
  }, [restoring])

  const backToProjects = () => {
    if (location.state?.fromProjects) navigate(-1)
    else navigate('/library', { replace: true })
  }
  const back = () => {
    if (window.history.state?.idx > 0) navigate(-1)
    else navigate('/', { replace: true })
  }
  const saved = (change: ProjectChange) => {
    if (!page.current) return
    setPanel(null)
    if (change.type === 'create') {
      navigate(projectPath(change.name), { state: { fromProjects: true } })
    } else if (change.type === 'rename') {
      navigate(projectPath(change.to), { replace: true, state: { fromProjects: location.state?.fromProjects } })
    } else if (change.type === 'add') {
      setAdded(true)
    } else if (change.type === 'dissolve' || project?.entries.length === 1) {
      backToProjects()
    }
  }

  return (
    <div ref={page} className="library-page folio-page min-h-full px-4 pb-12">
      {detail ? (
        <>
          <div className="flex min-h-[60px] flex-wrap items-center gap-x-2 text-sm">
            <button type="button" className="library-tool -ml-1 mr-auto" onClick={backToProjects}>
              <ChevronLeft size={20} aria-hidden />{t('library.projects')}
            </button>
            {project && (
              <>
                <button type="button" className="library-tool text-pri" aria-haspopup="dialog" onClick={() => setPanel('add')}>
                  <Plus size={17} aria-hidden />{t('library.add')}
                </button>
                <button type="button" aria-label={t('library.manage')} className="library-icon" aria-haspopup="dialog"
                  onClick={() => setPanel('manage')}>
                  <Ellipsis size={21} aria-hidden />
                </button>
              </>
            )}
          </div>
          {project ? (
            <>
              <h1 className="folio-screen-title pt-3"><bdi>{project.name}</bdi></h1>
              <Collection entries={project.entries} onRemove={id => setPanel({ remove: id })} />
            </>
          ) : (
            <EmptyState title={t('library.missing')} subtitle={t('library.missingHint')}
              action={<button type="button" className="library-tool text-sm text-pri" onClick={backToProjects}>
                {t('library.backToProjects')}
              </button>} />
          )}
        </>
      ) : (
        <>
          <header className="flex min-h-[64px] items-center gap-2 border-b border-brd">
            <button type="button" className="library-icon -ml-3 !mr-0" onClick={back} aria-label={t('common.back')}>
              <ChevronLeft size={22} aria-hidden />
            </button>
            <nav className="flex flex-wrap items-center gap-x-6">
              {favorites ? (
                <Link to="/library" replace>{t('library.projects')}</Link>
              ) : <h1 className="folio-screen-title">{t('library.projects')}</h1>}
              {favorites ? (
                <h1 className="folio-screen-title">{t('library.favorites')}</h1>
              ) : <Link to="/library?tab=favorites" replace>{t('library.favorites')}</Link>}
            </nav>
          </header>
          {favorites ? (
            starred.length ? <Collection entries={starred} /> :
              <EmptyState icon={<Star size={32} strokeWidth={1.4} aria-hidden />}
                title={t('library.emptyFavorites')} subtitle={t('library.favoriteHint')} />
          ) : (
            <ProjectList projects={projects} canCreate={entries.length > 0} onCreate={() => setPanel('create')} />
          )}
        </>
      )}
      {panel && (
        <ProjectSheet panel={panel} entries={entries} projects={projects} project={project}
          onPanel={setPanel} onSaved={saved} />
      )}
      {added && <Toast message={t('library.added')} ok onDismiss={() => setAdded(false)} />}
    </div>
  )
}
