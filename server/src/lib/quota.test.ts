import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('../db/index.js', () => ({ getDb }))
import { reserveQuota, todayQuota } from './quota.js'

let db: Database.Database
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime('2026-11-14T15:59:59.000Z')
  db = new Database(':memory:')
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, nickname TEXT, plan TEXT, created_at TEXT);
    INSERT INTO users VALUES ('u1', 'test@example.invalid', 'test', 'free', '2026-01-01');
    CREATE TABLE quotas (user_id TEXT, date TEXT, llm_used INTEGER DEFAULT 0,
      stt_used_sec INTEGER DEFAULT 0, agg_used INTEGER DEFAULT 0, PRIMARY KEY(user_id,date));
  `)
  getDb.mockReturnValue(db)
})
afterEach(() => { db.close(); vi.useRealTimers() })

describe('quota reservation and refunds', () => {
  it('refunds the original Beijing date after midnight without changing the new day', () => {
    const previous = reserveQuota('u1', { llm: 1, agg: 1 })!
    vi.setSystemTime('2026-11-14T16:00:01.000Z')
    reserveQuota('u1', { llm: 3 })
    previous.refund()
    const rows = db.prepare('SELECT * FROM quotas ORDER BY date').all()
    expect(rows).toEqual([
      { user_id: 'u1', date: '2026-11-14', llm_used: 0, agg_used: 0, stt_used_sec: 0 },
      { user_id: 'u1', date: '2026-11-15', llm_used: 3, agg_used: 0, stt_used_sec: 0 },
    ])
  })

  it('makes refunds idempotent without refunding another request', () => {
    const first = reserveQuota('u1', { llm: 1 })!
    reserveQuota('u1', { llm: 1 })
    first.refund()
    first.refund()
    expect(todayQuota('u1').llm_used).toBe(1)
  })

  it('reserves aggregate and LLM quotas together or charges neither', () => {
    reserveQuota('u1', { agg: 5 })
    expect(reserveQuota('u1', { llm: 1, agg: 1 })).toBeNull()
    expect(todayQuota('u1')).toMatchObject({ llm_used: 0, agg_used: 5 })
  })

  it('does not create a quota row when a deleted account is refunded', () => {
    const receipt = reserveQuota('u1', { stt: 12 })!
    db.exec('DELETE FROM users; DELETE FROM quotas;')
    receipt.refund()
    expect(db.prepare('SELECT * FROM quotas').all()).toEqual([])
  })

  it('does not let a refund make stored counters negative', () => {
    const receipt = reserveQuota('u1', { stt: 10 })!
    db.exec('UPDATE quotas SET stt_used_sec=3')
    receipt.refund()
    expect(todayQuota('u1').stt_used_sec).toBe(0)
  })

  it.each([-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1])('rejects invalid charge %s before touching counters', (amount) => {
    expect(() => reserveQuota('u1', { llm: amount })).toThrow()
    expect(db.prepare('SELECT * FROM quotas').all()).toEqual([])
  })

  it('admits only the available capacity for a burst of competing calls', async () => {
    const results = await Promise.all(Array.from({ length: 25 }, async () => reserveQuota('u1', { llm: 1 })))
    expect(results.filter(Boolean)).toHaveLength(20)
    expect(todayQuota('u1').llm_used).toBe(20)
  })
})
