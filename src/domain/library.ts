import type { Entry } from './types'

export const PROJECT_NAME_LIMIT = 48
export type ProjectChange =
  | { type: 'create' | 'add' | 'remove'; name: string; ids: string[] }
  | { type: 'rename'; name: string; to: string }
  | { type: 'dissolve'; name: string }

export function projectName(s: string) {
  return s.normalize('NFKC').replace(/\s+/gu, ' ').trim()
}

export function projectKey(s: string) {
  return projectName(s).toLowerCase()
}

export function validProjectName(name: unknown): name is string {
  if (typeof name !== 'string') return false
  const text = projectName(name)
  return text.length > 0 && [...text].length <= PROJECT_NAME_LIMIT &&
    !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(text) && /[^\p{Cf} ]/u.test(text)
}

// Old servers preserve additional entry fields without validating them.
export function libraryFields(entry: Entry): Pick<Entry, 'projects' | 'favoriteAt'> {
  const names = new Map<string, string>()
  if (Array.isArray(entry.projects)) {
    for (const n of entry.projects) {
      if (validProjectName(n) && !names.has(projectKey(n))) names.set(projectKey(n), projectName(n))
    }
  }
  const { favoriteAt } = entry
  return {
    projects: names.size ? [...names.values()] : undefined,
    favoriteAt: typeof favoriteAt === 'string' && /^\d{4}-\d\d-\d\dT/.test(favoriteAt) && Number.isFinite(Date.parse(favoriteAt)) ? favoriteAt : undefined,
  }
}

export function projectsOf(entries: Entry[]) {
  const groups = new Map<string, { name: string; entries: Entry[] }>()
  for (const e of entries) {
    if (e.privateAt || e.deletedAt || !e.projects) continue
    for (const name of libraryFields(e).projects ?? []) {
      const key = projectKey(name)
      let group = groups.get(key)
      if (!group) {
        group = { name, entries: [] }
        groups.set(key, group)
      }
      group.entries.push(e)
    }
  }
  const recent = (a: Entry, b: Entry) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  for (const group of groups.values()) group.entries.sort(recent)
  return [...groups.values()].sort((a, b) => recent(a.entries[0], b.entries[0]))
}

// Only visible notes can participate in an edit. Validate the whole selection
// before changing any membership, including when sync raced the picker.
export function projectChanges(entries: Entry[], change: ProjectChange): Map<string, string[]> {
  const key = projectKey(change.name)
  if (!validProjectName(change.name)) throw new Error('Invalid project name')
  const groups = projectsOf(entries)
  const group = groups.find(g => projectKey(g.name) === key)
  if (change.type === 'create' ? group : !group) throw new Error('Project changed')
  const name = change.type === 'rename' ? projectName(change.to) : group?.name ?? projectName(change.name)
  if (change.type === 'rename' && (!validProjectName(name) ||
    groups.some(g => g !== group && projectKey(g.name) === projectKey(name)))) throw new Error('Invalid rename')

  const byId = new Map(entries.filter(e => !e.deletedAt && !e.privateAt).map(e => [e.id, e]))
  const ids = new Set('ids' in change ? change.ids : group?.entries.map(e => e.id))
  if (!ids.size) throw new Error('Empty selection')
  const changes = new Map<string, string[]>()
  for (const id of ids) {
    const entry = byId.get(id)
    if (!entry) throw new Error('Note unavailable')
    const prev = libraryFields(entry).projects ?? []
    const has = (s: string) => projectKey(s) === key
    if (change.type === 'add' || change.type === 'create') {
      if (!prev.some(has)) changes.set(id, [...prev, name])
    } else if (change.type === 'rename') {
      changes.set(id, prev.map(n => has(n) ? name : n))
    } else if (prev.some(has)) {
      changes.set(id, prev.filter(n => !has(n)))
    }
  }
  return changes
}

// Reapply only the fields changed on this device. The remote note owns its
// body, visibility, AI, attachments and all untouched memberships.
export function rebaseLibrary(base: Pick<Entry, 'projects' | 'favoriteAt'>, local: Entry, remote: Entry) {
  if (local.privateAt || remote.privateAt || local.deletedAt || remote.deletedAt) return
  const byName = (names: string[] = []) => new Map(names.map(n => [projectKey(n), n]))
  const original = byName(base.projects)
  const desired = byName(local.projects)
  const merged = byName(remote.projects)
  for (const key of original.keys()) if (!desired.has(key)) merged.delete(key)
  for (const [key, name] of desired) if (original.get(key) !== name) merged.set(key, name)
  const favoriteAt = base.favoriteAt === local.favoriteAt ? remote.favoriteAt : local.favoriteAt
  const projects = merged.size ? [...merged.values()] : undefined
  if (favoriteAt === remote.favoriteAt && JSON.stringify(projects) === JSON.stringify(remote.projects)) return
  return { favoriteAt, projects }
}
