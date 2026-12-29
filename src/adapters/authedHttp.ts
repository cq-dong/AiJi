// Shared HTTP wrapper. Identity/refresh coordination lives in sessionRequest.
import { httpAuth } from '@/adapters/httpAuth'
import { requestWithSession } from './sessionRequest'

const BASE = import.meta.env.VITE_AIJI_BACKEND_BASE ?? ''

export function authedFetch(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  return requestWithSession({
    signal: init.signal, retry,
    refresh: (token) => httpAuth.refresh(token),
    request: (jwt) => {
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${jwt}`)
      return fetch(`${BASE}${path}`, { ...init, headers })
    },
  })
}
