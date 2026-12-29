// src/adapters/builtinStt.ts
// Slice B 内置 key 代理 STT 适配器：实现 SttPort，所有调用代理到后端 POST /api/stt/transcribe。
// 后端注入真实 STT key 并扣配额；前端只持 JWT（network 账号会话）。
// 与 paraformerStreamStt/whisperRestStt（BYOK）共存——后续 sttProxy 按 settings.keySource 路由。
//
// 流程（镜像 builtinLlm.chat 的 JWT-refresh-retry）：assertNetwork → getMedia →
// session 检查 → FormData POST（Authorization: Bearer <jwt>）→ 401 refresh 重试一次 →
// 成功 bumpStt 配额 → 返回 trim 后的 text。
import type { SttPort } from '@/ports'
import { NotNetworkError } from '@/ports'
import { di } from '@/app/di'
import { captureAuthScope, assertIdentityCurrent, requestWithSession } from './sessionRequest'
import { useAccountStore } from '@/app/accountStore'
import { useQuotaStore } from '@/app/quotaStore'

const BASE = import.meta.env.VITE_AIJI_BACKEND_BASE ?? ''

export const builtinStt: SttPort = {
  async transcribe(ref) {
    const a = useAccountStore.getState().account
    if (!a || a.type !== 'network') throw new NotNetworkError()
    const scope = captureAuthScope()
    const blob = await di.storage.getMedia(ref)
    assertIdentityCurrent(scope)
    if (!blob) throw new Error('音频 blob 未找到: ' + ref)

    const doFetch = (jwt: string) => {
      const form = new FormData()
      form.append('file', blob, 'audio.webm')
      return fetch(`${BASE}/api/stt/transcribe`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${jwt}` },
        body: form,
      })
    }

    const res = await requestWithSession({ scope, request: doFetch, refresh: (token) => di.auth.refresh(token) })
    if (!res.ok) {
      const error = await res.json().catch(() => null) as { error?: unknown; message?: unknown } | null
      assertIdentityCurrent(scope)
      const code = typeof error?.error === 'string' ? error.error : `STT_${res.status}`
      throw new Error(`${code}:${typeof error?.message === 'string' ? error.message : 'STT request failed'}`)
    }
    // 乐观递增：前端不知实际时长，按保守 5 秒计（后端按 wav 字节估的真实 duration 扣权威值，
    // 下次 quotaStore.refresh 修正显示）。
    // 服务端契约 c.json({text})——必须按 JSON 解析；按纯文本读会把 '{"text":"..."}' 写进条目正文。
    const data = (await res.json().catch(() => null)) as { text?: string; durationSec?: number } | null
    assertIdentityCurrent(scope)
    if (!data || typeof data.text !== 'string') throw new Error('builtinStt 响应格式异常')
    const duration = typeof data.durationSec === 'number' && Number.isSafeInteger(data.durationSec) && data.durationSec > 0
      ? data.durationSec : 5 // Compatible with older servers; next quota refresh is authoritative.
    useQuotaStore.getState().consume('stt', duration)
    return data.text.trim()
  },
}
