import { describe, it, expect } from 'vitest'
import {
  normalizeChatCompletionsUrl,
  deriveEmbeddingsUrl,
} from '@/adapters/llmUrl'

// 2026-12-08 内测反馈：BYOK 填 https://api.deepseek.com（服务商文档里的 base 地址）→
// 适配器原样 fetch → 网关鉴权通过后找不到路由 → HTTP 404 not_found_error。
// 规范化只在「能确定用户想要标准 chat 端点」时补路径，其余一律原样（不瞎猜）。

describe('normalizeChatCompletionsUrl', () => {
  it('裸域名 → 补 /v1/chat/completions（本次内测 bug 的形状）', () => {
    expect(normalizeChatCompletionsUrl('https://api.deepseek.com')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
  })

  it('裸域名带尾斜杠 / 前后空白 → 同样补全', () => {
    expect(normalizeChatCompletionsUrl('https://api.deepseek.com/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
    expect(normalizeChatCompletionsUrl('  https://api.deepseek.com  ')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
  })

  it('base …/v1 → 只补 /chat/completions（不重复加 /v1）', () => {
    expect(normalizeChatCompletionsUrl('https://api.deepseek.com/v1')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
    expect(normalizeChatCompletionsUrl('https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
  })

  it('端口保留（origin 不动）', () => {
    expect(normalizeChatCompletionsUrl('http://localhost:11434/v1')).toBe(
      'http://localhost:11434/v1/chat/completions',
    )
  })

  it('已是完整 chat completions → 原样（幂等）', () => {
    const full = 'https://api.deepseek.com/v1/chat/completions'
    expect(normalizeChatCompletionsUrl(full)).toBe(full)
    expect(normalizeChatCompletionsUrl(normalizeChatCompletionsUrl(full))).toBe(full)
  })

  it('幂等：base 地址补全后再规范化不变', () => {
    const once = normalizeChatCompletionsUrl('https://api.deepseek.com')
    expect(normalizeChatCompletionsUrl(once)).toBe(once)
  })

  it('非标准路径一律原样（不瞎猜）——这些是真实存在的 OpenAI 兼容端点形状', () => {
    const keep = [
      'https://dashscope.aliyuncs.com/compatible-mode/v1', // 通义 compatible-mode
      'https://api.moonshot.cn/v1/chat/completions', // 已完整
      'https://open.bigmodel.cn/api/paas/v4', // 智谱 v4
      'https://api.openai.com/v1/responses', // 非 chat 端点
      'https://gw.example.com/openai/v1', // 网关前缀
      'https://gw.example.com/proxy/deepseek', // 自建反代
      'https://api.deepseek.com/chat/completions', // 无 /v1 的完整路径
    ]
    for (const u of keep) expect(normalizeChatCompletionsUrl(u)).toBe(u)
  })

  it('带 query / hash → 原样（无法安全判断意图，补路径可能破坏签名参数）', () => {
    expect(normalizeChatCompletionsUrl('https://x.example.com/v1?api-version=2024')).toBe(
      'https://x.example.com/v1?api-version=2024',
    )
    expect(normalizeChatCompletionsUrl('https://x.example.com#frag')).toBe('https://x.example.com#frag')
  })

  it('非 http(s) / 空串 / 相对路径 / 非法 URL → 原样', () => {
    expect(normalizeChatCompletionsUrl('')).toBe('')
    expect(normalizeChatCompletionsUrl('   ')).toBe('   ')
    expect(normalizeChatCompletionsUrl('/v1/chat/completions')).toBe('/v1/chat/completions')
    expect(normalizeChatCompletionsUrl('api.deepseek.com')).toBe('api.deepseek.com')
    expect(normalizeChatCompletionsUrl('wss://example.com/v1')).toBe('wss://example.com/v1')
    expect(normalizeChatCompletionsUrl('https://')).toBe('https://')
  })

  it('大小写 scheme 归一后仍可补全', () => {
    expect(normalizeChatCompletionsUrl('HTTPS://api.deepseek.com')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    )
  })
})

describe('normalizeChatCompletionsUrl — userinfo 守护', () => {
  it('含 userinfo → 原样（不静默剥离凭据）', () => {
    expect(normalizeChatCompletionsUrl('https://u:p@api.x.com/v1')).toBe('https://u:p@api.x.com/v1')
    expect(normalizeChatCompletionsUrl('https://u@api.x.com')).toBe('https://u@api.x.com')
  })
})

describe('deriveEmbeddingsUrl', () => {
  it('完整 chat completions → /embeddings（既有行为不变）', () => {
    expect(deriveEmbeddingsUrl('https://api.deepseek.com/v1/chat/completions')).toBe(
      'https://api.deepseek.com/v1/embeddings',
    )
  })

  it('base 地址也能派生（修复：这类用户语义召回曾静默失效）', () => {
    expect(deriveEmbeddingsUrl('https://api.deepseek.com')).toBe('https://api.deepseek.com/v1/embeddings')
    expect(deriveEmbeddingsUrl('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1/embeddings')
  })

  it('尾斜杠 + 空白容错', () => {
    expect(deriveEmbeddingsUrl('https://api.deepseek.com/v1/chat/completions/')).toBe(
      'https://api.deepseek.com/v1/embeddings',
    )
  })

  it('非标准端点 → null（不瞎猜路径，调用方静默降级）', () => {
    expect(deriveEmbeddingsUrl('https://custom.example.com/some/other/path')).toBeNull()
    expect(deriveEmbeddingsUrl('https://dashscope.aliyuncs.com/compatible-mode/v1')).toBeNull()
    expect(deriveEmbeddingsUrl('')).toBeNull()
  })

  it('带 query / hash → null（不改写参数值里的 /chat/completions）', () => {
    expect(deriveEmbeddingsUrl('https://gw.com/v1?target=/chat/completions')).toBeNull()
    expect(deriveEmbeddingsUrl('https://gw.com/v1#/chat/completions')).toBeNull()
  })
})
