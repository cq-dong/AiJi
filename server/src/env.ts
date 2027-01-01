import 'dotenv/config'

function required(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`[env] 缺少必填环境变量: ${name}`)
  return v
}

function int(name: string, def: number): number {
  const v = process.env[name]
  if (!v) return def
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) ? n : def
}

const deepseekBase = process.env.DEEPSEEK_BASE ?? 'https://api.deepseek.com/v1'
const configuredModel = process.env.DEEPSEEK_MODEL?.trim()
const legacyFlash = ['deepseek-chat', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-v4.1-flash']
const official = /^https:\/\/api[.]deepseek[.]com(?:\/|$)/i.test(deepseekBase)

export const env = {
  jwtSecret: required('JWT_SECRET'),
  refreshSecret: required('REFRESH_SECRET'),
  deepseekKey: process.env.DEEPSEEK_KEY ?? '',
  deepseekBase,
  deepseekModel: !configuredModel || (official && legacyFlash.includes(configuredModel)) ? 'deepseek-flash' : configuredModel,
  dashscopeKey: process.env.DASHSCOPE_KEY ?? '',
  dashscopeBase: process.env.DASHSCOPE_BASE ?? 'https://dashscope.aliyuncs.com',
  dashscopeModel: process.env.DASHSCOPE_MODEL ?? 'paraformer-realtime-v2',
  // 整段会议识别独立启用，仅使用显式配置的服务地址。
  meetingWorkspaceEndpoint: process.env.MEETING_WORKSPACE_ENDPOINT?.trim() ?? '',
  meetingOssRegion: process.env.MEETING_OSS_REGION?.trim() ?? '',
  meetingOssBucket: process.env.MEETING_OSS_BUCKET?.trim() ?? '',
  meetingOssAccessKeyId: process.env.MEETING_OSS_ACCESS_KEY_ID?.trim() ?? '',
  meetingOssAccessKeySecret: process.env.MEETING_OSS_ACCESS_KEY_SECRET?.trim() ?? '',
  // 高德 web 服务 key（逆地理解码代理用）；不强制校验，缺省空串→路由返 503。
  gaodeKey: process.env.GAODE_KEY ?? '',
  corsOrigins: (process.env.CORS_ORIGINS ?? 'http://localhost:5173,https://localhost').split(',').map((s) => s.trim()).filter(Boolean),
  port: int('PORT', 8787),
  jwtTtl: int('JWT_TTL_SECONDS', 900),
  refreshTtl: int('REFRESH_TTL_SECONDS', 30 * 86400),
}

// 启动时强校验：JWT/refresh 密钥必须 ≥32 字节，否则 HS256 不安全。
if (env.jwtSecret.length < 32) throw new Error('[env] JWT_SECRET 必须 ≥32 字节')
if (env.refreshSecret.length < 32) throw new Error('[env] REFRESH_SECRET 必须 ≥32 字节')
