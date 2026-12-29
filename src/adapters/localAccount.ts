import type { Account } from '@/domain/account'
import { getIdentity, setIdentityAccount } from '@/app/authIdentity'

// Compatibility facade. Account and session now share one atomic envelope.

export const localAccount = {
  get(): Account | null {
    return getIdentity().account
  },
  set(a: Account): void {
    setIdentityAccount(a)
  },
  clear(): void {
    setIdentityAccount(null)
  },
}
