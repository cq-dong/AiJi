// HTTP QuotaPort 适配器：GET /api/quota。
import type { QuotaPort } from '@/ports'
import type { Quota } from '@/domain/quota'
import { authedFetch } from '@/adapters/authedHttp'

export const httpQuota: QuotaPort = {
  async getQuota() {
    // authedFetch：access token 过期时自动 refresh 重试，避免额度行因 401 永远 skeleton。
    const res = await authedFetch('/api/quota')
    if (!res.ok) {
      const t = await res.text().catch(() => '')
      throw new Error(`quota HTTP ${res.status}: ${t.slice(0, 120)}`)
    }
    return (await res.json()) as Quota
  },
}
