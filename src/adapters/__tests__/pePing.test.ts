import { describe, it, expect, beforeEach, vi } from 'vitest'
import { openAiCompatLlm, classifyNotFound } from '@/adapters/openAiCompatLlm'

// 2026-12-08 内测反馈：BYOK 填 https://api.deepseek.com（服务商文档 base 地址）→
// 适配器原样 fetch → 网关鉴权通过后 404 not_found_error（key 有效、模型有效，唯路径不存在）。
// 本文件锁住修复后的行为：
//   ① base 地址（裸域名 / …/v1）自动补成 /v1/chat/completions；
//   ② 规范化改写过且仍 404 → 回退用户原填地址（绝不弄坏原本能用的非标地址）；
//   ③ 非 404（401/400/5xx）不回退——避免无效 key 用户每次调用翻倍请求；
//   ④ ping 回传 HTTP status + cause，UI 据此给可读建议（404 两种病因由 classifyNotFound 判定）；
//   ⑤ 主模型密钥用于全部连通测试，历史视觉密钥不再参与。
//   ⑥ classifyNotFound 直接单测——尤其「路由 404 文案含 model 字样也必须回退」这条回归锁
//      （宽匹配 message 会误判成模型问题而跳过回退，弄坏原本能用的非标地址）。
// respondSeq（按序返回不同响应）用于表达「回退成功」——恒定 status 的 mock 表达不了该分支。

const fixtures = vi.hoisted(() => ({
  settings: {
    llmUrl: 'https://api.deepseek.com/v1/chat/completions',
    llmModel: 'deepseek-v4-flash',
  },
  secrets: {} as Record<string, string | undefined>,
}))

vi.mock('@/app/di', () => ({
  di: {
    storage: { getSettings: vi.fn(async () => fixtures.settings) },
    secrets: { get: vi.fn(async (k: string) => fixtures.secrets[k]) },
  },
}))

const fetchCalls = (): { url: string; init: RequestInit }[] =>
  (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => ({
    url: String(c[0]),
    init: c[1] as RequestInit,
  }))

const respond = (status: number, body = '') => {
  globalThis.fetch = vi.fn(async () =>
    new Response(body, { status, headers: { 'Content-Type': 'application/json' } }),
  ) as never
}

// 按序返回不同响应（第一次 404 / 第二次 200 之类）——回退**成功**分支只能这样表达。
const respondSeq = (...steps: [number, string][]) => {
  let i = 0
  globalThis.fetch = vi.fn(async () => {
    const [status, body] = steps[Math.min(i, steps.length - 1)]
    i += 1
    return new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
  }) as never
}

beforeEach(() => {
  vi.clearAllMocks()
  fixtures.settings = {
    llmUrl: 'https://api.deepseek.com/v1/chat/completions',
    llmModel: 'deepseek-v4-flash',
  }
  fixtures.secrets = { 'llm:key': 'sk-llm', 'vlm:key': 'sk-vlm' }
})

