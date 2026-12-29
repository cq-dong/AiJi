import { describe, it, expect, vi } from 'vitest'
import { SessionExpiredError, NotNetworkError, QuotaExhaustedError, type AuthPort, type QuotaPort, type PlanPort } from '@/ports'
describe('Slice B ports', () => {
  it('errors are throwable with correct name', () => {
    expect(() => { throw new SessionExpiredError() }).toThrow()
    expect(new NotNetworkError().name).toBe('NotNetworkError')
    expect(new QuotaExhaustedError().name).toBe('QuotaExhaustedError')
  })
  it('AuthPort shape compiles', () => {
    const m: AuthPort = {
      register: vi.fn<AuthPort['register']>(),
      login: vi.fn<AuthPort['login']>(),
      refresh: vi.fn<AuthPort['refresh']>(),
      changePassword: async () => {},
      deleteAccount: async () => {},
      logout: async () => {},
    }
    expect(typeof m.register).toBe('function')
    expect(typeof m.changePassword).toBe('function')
    expect(typeof m.deleteAccount).toBe('function')
  })
  it('QuotaPort/PlanPort shape', () => {
    const q: QuotaPort = { getQuota: vi.fn<QuotaPort['getQuota']>() }
    const p: PlanPort = {
      getPlans: async () => [],
      upgrade: vi.fn<PlanPort['upgrade']>(),
      redeem: vi.fn<PlanPort['redeem']>(),
    }
    expect(typeof q.getQuota).toBe('function')
    expect(typeof p.upgrade).toBe('function')
    expect(typeof p.redeem).toBe('function')
  })
})
