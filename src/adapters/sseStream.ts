// SSE 流式基础设施（2026-09-28 问 AI 流式输出）。BYOK（openAiCompatLlm）/ builtin 两条链路共用：
// - iterateSse：fetch ReadableStream → SSE data 载荷异步迭代。跨 chunk 边界安全
//   （TextDecoder stream 模式 + 行缓冲），`data: ` 行、`\n\n`/`\r\n\r\n` 分帧、
//   `[DONE]` 终止、keep-alive 注释行（`: ping`）与空帧跳过。
// - readChatStream：分发原始增量，区分显式结束、截断和传输层 EOF。
// - 预览和断流恢复共用顶层字段扫描，避免把半截封包当成散文。
import type { ChatAnswer } from '@/domain/types'
import type { ChatStreamEvent } from '@/ports'

// 处理一个完整帧（不含分帧空行）：抽 data 行按 SSE 规范以 \n 拼接；注释行/其他字段行忽略。
// 帧无 data → null（跳过）；[DONE] 由调用方判定终止。
function framePayload(frame: string): string | null {
  const lines = frame.split(/\r?\n/)
  const datas: string[] = []
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue // 空行 / keep-alive 注释
    if (!line.startsWith('data:')) continue // event:/id:/retry: 等字段忽略
    // SSE 规范：data: 后至多剥一个前导空格
    datas.push(line.slice(5).replace(/^ /, ''))
  }
  if (datas.length === 0) return null
  const joined = datas.join('\n')
  // 空 data 帧（`data:` 裸行）视同 keep-alive 跳过——LLM 流里无信息量。
  return joined === '' ? null : joined
}

export async function* iterateSse(body: ReadableStream<Uint8Array>, onDone?: () => void): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { done: streamDone, value } = await reader.read()
      if (streamDone) break
      buf += decoder.decode(value, { stream: true })
      // 分帧：空行（\n\n / \r\n\r\n / \n\r\n 混合兼容）。逐帧弹出，残余留 buf 等下一 chunk。
      for (;;) {
        const m = buf.match(/\r?\n\r?\n/)
        if (!m || m.index === undefined) break
        const frame = buf.slice(0, m.index)
        buf = buf.slice(m.index + m[0].length)
        const payload = framePayload(frame)
        if (payload === null) continue
        // m3: [DONE] 容忍尾随空白/\r——代理可能产出 `data: [DONE] `（trim 只用于判定，不动产出帧）。
        if (payload.trim() === '[DONE]') {
          onDone?.()
          return
        }
        yield payload
      }
    }
    // 流末残余：无分帧空行的尾巴帧宽容产出（代理截尾常见）；[DONE] 后不再产出。
    const tail = framePayload(buf + decoder.decode())
    if (tail?.trim() === '[DONE]') onDone?.()
    else if (tail !== null) yield tail
  } finally {
    // m4: 消费方提前退出（break/abort）时除 releaseLock 外必须 cancel——否则底层
    // fetch 流继续后台下载，浪费流量且连接占用不释放。正常结束时 cancel 为 no-op。
    try {
      await reader.cancel()
    } catch {
      // 已关闭/已锁定异常忽略——best-effort 释放
    }
    reader.releaseLock()
  }
}

interface ChatChoice {
  finish_reason?: unknown
  delta?: { reasoning_content?: unknown; content?: unknown }
}

export async function readChatStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: ChatStreamEvent) => void,
  check?: () => void,
): Promise<{ raw: string; incomplete: boolean }> {
  let raw = ''
  let ended = false
  let interrupted = false
  const frames = iterateSse(body, () => { ended = true })
  try {
    for await (const payload of frames) {
      check?.()
      let choice: ChatChoice | undefined
      try {
        choice = JSON.parse(payload)?.choices?.[0]
      } catch {
        continue // 忽略代理噪声，坏帧本身不能算作结束标志
      }
      const reason = choice?.finish_reason
      if (reason === 'stop') ended = true
      // length / content_filter 等即使后面跟着 [DONE] 也不能升级为完整答案。
      else if (typeof reason === 'string' && reason.trim()) interrupted = true
      const delta = choice?.delta
      if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) {
        onEvent({ type: 'reasoning', delta: delta.reasoning_content })
      }
      if (typeof delta?.content === 'string' && delta.content) {
        raw += delta.content
        onEvent({ type: 'content', delta: delta.content })
      }
    }
  } catch (error) {
    if (!raw.trim()) throw error
    interrupted = true
  }
  check?.()
  return { raw, incomplete: interrupted || !ended }
}

