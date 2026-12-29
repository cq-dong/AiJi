// 云端同步 HTTP 适配器：/api/sync/* 的 fetch 封装。
// 401 → di.auth.refresh 单飞重试一次 → 再 401 抛 SessionExpiredError（与 builtinLlm.chatFetch 同型）。
import { StorageFullError } from '@/ports'
import { di } from '@/app/di'
import { requestWithSession } from './sessionRequest'
import type { SyncChange } from '@/domain/sync'

const BASE = import.meta.env.VITE_AIJI_BACKEND_BASE ?? ''

// 统一 authed fetch：附带 JWT；401 时 refresh 重试一次；再 401 抛 SessionExpiredError。
function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return requestWithSession({
    signal: init.signal,
    refresh: (token) => di.auth.refresh(token),
    request: (jwt) => {
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${jwt}`)
      return fetch(`${BASE}${path}`, { ...init, headers })
    },
  })
}

async function checkOk(res: Response, ep: string): Promise<void> {
  if (res.ok) return
  const body = (await res.json().catch(() => null)) as { message?: string } | null
  throw new Error(body?.message ?? `${ep} HTTP ${res.status}`)
}

export async function pushChanges(
  changes: SyncChange[],
  signal?: AbortSignal,
): Promise<{ applied: number; rejected: { kind: string; id: string }[] }> {
  // Pre-validation servers accepted an arbitrary payload as the actual note.
  // Never send a conditional command to a server that might store it verbatim.
  const res = await authedFetch('/api/sync/push-guarded', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ changes }),
  })
  await checkOk(res, 'push')
  return (await res.json()) as { applied: number; rejected: { kind: string; id: string }[] }
}

export async function pullChanges(
  since: number,
  limit = 200,
  signal?: AbortSignal,
): Promise<{ changes: SyncChange[]; cursor: number; hasMore: boolean }> {
  const res = await authedFetch(`/api/sync/pull?since=${since}&limit=${limit}`, { signal })
  await checkOk(res, 'pull')
  return (await res.json()) as { changes: SyncChange[]; cursor: number; hasMore: boolean }
}

// PUT raw blob。403 → StorageFullError（引擎据此置 storageFull，UI 提示升级）。
export async function uploadMedia(ref: string, blob: Blob, signal?: AbortSignal): Promise<void> {
  const res = await authedFetch(`/api/sync/media/${encodeURIComponent(ref)}`, {
    method: 'PUT',
    signal,
    headers: { 'Content-Type': blob.type || 'application/octet-stream' },
    body: blob,
  })
  if (res.status === 403) throw new StorageFullError()
  await checkOk(res, 'media upload')
}

export async function downloadMedia(ref: string, signal?: AbortSignal): Promise<Blob | null> {
  const res = await authedFetch(`/api/sync/media/${encodeURIComponent(ref)}`, { signal })
  if (res.status === 404) return null
  await checkOk(res, 'media download')
  return res.blob()
}

export async function getSyncStatus(signal?: AbortSignal): Promise<{ usedBytes: number; limitBytes: number }> {
  const res = await authedFetch('/api/sync/status', { signal })
  await checkOk(res, 'status')
  return (await res.json()) as { usedBytes: number; limitBytes: number }
}
