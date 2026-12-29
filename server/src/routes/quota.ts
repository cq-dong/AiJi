import { Hono } from 'hono'
import { errorJson, type AppEnv } from '../lib/http.js'
import { getAccount, getQuotaForUser } from '../lib/quota.js'

const quota = new Hono<AppEnv>()

// GET /api/quota — 返回今日用量 + 额度 + resetAt（北京时间次日 00:00 ISO）。
quota.get('/', (c) => {
  const userId = c.get('userId') as string
  if (!getAccount(userId)) return errorJson(c, 401, 'AUTH_401', '账号不存在或已注销')
  return c.json(getQuotaForUser(userId))
})

export default quota
