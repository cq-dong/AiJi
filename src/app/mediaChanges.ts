import { getCurrentOwner, getOwnerRevision, onOwnerChange } from './currentOwner'

type MediaChange = { owner: string; ref: string } | undefined
const revisions = new Map<string, number>()
const listeners = new Set<(change: MediaChange) => void>()
const key = (owner: string, ref: string) => JSON.stringify([owner, ref])

export function mediaRevision(ref: string): string {
  return `${getOwnerRevision()}:${revisions.get(key(getCurrentOwner(), ref)) ?? 0}`
}
export function notifyMediaChanged(owner: string, ref: string): void {
  const id = key(owner, ref)
  revisions.set(id, (revisions.get(id) ?? 0) + 1)
  for (const listener of listeners) listener({ owner, ref })
}
export function subscribeMediaChanges(listener: (change: MediaChange) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
onOwnerChange(() => { for (const listener of listeners) listener(undefined) })
