import { describe, expect, it } from 'vitest'
import { resolveDurationDays } from './plan.js'

describe('resolveDurationDays', () => {
  it('falls back to tier defaults when duration is absent', () => {
    expect(resolveDurationDays('monthly')).toBe(30)
    expect(resolveDurationDays('yearly')).toBe(365)
    expect(resolveDurationDays('monthly', null)).toBe(30)
    expect(resolveDurationDays('yearly', null)).toBe(365)
  })

  it('uses redeem-code duration override (e.g. two-month = 60)', () => {
    expect(resolveDurationDays('monthly', 60)).toBe(60)
    expect(resolveDurationDays('yearly', 90)).toBe(90)
  })

  it('floors fractional days', () => {
    expect(resolveDurationDays('monthly', 60.9)).toBe(60)
  })

  it('rejects invalid plans and falls back on invalid durations', () => {
    expect(resolveDurationDays('free')).toBeNull()
    expect(resolveDurationDays('monthly', 0)).toBe(30)
    expect(resolveDurationDays('monthly', -5)).toBe(30)
    expect(resolveDurationDays('monthly', Number.NaN)).toBe(30)
  })
})
