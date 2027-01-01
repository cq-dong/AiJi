import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronRight, FolderOpen, Plus } from 'lucide-react'
import { getOwnerRevision } from '@/app/currentOwner'
import { focusAnalysis, visibleNote } from '@/app/focusChat'
import { useT } from '@/app/i18n/useT'
import { projectKey, projectName, projectsOf, validProjectName } from '@/domain/library'
import type { Category, Entry, EntryAi } from '@/domain/types'
import { ProjectSheet, type Project } from '../library/ProjectSheet'
import { notesCount } from '../library/noteHelpers'
import { EntryRow } from './EntryRow'

// The former project lens is model-inferred. Keep it available as suggestions
// that can be reviewed before they become a user's own project.
function suggestions(entries: Entry[], ai: Record<string, EntryAi>, projects: Project[]) {
  const groups = new Map<string, Project>()
  const known = new Map(projects.map(p => [projectKey(p.name), p.name]))
  for (const e of entries) {
    const value = focusAnalysis(e, ai)?.facets?.project
    if (!validProjectName(value)) continue
    const key = projectKey(value)
    if (e.projects?.some(p => projectKey(p) === key)) continue
    const group = groups.get(key) ?? { name: known.get(key) ?? projectName(value), entries: [] }
    group.entries.push(e)
    groups.set(key, group)
  }
  return [...groups.values()].sort((a,b) => b.entries.length - a.entries.length)
}

export function ProjectLens({ entries, aiByEntry, categories }: {
  entries: Entry[]
  aiByEntry: Record<string, EntryAi>
  categories: Category[]
}) {
  const navigate = useNavigate()
  const t = useT()
  const revision = getOwnerRevision()
  const notes = useMemo(() => entries.filter(visibleNote), [entries])
  const projects = useMemo(() => projectsOf(notes), [notes])
  const groups = useMemo(() => suggestions(notes, aiByEntry, projects), [aiByEntry, notes, projects])
  const known = new Map(projects.map(p => [projectKey(p.name), p]))
  const category = new Map(categories.map(c => [c.slug, c]))
  const [editing, setEditing] = useState<string>()
  const group = groups.find(g => g.name === editing)
  const existing = group && known.get(projectKey(group.name))
  const link = (project: string) => '/library?' + new URLSearchParams({ project })
  return (
    <section className="pb-20 pt-4">
      <div className="flex items-center justify-between gap-2">
        <Link to="/library" className="flex min-h-11 items-center gap-1 text-[17px] font-medium">
          {t('library.projects')}<ChevronRight className="text-t3" size={16} aria-hidden />
        </Link>
        {notes.length > 0 && <button className="flex min-h-11 items-center gap-1 text-sm text-pri"
          type="button" onClick={() => setEditing('')}><Plus size={16} aria-hidden />{t('library.create')}</button>}
      </div>
      {projects.length === 0 && <p className="text-sm leading-6 text-t2">{t('library.projectHint')}</p>}
      {projects.map(p => <Link key={p.name} to={link(p.name)}
        className="flex min-h-14 items-center gap-3 border-b border-brd py-2">
        <FolderOpen className="shrink-0 text-pri" size={17} strokeWidth={1.65} aria-hidden />
        <span className="min-w-0 flex-1 text-[15px]"><bdi>{p.name}</bdi></span>
        <span className="text-xs text-t2">{notesCount(p.entries.length)}</span>
      </Link>)}
      {groups.length > 0 && <>
        <h2 className="mb-1 mt-8 text-[16px] font-medium">{t('categories.projectSuggestions')}</h2>
        <p className="mb-2 text-[13px] leading-5 text-t2">{t('categories.projectHint')}</p>
        {groups.map(g => <div key={g.name} className="border-b border-brd py-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="min-w-0 font-print text-[17px]"><bdi>{g.name}</bdi></h3>
            <button className="min-h-11 shrink-0 text-[13px] text-pri" type="button" onClick={() => setEditing(g.name)}>
              {t(known.has(projectKey(g.name)) ? 'library.add' : 'library.createAction')}
            </button>
          </div>
          <details>
            <summary className="min-h-11 cursor-pointer py-2 text-[13px] text-t2">{notesCount(g.entries.length)}</summary>
            {g.entries.map(e => {
              const ai = focusAnalysis(e, aiByEntry)
              return <EntryRow key={e.id} entry={e} ai={ai} category={ai && category.get(ai.category)} />
            })}
          </details>
        </div>)}
      </>}
      {(editing === '' || group) && <ProjectSheet panel={existing ? 'add' : 'create'} project={existing} entries={notes}
        projects={projects} initialName={group?.name} initialIds={group?.entries.map(e => e.id)}
        onPanel={() => setEditing(undefined)} onSaved={change => {
          if (revision !== getOwnerRevision()) return
          setEditing(undefined)
          navigate(link(change.name))
        }} />}
    </section>
  )
}
