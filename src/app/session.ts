import type { AuthSession } from '@/domain/account'
import { getIdentity, replaceSession } from './authIdentity'

export const localSession = {
  get(): AuthSession | null {
    return getIdentity().session
  },
  set(s: AuthSession): void {
    replaceSession(s)
  },
  clear(): void {
    replaceSession(null)
  },
}
