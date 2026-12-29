import { getDb, type QuotaRow, type UserRow } from '../db/index.js'
import { resolveLimits, type Account } from '../types.js'

// Asia/Shanghai 当地日期 YYYY-MM-DD。禁用 toISOString().slice(0,10)（UTC 凌晨错位）。
export function shanghaiDate(d = new Date()): string {
  const fmt = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
  })
  // zh-CN 格式 YYYY/MM/DD
  const s = fmt.format(d)
  return s.replace(/\//g, '-')
}

// 下一重置时间：北京时间次日 00:00 → 转 ISO。
export function nextResetAt(d = new Date()): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d)
  const y = Number(parts.find((p) => p.type === 'year')!.value)
  const m = Number(parts.find((p) => p.type === 'month')!.value) - 1
  const day = Number(parts.find((p) => p.type === 'day')!.value)
  // 次日 00:00 北京时间 = UTC 16:00 前一天（+8 时区）
  const tomorrow = new Date(Date.UTC(y, m, day + 1, -8, 0, 0))
  return tomorrow.toISOString()
}

function rowToAccount(row: UserRow): Account {
  return {
    id: row.id,
    type: 'network',
    nickname: row.nickname,
    email: row.email,
    plan: row.plan as Account['plan'],
    createdAt: row.created_at,
    boundAt: row.bound_at ?? undefined,
    avatar: row.avatar ?? undefined,
    paidPlanId: row.paid_plan_id ?? undefined,
    paidExpiresAt: row.paid_expires_at ?? undefined,
    trialEndsAt: row.trial_expires_at ?? undefined,
  }
}

export function getAccount(userId: string): Account | null {
  const db = getDb()
  const row = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as UserRow | undefined
  return row ? rowToAccount(row) : null
}

export function todayQuota(userId: string, date = shanghaiDate()): QuotaRow {
  const db = getDb()
  const existing = db.prepare(`SELECT * FROM quotas WHERE user_id = ? AND date = ?`).get(userId, date) as QuotaRow | undefined
  if (existing) return existing
  db.prepare(`INSERT OR IGNORE INTO quotas (user_id, date) VALUES (?, ?)`).run(userId, date)
  return { user_id: userId, date, llm_used: 0, stt_used_sec: 0, agg_used: 0 }
}

export function getQuotaForUser(userId: string) {
  const account = getAccount(userId)
  if (!account) throw new Error('user not found')
  const limits = resolveLimits(account)
  const q = todayQuota(userId)
  return {
    llmUsed: q.llm_used,
    llmLimit: limits.llmLimit,
    sttUsedSec: q.stt_used_sec,
    sttLimitSec: limits.sttLimitSec,
    aggUsed: q.agg_used,
    aggLimit: limits.aggLimit,
    resetAt: nextResetAt(),
  }
}

export type QuotaCharges = Partial<Record<'llm' | 'stt' | 'agg', number>>
export interface QuotaReservation {
  date: string
  /** Idempotent, bound to the original date; never creates rows for deleted users. */
  refund: () => void
}

// Atomically reserve all dimensions. The receipt, rather than the current date,
// owns any later refund (requests can finish after Beijing midnight).
export function reserveQuota(userId: string, charges: QuotaCharges): QuotaReservation | null {
  const llm = charges.llm ?? 0
  const stt = charges.stt ?? 0
  const agg = charges.agg ?? 0
  if (![llm, stt, agg].every((n) => Number.isSafeInteger(n) && n >= 0) || llm + stt + agg === 0) {
    throw new RangeError('Quota charges must be nonnegative safe integers with a positive total')
  }
  const db = getDb()
  const date = shanghaiDate()
  const tx = db.transaction(() => {
    const account = getAccount(userId)
    if (!account) throw new Error('user not found')
    const limits = resolveLimits(account)
    const q = todayQuota(userId, date)
    if ((limits.llmLimit >= 0 && q.llm_used + llm > limits.llmLimit)
      || (limits.sttLimitSec >= 0 && q.stt_used_sec + stt > limits.sttLimitSec)
      || (limits.aggLimit >= 0 && q.agg_used + agg > limits.aggLimit)) return false
    db.prepare(`UPDATE quotas SET llm_used = llm_used + ?, stt_used_sec = stt_used_sec + ?, agg_used = agg_used + ? WHERE user_id = ? AND date = ?`)
      .run(llm, stt, agg, userId, date)
    return true
  })
  if (!tx.immediate()) return null
  let refunded = false
  return { date, refund: () => {
    if (refunded) return
    db.prepare(`UPDATE quotas SET llm_used = MAX(0, llm_used - ?), stt_used_sec = MAX(0, stt_used_sec - ?), agg_used = MAX(0, agg_used - ?) WHERE user_id = ? AND date = ?`)
      .run(llm, stt, agg, userId, date)
    refunded = true
  } }
}