// null 表示散文。围栏、字段名尚未到齐时保守等待，未知的首字段也可能是元数据。
const answerKeys = ['answer', 'citedEntryIds', 'followUps']
function envelopeSource(raw: string): string | null {
  // Some providers prefix the envelope with a short label. A regular
  // paragraph or code example mentioning JSON is still user-visible text.
  const head = raw.trimStart().replace(
    /^(?:(?:以下是|这是|下面是)?(?:最终|返回)?(?:答案|回答|结果|回复|输出|JSON(?:格式)?(?:结果|回答)?)|(?:here(?:'s| is) (?:the )?)?(?:final )?(?:answer|result|response|output|json(?: response)?))\s*[:：]\s*(?=[{`"])/i,
    '',
  )
  if (/^`{1,3}$|^```j(?:s(?:o(?:n)?)?)?$/i.test(head)) return ''
  let body = head.replace(/^```(?:json)?\s*/i, '')
  // 有些兼容端点会把整个对象又编码成字符串，或只留下转义后的对象内容。
  // 仅在对象前缀明确时解一层，普通散文中的反斜杠保持原样。
  if (/^"\s*(?:\{|$)/.test(body)) {
    body = decodePartialString(body.slice(1, stringEnd(body, 0))).trimStart()
  } else if (/^\{\s*\\/.test(body)) {
    body = decodePartialString(body)
  }
  if (!body) return ''
  if (!body.startsWith('{')) return null
  const first = body.slice(1).trim()
  // 兼容 {answer: "..."}，保留 {有点想法}、{x 等非封包文本。
  if (!/^["'}]/.test(first) && !/^\w+\s*:/.test(first) &&
      !answerKeys.some(key => key.startsWith(first))) return null
  return body
}

// 忽略转义引号，找第一个真正的字符串结束位置。未闭合时返回输入长度。
function stringEnd(source: string, start: number): number {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') i++
    else if (source[i] === source[start]) return i
  }
  return source.length
}

// 只解码已到齐的转义，保留未知转义的字面值；等待下一帧补齐 Unicode 代理对。
function decodePartialString(source: string): string {
  const escapes: Record<string, string> = {
    n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/',
  }
  const text = source.replace(/\\(?:u[\da-fA-F]{4}|u[\da-fA-F]{0,3}$|[\s\S]|$)/g, token => {
    if (token.startsWith('\\u')) return token.length < 6 ? '' : String.fromCharCode(parseInt(token.slice(2), 16))
    return token.length === 1 ? '' : escapes[token[1]] ?? token
  })
  return text.replace(/[\uD800-\uDBFF]$/, '')
}

// 跳过一个值中的字符串和嵌套容器，仅在最外层逗号或右括号处停下。
function valueEnd(source: string, start: number): number {
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const c = source[i]
    if (c === '"' || c === "'") i = stringEnd(source, i)
    else if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') {
      if (!depth) return i
      depth--
    } else if (c === ',' && !depth) return i
  }
  return source.length
}

// 只认顶层字段。不能用搜索 "answer" 或 citedEntryIds 的方式确定正文起止位置，
// 它们也可能在嵌套对象、追问或正文中的转义字符串里出现。
function partialEnvelope(source: string): ChatAnswer {
  const result: ChatAnswer = { answer: '', citedEntryIds: [] }
  const keyRe = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\w+))\s*:\s*/y
  keyRe.lastIndex = 1
  for (;;) {
    const match = keyRe.exec(source)
    if (!match) break
    const key = decodePartialString(match[1] ?? match[2] ?? match[3])
    const start = keyRe.lastIndex
    if (key === 'answer' && (source[start] === '"' || source[start] === "'")) {
      result.answer = decodePartialString(source.slice(start + 1, stringEnd(source, start)))
    }
    const end = valueEnd(source, start)
    if (key === 'citedEntryIds' && source[start] === '[') {
      try {
        const ids: unknown = JSON.parse(source.slice(start, end))
        if (Array.isArray(ids)) result.citedEntryIds = ids.filter((id): id is string => typeof id === 'string')
      } catch { /* 未闭合的数组不作为引用依据 */ }
    }
    if (source[end] !== ',') break
    keyRe.lastIndex = end + 1
  }
  return result
}

// OpenAI-compatible providers may mix reasoning tags into the content channel.
// Strip these before checking for a JSON envelope or writing a checkpoint.
export function visibleReply(raw: string) {
  return raw.replace(/<(think|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
}

export function extractPartialAnswer(rawAccum: string): string {
  return visibleReply(readPartial(visibleReply(rawAccum)))
}

function readPartial(rawAccum: string): string {
  const source = envelopeSource(rawAccum)
  if (source === null) return rawAccum
  // 完整、且不含任何问答字段的普通 JSON 示例沿用散文展示。
  if (source.trimEnd().endsWith('}')) {
    try {
      let hasAnswerField = false
      const packet = JSON.parse(source, (key, value) => {
        if (answerKeys.includes(key)) hasAnswerField = true
        return value
      })
      if (!hasAnswerField) return rawAccum
      return typeof packet.answer === 'string' ? packet.answer : ''
    } catch { /* 也可能只是嵌套对象结束 */ }
  }
  return partialEnvelope(source).answer
}

// 完整封包和散文沿用 llmShared 的引用、追问校验。只在此处理损坏的结构化输出，
// 避免走它的整段散文回退。由适配器传入解析器，预览端不必静态加载 prompt 和 DI。
export function parseChatReply(raw: string, parseAnswerJson: (text: string) => ChatAnswer): ChatAnswer {
  raw = visibleReply(raw)
  const source = envelopeSource(raw)
  if (source === null) return parseAnswerJson(raw)
  const json = source.replace(/\}\s*```\s*$/, '}')
  let packet: { answer?: unknown }
  try {
    packet = JSON.parse(json)
  } catch {
    const partial = partialEnvelope(source)
    // 旧模型偶尔把引用列表拼在散文末尾。复用已有剥尾逻辑，但正文含 JSON 示例时
    // 不二次解析，防止示例中的字段替换真正的答案。
    if (!partial.answer.includes('{') && /citedEntryIds["']?\s*[:：]\s*\[/.test(partial.answer)) {
      const cleaned = parseAnswerJson(partial.answer)
      partial.answer = cleaned.answer
      partial.citedEntryIds = [...new Set([...partial.citedEntryIds, ...cleaned.citedEntryIds])]
    }
    if (!partial.answer.trim()) throw new Error('LLM 响应缺 content')
    return { ...partial, incomplete: true }
  }
  if (typeof packet.answer !== 'string' || !packet.answer.trim()) throw new Error('LLM 响应缺 content')
  return parseAnswerJson(json)
}
