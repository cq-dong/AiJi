import { dexieStorage } from '@/adapters/dexieStorage'
import { webCapture } from '@/adapters/webCapture'
import { paraformerStreamStt } from '@/adapters/paraformerStreamStt'
import { whisperRestStt } from '@/adapters/whisperRestStt'
import { localStorageSecrets } from '@/adapters/localStorageSecrets'
import { notifications } from '@/adapters/notifications'
import { webAppUpdate } from '@/adapters/webAppUpdate'
import { capacitorAppUpdate } from '@/adapters/capacitorAppUpdate'
import { localNotifications } from '@/adapters/localNotifications'
import { githubFeedback } from '@/adapters/githubFeedback'
import { mockAuth } from '@/adapters/mockAuth'
import { mockQuota } from '@/adapters/mockQuota'
import { mockPlan } from '@/adapters/mockPlan'
import { httpAuth } from '@/adapters/httpAuth'
import { httpQuota } from '@/adapters/httpQuota'
import { httpPlan } from '@/adapters/httpPlan'
import { builtinStt } from '@/adapters/builtinStt'
import { Capacitor } from '@capacitor/core'
import type {
  AppUpdatePort, AuthPort, CapturePort, FeedbackPort, LocalNotificationsPort,
  LlmPort, PlanPort, QuotaPort, SecretStorePort, StoragePort, SttPort,
} from '@/ports'

// Slice B Phase A env 分流：VITE_AIJI_BACKEND='http' → 真实后端（httpAuth/httpQuota/httpPlan），
// 否则 mock（mockAuth/mockQuota/mockPlan）。BASE 由各 http 适配器自读 VITE_AIJI_BACKEND_BASE。
const useHttp = import.meta.env.VITE_AIJI_BACKEND === 'http'
const authImpl: AuthPort = useHttp ? httpAuth : mockAuth
const quotaImpl: QuotaPort = useHttp ? httpQuota : mockQuota
const planImpl: PlanPort = useHttp ? httpPlan : mockPlan

// DI 根：注入端口适配器。Slice B 起接入 auth/quota/plan（mock 实现）；llm/stt 改为二级代理——
// 按 settings.keySource 路由：builtin → 内置 proxy（builtinLlm/builtinStt），byok → 用户自配
// （openAiCompatLlm / paraformerStreamStt|whisperRestStt by sttMode）。byok 路径与重构前字节等价：
// 代理只加一层 keySource 判定后直透调用既有 BYOK 适配器，BYOK 适配器自身未改。

export interface Di {
  storage: StoragePort
  capture: CapturePort
  llm: LlmPort
  stt: SttPort
  secrets: SecretStorePort
  auth: AuthPort
  quota: QuotaPort
  plan: PlanPort
  notifications: typeof notifications
  // appUpdate：平台分流——Android 原生壳走 capacitorAppUpdate（原生插件下载安装 APK），
  // 其余（PWA/iOS Safari）走 webAppUpdate（跳 release 页）。@capacitor/core 的
  // isNativePlatform() 在 web 上安全返回 false，不破 PWA build。
  appUpdate: AppUpdatePort
  // D4: 本地提醒通知——原生走 @capacitor/local-notifications（系统级铃声+弹窗，
  // 后台/被杀仍触发），web 走浏览器 Notification（前台 best-effort）。适配器内部分流。
  localNotifications: LocalNotificationsPort
  // 使用反馈——内置 GitHub PAT（.env.local inline），提交建 Issue。见
  // docs/superpowers/specs/2026-07-19-feedback-feature-design.md。
  feedback: FeedbackPort
}

// keySource 读取：每次调用读 IndexedDB 单行 settings (<1ms)，相对 LLM/STT 秒级 IO 可忽略；
// 缓存需 setKeySource 时跨模块 invalidate，YAGNI。undefined / 非 'builtin' 一律按 byok 处理，
// 与重构前默认行为一致（旧代码 di.llm = openAiCompatLlm 直连）。
async function readKeySource(): Promise<'byok' | 'builtin'> {
  const s = await dexieStorage.getSettings()
  return s.keySource === 'builtin' ? 'builtin' : 'byok'
}