describe('openAiCompatLlm.ping — base 地址自动补全（内测 bug 修复）', () => {
  it('裸域名 → 请求打到 /v1/chat/completions（内测用户的原样输入）', async () => {
    respond(200)
    const r = await openAiCompatLlm.ping({ url: 'https://api.deepseek.com' })
    expect(r.ok).toBe(true)
    expect(fetchCalls()).toHaveLength(1)
    expect(fetchCalls()[0].url).toBe('https://api.deepseek.com/v1/chat/completions')
  })

  it('base …/v1 → 只补 /chat/completions', async () => {
    respond(200)
    await openAiCompatLlm.ping({ url: 'https://api.deepseek.com/v1' })
    expect(fetchCalls()[0].url).toBe('https://api.deepseek.com/v1/chat/completions')
  })

  it('完整 URL → 原样（既有行为零变化）', async () => {
    respond(200)
    await openAiCompatLlm.ping({ url: 'https://api.deepseek.com/v1/chat/completions' })
    expect(fetchCalls()[0].url).toBe('https://api.deepseek.com/v1/chat/completions')
  })

  it('非标准路径 → 原样（不瞎猜）', async () => {
    respond(200)
    await openAiCompatLlm.ping({ url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })
    expect(fetchCalls()[0].url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1')
  })

  it('已落库 settings 是裸域名（老用户没再点保存）→ 省略 opts 也自愈', async () => {
    fixtures.settings.llmUrl = 'https://api.deepseek.com'
    respond(200)
    const r = await openAiCompatLlm.ping()
    expect(r.ok).toBe(true)
    expect(fetchCalls()[0].url).toBe('https://api.deepseek.com/v1/chat/completions')
  })
})

describe('openAiCompatLlm.ping — 404 回退（不比改动前更差）', () => {
  it('★ 回退成功：规范化 404 → 原填地址 200 → ok:true（核心安全属性）', async () => {
    respondSeq([404, '{"error":{"message":"Not Found"}}'], [200, '{"choices":[{"message":{"content":"P"}}]}'])
    const r = await openAiCompatLlm.ping({ url: 'https://gw.example.com' })
    const calls = fetchCalls()
    expect(calls).toHaveLength(2)
    expect(calls[0].url).toBe('https://gw.example.com/v1/chat/completions') // 规范化
    expect(calls[1].url).toBe('https://gw.example.com') // 回退原填
    expect(r.ok).toBe(true)
    expect(r.status).toBeUndefined()
    expect(r.error).toBeUndefined()
  })

  it('★ 回退成功时直接返回回退响应（未被首次 drain 影响）', async () => {
    respondSeq([404, 'Not Found'], [200, '{"choices":[{"message":{"content":"P"}}]}'])
    const r = await openAiCompatLlm.ping({ url: 'https://gw.example.com' })
    expect(r.ok).toBe(true)
  })

  it('★ model_not_found（Aliyun 实测 404）→ 不回退，cause=model 供 UI 区分', async () => {
    respond(404, '{"error":{"message":"Model not exist.","type":"invalid_request_error","code":"model_not_found"}}')
    const r = await openAiCompatLlm.ping({ url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'nope' })
    expect(fetchCalls()).toHaveLength(1)
    expect(r.status).toBe(404)
    expect(r.cause).toBe('model')
    expect(r.error).toContain('Model not exist')
  })

  it('★ 网关路由 404（文案含 model 字样）→ 必须回退，cause=route（不误判成模型问题）', async () => {
    respondSeq([404, '{"error":{"message":"path /v1/models not found","type":"not_found_error"}}'], [200, '{}'])
    const r = await openAiCompatLlm.ping({ url: 'https://gw.example.com' })
    expect(fetchCalls()).toHaveLength(2) // 回退未被跳过
    expect(r.ok).toBe(true)
  })

  it('★ 两次都 404 → 返回首次响应（保留真实病因，不被回退的路由 404 掩盖）', async () => {
    respondSeq(
      [404, '{"error":{"message":"real cause","code":"something"}}'],
      [404, '{"error":{"message":"route not found"}}'],
    )
    const r = await openAiCompatLlm.ping({ url: 'https://gw.example.com' })
    expect(fetchCalls()).toHaveLength(2)
    expect(r.error).toContain('real cause')
    expect(r.error).not.toContain('route not found')
  })

  it('规范化后 404 → 回退原填地址再试一次', async () => {
    respond(404, '{"error":{"message":"Not Found"}}')
    const r = await openAiCompatLlm.ping({ url: 'https://api.deepseek.com' })
    const calls = fetchCalls()
    expect(calls).toHaveLength(2)
    expect(calls[0].url).toBe('https://api.deepseek.com/v1/chat/completions')
    expect(calls[1].url).toBe('https://api.deepseek.com') // 原填地址
    expect(r.ok).toBe(false)
    expect(r.status).toBe(404)
  })

  it('非 404（401 key 错）→ 不回退，只发一次', async () => {
    respond(401, '{"error":{"message":"Authentication Fails"}}')
    const r = await openAiCompatLlm.ping({ url: 'https://api.deepseek.com' })
    expect(fetchCalls()).toHaveLength(1)
    expect(r.status).toBe(401)
  })

  it('非 404（400 模型名错）→ 不回退，只发一次', async () => {
    respond(400, '{"error":{"message":"The supported API model names are ..."}}')
    const r = await openAiCompatLlm.ping({ url: 'https://api.deepseek.com', model: 'gpt-4o' })
    expect(fetchCalls()).toHaveLength(1)
    expect(r.status).toBe(400)
  })

  it('地址未被规范化时 404 → 不回退（没有可回退的原地址）', async () => {
    respond(404, 'Not Found')
    await openAiCompatLlm.ping({ url: 'https://gw.example.com/openai/v1' })
    expect(fetchCalls()).toHaveLength(1)
  })
})

describe('openAiCompatLlm.ping — 可读错误 + status', () => {
  it('error 取上游 error.message（不再甩一坨 JSON）', async () => {
    respond(404, '{"error":{"message":"Not Found (request_id: e6bd2308)","type":"not_found_error"}}')
    const r = await openAiCompatLlm.ping({ url: 'https://api.deepseek.com' })
    expect(r.error).toBe('HTTP 404: Not Found (request_id: e6bd2308)')
    expect(r.error).not.toContain('"error"')
  })

  it('非 JSON 正文（HTML 错误页）→ 回落原文，不抛', async () => {
    respond(502, '<html>Bad Gateway</html>')
    const r = await openAiCompatLlm.ping()
    expect(r.ok).toBe(false)
    expect(r.status).toBe(502)
    expect(r.error).toContain('Bad Gateway')
  })

  it('空正文 → 只有 HTTP 前缀，不抛', async () => {
    respond(500, '')
    const r = await openAiCompatLlm.ping()
    expect(r.status).toBe(500)
    expect(r.error).toBe('HTTP 500: ')
  })

  it('缺 key / url → 既有行为不变', async () => {
    fixtures.secrets = {}
    globalThis.fetch = vi.fn() as never
    await expect(openAiCompatLlm.ping()).resolves.toEqual({ ok: false, error: 'url/key 缺失' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fetch 抛错（断网）→ ok:false 且无 status', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('network down') }) as never
    const r = await openAiCompatLlm.ping()
    expect(r.ok).toBe(false)
    expect(r.status).toBeUndefined()
    expect(r.error).toContain('network down')
  })
})

describe('classifyNotFound（404 病因唯一判定源）', () => {
  it('结构化 error.code 判为模型问题', () => {
    expect(classifyNotFound('{"error":{"code":"model_not_found"}}')).toBe('model')
    expect(classifyNotFound('{"error":{"code":"model_not_exist"}}')).toBe('model')
    expect(classifyNotFound('{"error":{"code":"MODEL_NOT_FOUND"}}')).toBe('model')
    // Aliyun 实测形状
    expect(classifyNotFound('{"error":{"message":"Model not exist.","type":"invalid_request_error","code":"model_not_found"}}')).toBe('model')
  })

  it('★ 路由 404 一律判为 route——message/type 自由文本不参与判定（防误判跳过回退）', () => {
    // 这些是网关/反代常见的路由 404 文案，提到 model 很寻常。若宽匹配 message 会误判成
    // 模型问题而跳过回退，弄坏「原本能用的非标地址」这道安全网。
    expect(classifyNotFound('{"error":{"message":"path /v1/models not found","type":"not_found_error"}}')).toBe('route')
    expect(classifyNotFound('{"error":{"message":"model endpoint not found"}}')).toBe('route')
    expect(classifyNotFound('{"error":{"type":"model_not_found","message":"Not Found"}}')).toBe('route')
    expect(classifyNotFound('{"error":{"message":"The model `nope` does not exist"}}')).toBe('route')
  })

  it('DeepSeek 实测路由 404 / 空 body / HTML 错误页 / 非 JSON → route', () => {
    expect(classifyNotFound('{"error":{"message":"Not Found (request_id: x)","type":"not_found_error"}}')).toBe('route')
    expect(classifyNotFound('')).toBe('route')
    expect(classifyNotFound('   ')).toBe('route')
    expect(classifyNotFound('<html>404 Not Found</html>')).toBe('route')
    expect(classifyNotFound('not json at all')).toBe('route')
  })

  it('code 非字符串 / 缺 error 包装 / 其他 code → route（不瞎猜）', () => {
    expect(classifyNotFound('{"error":{"code":404}}')).toBe('route')
    expect(classifyNotFound('{"code":"model_not_found"}')).toBe('route') // 顶层 code 不认，只认 error.code
    expect(classifyNotFound('{"error":{"code":"not_found_error"}}')).toBe('route')
    expect(classifyNotFound('null')).toBe('route')
  })
})

describe('openAiCompatLlm.ping — key 回落', () => {
  it('key 传值 → 用传入值（测未保存的新 key）', async () => {
    respond(200)
    await openAiCompatLlm.ping({ url: 'https://x.example/v1', key: 'sk-typed' })
    expect((fetchCalls()[0].init.headers as Record<string, string>).Authorization).toBe('Bearer sk-typed')
  })

  it('key 留空 → 回落 llm:key（既有行为）', async () => {
    respond(200)
    await openAiCompatLlm.ping({ url: 'https://x.example/v1' })
    expect((fetchCalls()[0].init.headers as Record<string, string>).Authorization).toBe('Bearer sk-llm')
  })

  it('仅有旧视觉密钥时不把它发往统一模型端点', async () => {
    respond(200)
    fixtures.secrets = { 'vlm:key': 'sk-old' }
    const res = await openAiCompatLlm.ping({ url: 'https://x.example/v1' })
    expect(res.ok).toBe(false)
    expect(fetchCalls()).toHaveLength(0)
  })
})
