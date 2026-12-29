// BYOK chat completions URL 规范化（2026-12-08，内测反馈：填 https://api.deepseek.com 报 404）。
//
// 背景：适配器对 llmUrl 原样 fetch、不补路径。多数 OpenAI 兼容服务的文档给的是 base 地址
// （…/v1 或裸域名），用户照填 → 网关鉴权通过后找不到路由 → HTTP 404 not_found_error。
// 本模块只在**能确定**用户想要标准 chat 端点时补路径，其余一律原样返回（不瞎猜）。
//
// 铁律（改动前先读）：
//  1. 幂等：normalize(normalize(x)) === normalize(x)。
//  2. 只补「空路径」或「恰为 /v1」两种形状；其他任何路径（/chat/completions、/openai/v1、
//     /api/paas/v4、/compatible-mode/v1、自定义网关…）全部原样返回。
//  3. 不动 scheme / host / port / query / hash——非 http(s)、含 query 或 hash 的输入原样返回
//     （带 query 的地址无法安全判断意图，且补路径可能破坏签名参数）。
//  4. 非 URL（空串、相对路径、随便写的字样）原样返回，交给上层按「未配置 / 404」处理。

const CHAT_SUFFIX = '/chat/completions'

/** 尾部空白 + 末尾斜杠归一（仅用于判定，输出会重新拼）。 */
function trimTrailing(input: string): string {
  return input.trim().replace(/\/+$/, '')
}

/**
 * 把用户填的 base 地址补成完整 chat completions URL；无法确定意图时原样返回。
 *
 *   https://api.deepseek.com              → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/             → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/v1           → https://api.deepseek.com/v1/chat/completions
 *   https://api.deepseek.com/v1/          → https://api.deepseek.com/v1/chat/completions
 *   https://x.com/v1/chat/completions     → 原样
 *   https://x.com/openai/v1               → 原样（不瞎猜）
 *   https://x.com/api/paas/v4             → 原样（不瞎猜）
 *   https://x.com/v1?k=1                  → 原样（带 query 不动）
 */
export function normalizeChatCompletionsUrl(input: string): string {
  const raw = input.trim()
  if (!raw) return input
  // 只认绝对 http(s) 地址；其余（相对路径 / 非 http 协议）不碰。
  if (!/^https?:\/\//i.test(raw)) return input
  // query / hash 存在即罢手——无法安全判断意图，补路径还可能破坏签名参数。
  if (raw.includes('?') || raw.includes('#')) return input

  const bare = trimTrailing(raw)
  let url: URL
  try {
    url = new URL(bare)
  } catch {
    return input
  }
  // 含 userinfo（https://u:p@host）→ 原样。浏览器 fetch 会对带 credentials 的 URL 抛
  // TypeError（Node/undici 则接受，取决于运行时）；无论哪种，都不该静默剥离用户凭据
  // （origin+pathname 会丢掉 u:p）。
  if (url.username || url.password) return input
  const path = url.pathname.replace(/\/+$/, '')
  // 裸域名的 pathname 是 '/'，去尾斜杠后为 ''；二者都算「空路径」。
  if (path === '' || path === '/v1') {
    // 空路径补 /v1/chat/completions；已是 /v1 只补 /chat/completions（不重复加 /v1）。
    url.pathname = path === '' ? `/v1${CHAT_SUFFIX}` : `${path}${CHAT_SUFFIX}`
    // new URL().toString() 会补回末尾斜杠等无关差异；这里只取 origin + pathname，
    // 保证输出形态可预期（不含默认端口归一化以外的任何改写）。
    return `${url.origin}${url.pathname}`
  }
  return input
}

/**
 * embeddings 端点派生：…/chat/completions → …/embeddings。
 * 规范化后仍非 /chat/completions 结尾（非标准端点）→ null，调用方静默降级（不瞎猜路径）。
 * 带 query / hash → null：否则下面的尾部正则会改写**参数值**里的 /chat/completions
 * （如 ?target=/chat/completions → ?target=/embeddings），发出被篡改的 URL。
 */
export function deriveEmbeddingsUrl(chatCompletionsUrl: string): string | null {
  const normalized = normalizeChatCompletionsUrl(chatCompletionsUrl)
  if (normalized.includes('?') || normalized.includes('#')) return null
  const out = normalized.replace(/\/chat\/completions\/*\s*$/, '/embeddings')
  return out === normalized ? null : out
}