// llmProxy：每次调用读 keySource，builtin → builtinLlm，否则 → openAiCompatLlm（与旧直连等价）。
// d1-perf：两适配器均改动态导入——openAiCompatLlm 的全部 prompt 构建代码（含 builtinLlm
// 静态复用其 prompt builder 的链路）移出主 chunk，首次 LLM 调用时才加载；只动态化一个无效
// （builtinLlm 静态 import openAiCompatLlm 会把它重新拖回主 chunk），故必须两个都动态。
async function pickLlm(): Promise<LlmPort> {
  return (await readKeySource()) === 'builtin'
    ? (await import('@/adapters/builtinLlm')).builtinLlm
    : (await import('@/adapters/openAiCompatLlm')).openAiCompatLlm
}

const llmProxy: LlmPort = {
  classify: (id) => pickLlm().then((l) => l.classify(id)),
  aggregate: (ids, scope, range, d, id) => pickLlm().then((l) => l.aggregate(ids, scope, range, d, id)),
  // parseChatIntent 三参透传（2026-09-29 能力大补）：categories 注入 intent prompt
  // 提高 action 分支 slug 命中率；与 answerChat onEvent 同理必须显式透传（旧只转两参会吞掉）。
  parseChatIntent: (q, now, categories, context) => pickLlm().then((l) =>
    context ? l.parseChatIntent(q, now, categories, context) : l.parseChatIntent(q, now, categories)),
  // answerChat 必须双参透传（2026-09-28 流式修复 B1）：旧实现只转单参吞掉 onEvent，
  // 真链路（builtin/byok 经 DI）流式全灭——单测全 mock di.llm 漏检，diProxy.test 已补透传断言。
  answerChat: (o, onEvent) => pickLlm().then((l) => l.answerChat(o, onEvent)),
  // extractMemory 必须双参透传（2026-10-03 实锤 bug）：旧实现只转 text 吞掉 knownMemories，
  // 真实 DI 链路记忆判重全灭（单测 mock di.llm 漏检）——与 answerChat onEvent B1 同类。
  extractMemory: (text, known) => pickLlm().then((l) => l.extractMemory(text, known)),
  // embed（2026-10-03 P-B 语义召回）：builtin 老服务端无 embed 端点（builtinLlm 不实现
  // embed）→ embed?.() 缺席为 undefined → null（调用方降级纯关键词召回）；byok 透传
  // openAiCompatLlm.embed（可选方法，缺席同样 → null）。
  embed: (texts, signal) => pickLlm().then((l) => l.embed?.(texts, signal) ?? null),
  summarizeConversation: (prior, chunk) => pickLlm().then((l) => l.summarizeConversation(prior, chunk)),
  adjudicateMemory: (n, sim) => pickLlm().then((l) => l.adjudicateMemory(n, sim)),
  proactiveGreeting: (ctx) => pickLlm().then((l) => l.proactiveGreeting(ctx)),
  ping: (o) => pickLlm().then((l) => l.ping(o)),
}

// sttProxy：二级。builtin → builtinStt；byok → 按 sttMode 选 whisperRestStt / paraformerStreamStt
// （与旧 sttProxy 字节等价，仅在 byok 分支前加了 builtin 分支）。
const sttProxy: SttPort = {
  async meetingAvailable() {
    const settings = await dexieStorage.getSettings()
    return settings.keySource === 'builtin' && !!await builtinStt.meetingAvailable?.()
  },
  async transcribeMeeting(ref, count, signal) {
    const settings = await dexieStorage.getSettings()
    signal.throwIfAborted()
    if (settings.keySource !== 'builtin' || !builtinStt.transcribeMeeting) throw new Error('MEETING_UNAVAILABLE')
    return builtinStt.transcribeMeeting(ref, count, signal)
  },
  async transcribe(ref) {
    const settings = await dexieStorage.getSettings()
    if (settings.keySource === 'builtin') return builtinStt.transcribe(ref)
    const adapter = settings.sttMode === 'whisper' ? whisperRestStt : paraformerStreamStt
    return adapter.transcribe(ref)
  },
}

export const di: Di = {
  storage: dexieStorage,
  capture: webCapture,
  llm: llmProxy,
  stt: sttProxy,
  secrets: localStorageSecrets,
  auth: authImpl,
  quota: quotaImpl,
  plan: planImpl,
  notifications,
  appUpdate: Capacitor.isNativePlatform() ? capacitorAppUpdate : webAppUpdate,
  localNotifications,
  feedback: githubFeedback,
}
