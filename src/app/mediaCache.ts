// URLs are leased to consumers. Invalidated entries retire until their last
// consumer releases them; new reads never reuse another owner's pending load.
import { useSyncExternalStore } from 'react'
import { di } from '@/app/di'
import { getCurrentOwner, getOwnerRevision } from './currentOwner'
import { mediaRevision, notifyMediaChanged, subscribeMediaChanges } from './mediaChanges'

const CAP = 60
interface Cached {
  owner: string
  ref: string
  url: string
  mime: string
  refs: number
  lastUsed: number
  retired: boolean
}
export interface MediaUrlLease {
  url: string
  mime: string
  release: () => void
}
const cache = new Map<string, Cached>()
const inflight = new Map<string, Promise<Cached | null>>()
let clock = 0
const cacheKey = (ref: string) => JSON.stringify([getOwnerRevision(), getCurrentOwner(), ref, mediaRevision(ref)])

function retire(entry: Cached): void {
  entry.retired = true
  if (entry.refs === 0) URL.revokeObjectURL(entry.url)
}
function evict(protect?: string): void {
  const candidates = [...cache.entries()].filter(([key, entry]) => key !== protect && entry.refs === 0)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed)
  for (const [key, entry] of candidates) {
    if (cache.size <= CAP) break
    cache.delete(key)
    retire(entry)
  }
}
subscribeMediaChanges((change) => {
  for (const [key, entry] of cache) {
    if (!change || (entry.owner === change.owner && entry.ref === change.ref)) {
      cache.delete(key)
      retire(entry)
    }
  }
})

export function useMediaRevision(ref: string): string {
  return useSyncExternalStore(subscribeMediaChanges, () => mediaRevision(ref), () => '')
}
export function invalidateMediaUrl(ref: string): void {
  notifyMediaChanged(getCurrentOwner(), ref)
}

export async function acquireMediaUrl(ref: string): Promise<MediaUrlLease | null> {
  const key = cacheKey(ref)
  const version = mediaRevision(ref)
  const owner = getCurrentOwner()
  let entry = cache.get(key)
  if (!entry) {
    let pending = inflight.get(key)
    if (!pending) {
      pending = (async () => {
        const blob = await di.storage.getMedia(ref)
        if (!blob || cacheKey(ref) !== key || mediaRevision(ref) !== version) return null
        const loaded: Cached = { owner, ref, url: URL.createObjectURL(blob), mime: blob.type, refs: 0, lastUsed: ++clock, retired: false }
        cache.set(key, loaded)
        evict(key)
        return loaded
      })()
      inflight.set(key, pending)
      void pending.finally(() => { if (inflight.get(key) === pending) inflight.delete(key) }).catch(() => {})
    }
    const loaded = await pending
    if (!loaded || loaded.retired || cacheKey(ref) !== key || mediaRevision(ref) !== version) return null
    entry = loaded
  }
  entry.refs++
  entry.lastUsed = ++clock
  let released = false
  return { url: entry.url, mime: entry.mime, release: () => {
    if (released) return
    released = true
    entry.refs--
    if (entry.retired && entry.refs === 0) URL.revokeObjectURL(entry.url)
    evict()
  } }
}

/** @deprecated Consumers must release the lease they acquired, not a ref. */
export function releaseMediaUrl(ref: string): void {
  const entry = cache.get(cacheKey(ref))
  if (entry) entry.refs = Math.max(0, entry.refs - 1)
  evict()
}
