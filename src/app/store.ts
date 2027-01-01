import { changeLibrary, sameAnalyzedEntry } from './libraryActions'
import type { ProjectChange } from '@/domain/library'
import { prunePlayback } from '@/adapters/playbackProgress'
import { linkedTo, reminderSources, reminderValues } from '@/domain/reminders'
import { useQuotaStore } from './quotaStore'
import { saveNewReminder } from './taskReminders'
import { cancelMeeting, correctTurn, processMeetings, renameSpeaker } from './meeting'
import { isPendingMeeting, meetingTranscript } from '@/domain/meeting'
import { taskLine } from '@/domain/chatTasks'
import { normalizeBookmarks, MAX_BOOKMARKS } from '@/domain/audioBookmarks'
import { differentMedia, keepCurated, nextAnalysis, restoreLegacyEdits, revisionOf, trackManualFields } from './contentRevision'
import { create } from 'zustand'
import type { Aggregate, AggregateScopeType, Category, ChatMessage, Conversation, Draft, Entry, EntryAi, EntryPart, GeoPoint, MeetingTurn, Memory, MemoryVerdict, Reminder, Settings, Tag } from '@/domain/types'
import { scopeRange } from '@/domain/dateRange'
import { isPhotoPart } from '@/domain/mediaRef'
import { focusedEntries } from './focusChat'
import { sendChatTurn } from './chatTurn'
import { resolveNoteAction } from './noteAction'
import { chatExists, chatInProgress, currentChatView, changeChatView, sameChatView, discardChat, restoreChatId, replayTarget, resetChats } from './chatSession'
import { queryVectorCache } from './semanticRecall'
import { topSimilarMemories, isStaleMemory, applyMemoryVerdict } from '@/app/memoryLifecycle'
import { seedSettings } from '@/data/defaultSettings'
import { enrichLocation } from '@/adapters/geocoding'
import * as summaryCache from '@/adapters/summaryCache'
import { di } from './di'
// E2（2026-10-05 store 拆分一阶）：提醒调度簇 / chat 辅助簇 + P-B 簇已逐字迁出至
// reminderScheduler.ts / chatHelpers.ts（契约 docs/acceptance/e2-eng-debt.md §范围②）。
// 下方同名 import 替代原模块级定义，调用点零改动；两新模块在 create 完成后经 init 晚绑定注入。
import { initReminderScheduler, clearScheduledTimeout, scheduleReminders, requestReminderPermissionOnce } from './reminderScheduler'
import {
  initChatHelpers,
  chatAnswerCache,
  formatDueShort,
  appendMessage,
  getMemoryQueue,
  setMemoryQueue,
  stripStreamingFlags,
  embedEntryNow,
} from './chatHelpers'
import { useAccountStore, registerStoreRehydrate } from './accountStore'
import { getCurrentOwner, getOwnerRevision, onOwnerChange } from './currentOwner'
import { collectUnusedMedia, setCaptureMediaReader } from './syncMediaCleanup'
import {
  hasPrivatePasscode,
  setPrivatePasscode,
  subscribePrivateAutoLock,
  verifyPrivatePasscode,
} from './privateVault'
import { setCurrentLang, detectLang } from '@/app/currentLang'
import { t } from '@/app/i18n'
import { recoverInterruptedRecordings } from '@/app/recordingRecovery'
import {
  deleteRecordingCheckpointsForDraft,
  updateRecordingCheckpoint,
} from '@/adapters/recordingCheckpoint'

// 视图状态 / 采集草稿（PRD §7.3 应用层）。entries 走 DexieStorage：D9 后首屏空状态（不再
// seed 兜底），hydrate() 异步从 Dexie 载入真实条目替换；finishSave 同时落库 + 入队分类。
function nextEntryTime(entry: Entry) {
  return new Date(Math.max(Date.now(), (Date.parse(entry.updatedAt) || 0) + 1)).toISOString()
}

interface CaptureDraft {
  reflectionOf?: string
  parts: EntryPart[]
  hasLocalInput?: boolean
  recording: boolean
  saving: boolean
  micDenied: boolean
  finalized: string // accumulated finalized STT segments (live preview)
  interim: string // current partial segment (live preview)
  location?: GeoPoint // recordLocation 开时，采集开始时取一次（best-effort，未解析则 undefined）
  title?: string
  // Wave 4: if this capture resumed a persisted draft, the draft's id — so finishSave /
  // clearDraft can delete that draft row (multi-draft: each draft is its own row).
  resumedDraftId?: string
  resumedUpdatedAt?: string
  checkpointDraftId?: string
  transcriptOnly?: boolean
  recordingMeeting?: { speakerCount?: number }
  recordingStartedAt?: number
  recordingPausedAt?: number
  canPauseRecording?: boolean
  recordingBookmarks?: number[]
  recordingSessionId?: string
}

// E2（2026-10-05）：加 export 供 reminderScheduler/chatHelpers 的 import type 引用
//（type-only，verbatimModuleSyntax 编译期抹除，零运行时环）。interface 本体不拆（契约非目标）。
export interface UiState {
  capture: CaptureDraft
  online: boolean
  entries: Entry[] // D9: 首屏空状态（不再 seed 兜底），hydrate 后为 Dexie 真实数据
  aiByEntry: Record<string, EntryAi> // D9: 首屏空，hydrate 从 Dexie 载入；processEntry 成功后补
  categories: Category[] // D9: 首屏空，hydrate 从 Dexie 载入（含涌现类别）
  tags: Tag[] // D9: 首屏空，hydrate 从 Dexie 载入（含涌现标签）
  hydrated: boolean // 是否已从 Dexie 载入
  settings: Settings // 首屏 seedSettings 默认形状（非样例数据），hydrate 后为 Dexie 真实数据
  aggregates: Aggregate[] // D9: 首屏空，hydrate 从 Dexie 载入；recomputeAggregate 后更新
  reminders: Reminder[] // D9: 首屏空，hydrate 从 Dexie 载入；scheduleReminders 扫 pending 到点 fire
  drafts: Draft[] // Wave 4: multi-row capture drafts；hydrate 从 Dexie 载入；草稿视图消费
  trashed: Entry[] // Network trash remains recoverable until the server confirms expiry.
  privateEntries: Entry[] // Loaded into memory only while privateUnlocked is true.
  privateCount: number
  privateHasPasscode: boolean
  privateUnlocked: boolean
  memories: Memory[] // AI 记忆（2026-07-22）：hydrate 从 Dexie 载入；settings MemorySheet 消费
  recalculating: Record<string, boolean> // key=`${scope}:${range}`；recomputeAggregate in-flight 标记，UI 据此显 spinner（与 stale 分离，失败不永转）
  justSaved: boolean // 刚保存 → 首页 toast + 置顶处理中卡片
  // 保存后 LLM 检出 reminderSuggestion → 全局 ReminderPopup 即时确认。仅 finishSave(isFresh=true) 的
  // processEntry 置；detail reprocess 走 isFresh=false 不弹。confirmReminder/忽略 → dismissPendingReminder。
  pendingReminder: { entryId: string; dueAt: string; label: string } | null
  // D20: 到点触发的前台弹窗。原生 LocalNotifications listener / web webNotify handler
  // → setReminderFireHandler → showFiringReminder → FiringReminderPopup overlay。
  // 与 pendingReminder（保存后确认创建）区分；本字段是「已到点」强提示。
  firingReminder: { reminderId: string; entryId?: string; label: string; dueAt?: string } | null
  // Q6 ③（2026-10-05）：OPFS 配额快照。refreshStorageQuota（app/storageQuota.ts）写入；
  // null = 未刷新 / estimate 不可用 → home 不出配额横幅。hydrate 不调，由 home mount 触发。
  storageQuota: { usage: number; quota: number } | null
  // A1 ②（2026-10-05）：首页双击退出武装。backButton.ts 首按置 true + 2s 自动复位 false；
  // 窗内再按 → exitApp。只 setState 不落库（运行期态）。AppShell Toast 消费。
  exitArmed: boolean
  hydrate: () => Promise<void>
  // D9: 导入示例数据后重读 Dexie。重置 hydrated 跑 hydrate 全量载入（onboarding/settings 导入后调）。
  rehydrate: () => Promise<void>
  startRecording: (options?: { meeting?: boolean; speakerCount?: number }) => Promise<void>
  correctMeetingTurn: (entryId: string, ref: string, index: number, expected: MeetingTurn, speaker: number, text: string) => Promise<void>
  renameMeetingSpeaker: (entryId: string, ref: string, speaker: number, name: string) => Promise<void>
  pauseRecording: () => boolean
  resumeRecording: () => boolean
  markRecording: () => void
  undoRecordingMark: () => void
  stopRecording: () => Promise<void>
  finishSave: () => Promise<boolean>
  denyMic: () => void
  allowMic: () => void
  addPart: (p: EntryPart, blob?: Blob) => void
  setCaptureParts: (parts: EntryPart[]) => void
  noteCaptureInput: () => void
  clearDraft: () => void
  // Wave 4: multi-draft. saveDraft persists current capture (new row or resumed). loadDraft(id?)
  // resumes a specific draft (drafts view click), or the latest on hydrate (auto-restore safety).
  // deleteDraft discards one. finishSave / clearDraft drop the resumed draft row.
  saveDraft: () => Promise<boolean>
  loadDraft: (id?: string) => Promise<void>
  deleteDraft: (id: string) => Promise<void>
  // Wave 4: 30-day trash. trashEntry soft-deletes (entry → trashed state, deletedAt set);
  // recoverEntry restores (clears deletedAt). deleteEntry (below, Wave 1) is the hard
  // permanent delete requested explicitly in the trash.
  beginReflection: (id: string) => Promise<boolean>
  setFavorite: (id: string, on: boolean) => Promise<void>
  editProject: (change: ProjectChange) => Promise<void>
  trashEntry: (id: string) => Promise<void>
  recoverEntry: (id: string) => Promise<void>
  setupPrivatePasscode: (passcode: string) => Promise<void>
  unlockPrivate: (passcode: string) => Promise<boolean>
  changePrivatePasscode: (oldPasscode: string, newPasscode: string) => Promise<boolean>
  lockPrivate: () => void
  moveToPrivate: (id: string) => Promise<boolean>
  moveFromPrivate: (id: string) => Promise<boolean>
  deletePrivateEntry: (id: string) => Promise<void>
  clearJustSaved: () => void
  dismissPendingReminder: () => void
  // D20: 到点触发弹窗
  showFiringReminder: (p: { reminderId: string; entryId?: string; label: string; dueAt?: string }) => void
  dismissFiringReminder: () => void
  setOnline: (v: boolean) => void
  setSettings: (patch: Partial<Settings>) => void
  setLlmConfig: (url: string, model: string, key: string) => void
  setSttConfig: (model: string, key: string) => void
  setGeocodingConfig: (key: string) => void
  // 能力大补（2026-09-29）：Tavily 网络搜索 BYOK Key（secrets 'search:key'）。
  setSearchConfig: (key: string) => void
  setKeySource: (source: 'byok' | 'builtin') => void
  processEntry: (entryId: string, isFresh?: boolean) => Promise<void>
  recomputeAggregate: (scope: AggregateScopeType, range?: string, detailLevel?: number) => Promise<void>
  // Phase 9 Batch 2b · 提醒。processEntry 不自动建 Reminder（Q2：用户在 B6 TodoConfirm 确认）。
  createReminder: (dueAt: string, label: string) => Promise<void>
  createTaskReminder: (message: ChatMessage, line: number, dueAt: string, label: string) => Promise<void>
  confirmReminder: (entryId: string, dueAt: string, label: string) => Promise<void>
  dismissReminder: (id: string) => Promise<void>
  snoozeReminder: (id: string, minutes: number) => Promise<void>
  // D4: 编辑已设提醒的时间/内容。cancel 旧通知 + 更新 Reminder + 重新 schedule。
  editReminder: (id: string, dueAt: string, label: string) => Promise<void>
  // Wave 1 core actions（屏层纯消费，不碰 store.ts）
  saveCategory: (cat: Category) => Promise<void>
  deleteCategory: (slug: string) => Promise<void>
  mergeCategory: (fromSlug: string, toSlug: string) => Promise<void>
  deleteEntry: (id: string) => Promise<void>
  updateEntry: (id: string, patch: Partial<Entry>) => Promise<void>
  updateEntryAi: (entryId: string, patch: Partial<EntryAi>) => Promise<void>
  // 流式 flush 专用（2026-09-28）：纯内存 map-replace 更新当前会话的某条消息（其余消息引用
  // 不变，配合气泡 memo）。不落库——saveConversation 由 sendMessage 占位创建/流式结束两次收口。
  updateChatMessage: (msgId: string, patch: Partial<ChatMessage>) => void
  // Compatibility entry point for category cards.
  resolveCategoryAction: (msgId: string, choice: { entryId: string } | 'cancel') => Promise<void>
  // Note changes require a versioned selection. Reminders use a separate permission flow.
  resolveChatAction: (msgId: string, choice: { entryId: string; text?: string; categoryLabel?: string; categorySlug?: string } | { reminderLabel: string; reminderDueAt: string } | 'confirm' | 'cancel' | 'undo') => Promise<void>
  primeLocation: () => void
  // AI Chat · 纯读检索 (docs/design/ai-chat-impl-plan.md)。多会话（2026-07-22）。
  // conversation null = 尚无当前会话（newConversation 后或首次 sendMessage lazy-create）。
  // chatList = 历史会话缓存（refreshChatList 过滤空会话后倒序）。chatLoading 驱动
  // 两轮 loading 文案（intent 理解问题 / recall 检索库中 / answer 组织回答）。
  conversation: Conversation | null
  chatList: Conversation[]
  chatLoading: 'idle' | 'intent' | 'recall' | 'answer' | 'weather' | 'search'
  sendMessage: (text: string, replay?: { id: string; mode: 'retry' | 'continue' }) => Promise<void>
  stopChat: () => void
  setChatTask: (message: ChatMessage, line: number, checked: boolean) => Promise<void>
  saveChatNote: (text: string, source?: ChatMessage) => Promise<string>
  retryChat: (msgId: string, mode?: 'retry' | 'continue') => Promise<void>
  // 多会话动作（docs/superpowers/specs/2026-07-22-chat-history-design.md §3）：
  // newConversation 置 conversation=null（旧会话每次 append 已落库存档，无需显式存）；
  // loadConversation 载入历史会话续聊；deleteChatConversation 删单个（删当前→回到 null）；
  // refreshChatList 重读列表（hydrate/sendMessage 落库后/delete 后调）。
  startFocusChat: (ids: string[]) => boolean
  newConversation: () => void
  loadConversation: (id: string) => Promise<void>
  deleteChatConversation: (id: string) => Promise<void>
  refreshChatList: () => Promise<void>
  // 语音输入（chat 屏复用 CapturePort.startAudio 的 live STT；transcript 流入输入框，不落库不存媒体）。
  // 与 capture 切片分离：chat 语音是临时的，不进 Entry/草稿；blob 丢弃（stopAudio 仍返，适配器要 stop 释放 mic）。
  chatVoice: { recording: boolean; interim: string; finalized: string; micDenied: boolean }
  startChatVoice: () => Promise<void>
  stopChatVoice: () => Promise<string> // 返回 transcript（finalized+interim.trim），调用方写入输入框
  allowChatMic: () => void
  // AI 记忆（2026-07-22）：增/删/开关。落库后 set 内存态，settings MemorySheet 消费。
  // 风格照抄 reminder 相关 action：save upsert + 内存态替换、delete 落库 + 过滤、toggle 翻转 enabled。
  saveMemory: (content: string, source?: { sourceConversationId?: string; sourceConversationTitle?: string; sourceMessageId?: string }) => Promise<void>
  deleteMemory: (id: string) => Promise<void>
  toggleMemory: (id: string) => Promise<void>
  // P-C（2026-10-03）：恢复归档记忆（清 archivedAt + 刷 lastConfirmedAt，保持 enabled）。
  restoreMemory: (id: string) => Promise<void>
  // P-C：90 天过期扫描——enabled && 未归档 && 距今(lastConfirmedAt ?? createdAt)>90d → 盖 archivedAt。
  // 时机：hydrate 完成后一次 + saveMemory 成功后（spec §4）。nowIso 可注入（测试边界）。
  // 返回本次归档条数。
  archiveStaleMemories: (nowIso?: string) => Promise<number>
  // t3（2026-10-05 prd-trust-pack §④）：boot 清扫 processing 尸体 → failed + processError 落库。
  // 杀进程在 STT/classify 中段 → 条目永挂 processing；hydrate 尾部统一转 failed（UI 可重试）。
  sweepProcessingCorpses: () => Promise<void>
  // t3：online 时 failed 条目逐个串行 processEntry(id, false)（D11 禁并发；isFresh=false 不弹
  // 提醒确认风暴）。会话级 autoRetried 每条目至多一次；retrying 防并发重入；offline no-op。
  retryFailedEntries: () => Promise<void>
}

const emptyDraft: CaptureDraft = { parts: [], recording: false, saving: false, micDenied: false, finalized: '', interim: '', location: undefined, title: undefined }

let draftLoadRevision = 0
let captureSaveRevision = 0
const unsavedCaptures = new Map<string, CaptureDraft>()
let startingRecording = false
let stoppingRecording: Promise<void> | undefined
type MediaWrite = { ref: string; blob: Blob; saved?: boolean; inFlight?: Promise<void> }
const captureMedia = new WeakMap<EntryPart, MediaWrite>()

function persistCaptureMedia(part: EntryPart): Promise<void> | undefined {
  const media = captureMedia.get(part)
  if (!media) return
  if (media.saved) {
    captureMedia.delete(part)
    return
  }
  media.inFlight ??= di.storage.saveMedia(media.ref, media.blob).then(() => {
    media.saved = true
    captureMedia.delete(part)
  }).finally(() => {
    media.inFlight = undefined
  })
  return media.inFlight
}

async function persistCaptureParts(parts: EntryPart[]): Promise<void> {
  await Promise.all(parts.map(persistCaptureMedia))
}


// range key (dateKey) for a scope+ref comes from @/domain/dateRange (A3: same ISO-week
// algorithm the summary navigator uses, so filed entries match the period card).
// day → '2026-07-15' · week → '2026-W29' · month → '2026-07'.

// Filter entries that fall within the given scope+range. Each entry's own
// createdAt determines which day/week/month it belongs to; we match the range string.
function entriesInRange(entries: Entry[], scope: AggregateScopeType, range: string): Entry[] {
  return entries.filter((e) => scopeRange(scope, new Date(e.createdAt)) === range)
}

// ── 提醒调度 / AI Chat 辅助 / P-B 语义召回+滚动摘要：逐字迁至 ./reminderScheduler 与
// ./chatHelpers（E2 store 拆分一阶），本文件经顶部同名 import 继续引用，调用点零改动。

// t3（2026-10-05 prd-trust-pack §④）：AI 失败队列自动补跑 + processing 尸体清扫的模块级状态。
// autoRetried 会话级去重：每条目每会话至多自动补跑一次（BYOK 配额纪律，重试一次失败即停，
// 不做永久失败判别/退避——契约非目标）；手动 detail 重试走 processEntry 直调，不受此限。
// retrying 防并发重入：hydrate 尾 boot 链与 window online 事件可能并发触发 retryFailedEntries。
const autoRetried = new Set<string>()
let retrying = false
const activeProcesses = new Map<string, number>()

// 仅供测试（__tests__/aiQueueRetry.test.ts）：重置模块级补跑状态。zustand store 单例跨用例
// 残留 autoRetried/retrying 会污染后续断言，生产代码勿调。
export function __resetAiQueueRetryForTests(): void {
  autoRetried.clear()
  retrying = false
  activeProcesses.clear()
}

export const useUiStore = create<UiState>((set, get) => ({
  capture: emptyDraft,
  online: true,
  // D9: 首屏空状态——不再 seed 兜底。hydrate() 从 Dexie 载入真实数据（dev 自动 seed / 用户导入）。
  entries: [],
  aiByEntry: {},
  categories: [],
  tags: [],
  hydrated: false,
  settings: seedSettings,
  aggregates: [],
  reminders: [],
  drafts: [],
  trashed: [],
  privateEntries: [],
  privateCount: 0,
  privateHasPasscode: false,
  privateUnlocked: false,
  memories: [],
  recalculating: {},
  justSaved: false,
  pendingReminder: null,
  firingReminder: null,
  storageQuota: null,
  exitArmed: false,
  conversation: null,
  chatList: [],
  chatLoading: 'idle',
  chatVoice: { recording: false, interim: '', finalized: '', micDenied: false },
  hydrate: async () => {
    if (get().hydrated) return
    const revision = getOwnerRevision()
    const resumeView = !get().conversation && !get().chatList.length ? currentChatView() : undefined
    try {
      // Only local-only trash expires on startup. Network expiry follows a completed pull.
      try { await di.storage.purgeExpired() } catch (e) { console.error('[store] purgeExpired failed', e) }
      try { await recoverInterruptedRecordings(di.storage, getCurrentOwner()) } catch (e) { console.error('[store] recording recovery failed', e) }
      if (revision !== getOwnerRevision()) return
      const [entries, settings, categories, tags, aggregates, reminders, drafts, trashed, memories, privateCount, privateHasPasscode] = await Promise.all([
        di.storage.listEntries(),
        di.storage.getSettings(),
        di.storage.listCategories(),
        di.storage.listTags(),
        di.storage.listAggregates(),
        di.storage.listReminders(),
        di.storage.listDrafts(),
        di.storage.listTrashed(),
        di.storage.listMemories(),
        di.storage.countPrivateEntries?.() ?? Promise.resolve(0),
        hasPrivatePasscode().catch(() => false),
      ])
      if (revision !== getOwnerRevision()) return
      // 载入每条条目的 AI（seed 条目 + 真实保存条目）。getEntryAi 返回最高 version。
      const aiPairs = await Promise.all(
        entries.map((e) => di.storage.getEntryAi(e.id).then((ai) => (ai ? [e.id, ai] as const : null))),
      )
      const aiByEntry = { ...Object.fromEntries(aiPairs.filter(Boolean) as [string, EntryAi][]) }
      let privateEntries: Entry[] = []
      if (get().privateUnlocked && di.storage.listPrivateEntries) {
        privateEntries = await di.storage.listPrivateEntries()
        const privateAiPairs = await Promise.all(
          privateEntries.map((e) => di.storage.getEntryAi(e.id).then((ai) => (ai ? [e.id, ai] as const : null))),
        )
        for (const pair of privateAiPairs) {
          if (pair) aiByEntry[pair[0]] = pair[1]
        }
      }
      if (revision !== getOwnerRevision()) return
      const publicIds = new Set(entries.map(entry => entry.id))
      prunePlayback(getCurrentOwner(), publicIds)
      // Old app versions sometimes left a digest behind after hiding a note.
      const visibleAggregates = aggregates.filter(a => {
        if (a.entryIds.every(id => publicIds.has(id))) return true
        for (let level = 1; level <= 5; level++) summaryCache.clear(a.scope.type, a.scope.range, level)
        return false
      })
      // A sync can edit a scheduled reminder or withdraw its source on another device.
      const nextAlarms = new Map(reminders.map(r => [r.id, r]))
      for (const old of get().reminders) {
        const next = nextAlarms.get(old.id)
        if (!next || old.dueAt !== next.dueAt || old.label !== next.label || old.status !== next.status) {
          clearScheduledTimeout(old.id)
        }
      }
      const firing = get().firingReminder
      const suggested = get().pendingReminder
      set({
        firingReminder: firing && nextAlarms.has(firing.reminderId) ? firing : null,
        pendingReminder: suggested && entries.some(e => e.id === suggested.entryId) ? suggested : null,
        entries, settings, categories, tags, reminders, drafts, trashed, memories, aiByEntry,
        aggregates: visibleAggregates,
        privateEntries, privateCount, privateHasPasscode, hydrated: true,
      })
      // i18n：语言固化——用户选过 → 尊重；没选过 → detect 系统语言并持久化（一次性，
      // 之后系统语言变化不跟随，用户在设置里手动改）。
      const lang = settings.language ?? detectLang()
      setCurrentLang(lang)
      if (!settings.language) {
        const next = { ...settings, language: lang }
        set({ settings: next })
        void di.storage.saveSettings(next).catch(() => {})
      }
      // 载入后扫 pending 提醒：未来调度到点；overdue <1h 补 fire、≥1h 标 missed（Q3）。
      scheduleReminders()
      // Wave 4: 恢复最近草稿（跨刷新/重启续记）。多草稿里取最新一条载入 capture（仅当 capture 空）。
      await get().loadDraft()
      if (revision !== getOwnerRevision()) return
      // AI Chat: 载入历史列表（refreshChatList 过滤空会话），conversation 续聊最近一条
      // （chatList[0] = updatedAt 最大）。替代旧 id=1 直读——多会话下无固定 id。
      // M4: 续聊会话同样抹 streaming 尸体标记（内存态语义不信持久层）。
      try {
        await get().refreshChatList()
        if (revision !== getOwnerRevision()) return
        // Refreshes from sync must not replace an open or unsent thread or
        // downgrade a live streaming run to an interrupted disk checkpoint.
        if (resumeView !== undefined && sameChatView(resumeView) && !get().conversation) {
          const top = get().chatList[0]
          if (top) {
            const run = chatInProgress(top.id)
            set({ conversation: run?.snapshot ?? stripStreamingFlags(top), chatLoading: run?.phase ?? 'idle' })
          }
        }
      } catch (e) { console.error('[store] hydrate chatList failed', e) }
      // P-C 记忆生命周期（spec §4 时机）：hydrate 完成后扫一次 90 天过期归档（fire-and-forget，
      // 失败不阻断 UI；saveMemory 成功后另有一次）。
      void get().archiveStaleMemories().catch((e) => console.error('[store] archiveStaleMemories failed', e))
      // t3（prd-trust-pack §④）：boot 链——先清扫 processing 尸体（转 failed 落库）再自动补跑
      // failed 队列（sweep 内 await 落库完成才进 retry，尸体本轮即被补跑一次）。
      // archiveStaleMemories 同款 fire-and-forget 模式：失败不阻断 UI；offline 时 retry 内部 no-op。
      void (async () => {
        await get().sweepProcessingCorpses()
        await get().retryFailedEntries()
      })().catch((e) => console.error('[store] ai queue boot pass failed', e))
    } catch (e) {
      // D9: 载入失败保持空状态（不再 seed 兜底），标记已尝试避免反复重试（存储失败不阻断 UI）
      console.error('[store] hydrate failed', e)
      if (revision === getOwnerRevision()) set({ hydrated: true })
    }
  },
  rehydrate: async () => {
    // D9: importSampleData 后重读 Dexie。重置 hydrated 让 hydrate 跳过守卫全量重载。
    set({ hydrated: false })
    await get().hydrate()
  },
  startRecording: async (options) => {
    if (startingRecording || stoppingRecording || get().capture.recording || get().capture.saving) return
    const count = options?.speakerCount
    const recordingMeeting = options?.meeting
      ? count && Number.isInteger(count) && count >= 2 && count <= 100 ? { speakerCount: count } : {}
      : undefined
    startingRecording = true
    const revision = getOwnerRevision()
    const ownerId = getCurrentOwner()
    const initial = get().capture
    const draftId = initial.checkpointDraftId ?? initial.resumedDraftId ?? `draft-${crypto.randomUUID()}`
    const sessionId = crypto.randomUUID()
    set((s) => ({ capture: { ...s.capture, finalized: '', interim: '' } }))
    get().primeLocation()
    try {
      let recordingStartedAt: number | undefined
      let transcriptOnly = false
      await di.capture.startAudio({
        onStarted: (time, audio) => { recordingStartedAt = time; transcriptOnly = !audio },
        checkpoint: {
          sessionId,
          draftId,
          ownerId,
          baseParts: initial.parts,
          ...(recordingMeeting && { meeting: recordingMeeting }),
          title: initial.title,
          reflectionOf: initial.reflectionOf,
          location: initial.location,
        },
        onInterim: (t) => {
          if (getOwnerRevision() !== revision) return
          set((s) => ({ capture: { ...s.capture, interim: t } }))
          updateRecordingCheckpoint(sessionId, { interim: t })
        },
        onFinal: (t) => {
          if (getOwnerRevision() !== revision) return
          set((s) => ({ capture: { ...s.capture, finalized: s.capture.finalized + t, interim: '' } }))
          updateRecordingCheckpoint(sessionId, { finalized: get().capture.finalized, interim: '' })
        },
      })
      if (revision !== getOwnerRevision()) { await di.capture.stopAudio(); return }
      const canPauseRecording = !transcriptOnly && !!di.capture.canPauseAudio?.()
      set((s) => ({
        capture: { ...s.capture, recording: true, transcriptOnly, recordingMeeting, canPauseRecording, recordingPausedAt: undefined, recordingStartedAt: recordingStartedAt ?? Date.now(), recordingBookmarks: [], checkpointDraftId: draftId, recordingSessionId: sessionId },
      }))
      const active = get().capture
      updateRecordingCheckpoint(sessionId, { title: active.title, location: active.location })
    } catch (e) {
      if (revision !== getOwnerRevision()) return
      console.error('[store] startAudio failed', e)
      set((s) => ({ capture: { ...s.capture, recording: false, micDenied: true } }))
    } finally {
      startingRecording = false
    }
  },
  pauseRecording: () => {
    const { capture } = get()
    if (!capture.recording || !capture.canPauseRecording || stoppingRecording || capture.recordingPausedAt != null ||
        !capture.recordingSessionId || !di.capture.pauseAudio?.()) return false
    const now = Date.now()
    const finalized = capture.finalized + capture.interim
    set({ capture: { ...capture, recordingPausedAt: now, finalized, interim: '' } })
    updateRecordingCheckpoint(capture.recordingSessionId, {
      durationSec: Math.max(0.1, (now - (capture.recordingStartedAt ?? now)) / 1000), finalized, interim: '',
    })
    return true
  },
  resumeRecording: () => {
    const { capture } = get()
    const paused = capture.recordingPausedAt
    if (!capture.recording || stoppingRecording || paused == null || !di.capture.resumeAudio?.()) return false
    const recordingStartedAt = (capture.recordingStartedAt ?? paused) + Math.max(0, Date.now() - paused)
    set(state => ({ capture: { ...state.capture, recordingPausedAt: undefined, recordingStartedAt } }))
    return true
  },
  markRecording: () => {
    const { capture } = get()
    const { recordingSessionId, recordingStartedAt, recordingBookmarks = [] } = capture
    if (stoppingRecording || !capture.recording || capture.recordingPausedAt != null || capture.transcriptOnly || recordingStartedAt == null || !recordingSessionId ||
        recordingBookmarks.length >= MAX_BOOKMARKS) return
    const second = Math.floor((Date.now() - recordingStartedAt) / 1000)
    if (second <= (recordingBookmarks.at(-1) ?? -1)) return
    const bookmarks = [...recordingBookmarks, second]
    set({ capture: { ...capture, recordingBookmarks: bookmarks } })
    updateRecordingCheckpoint(recordingSessionId, { bookmarks })
  },
  undoRecordingMark: () => {
    const { capture } = get()
    if (stoppingRecording || !capture.recording || !capture.recordingSessionId || !capture.recordingBookmarks?.length) return
    const bookmarks = capture.recordingBookmarks.slice(0, -1)
    set({ capture: { ...capture, recordingBookmarks: bookmarks } })
    updateRecordingCheckpoint(capture.recordingSessionId, { bookmarks })
  },
  stopRecording: () => {
    if (stoppingRecording) return stoppingRecording
    if (!get().capture.recording) return Promise.resolve()
    const revision = getOwnerRevision()
    const recordingSessionId = get().capture.recordingSessionId
    stoppingRecording = (async () => {
      let result: Awaited<ReturnType<typeof di.capture.stopAudio>> | undefined
      let failure: unknown
      try {
        result = await di.capture.stopAudio()
      } catch (e) {
        failure = e
      }
      const cur = get().capture
      if (!cur.recording || revision !== getOwnerRevision()) return
      const transcript = (cur.finalized + cur.interim).trim()
      if (recordingSessionId) {
        updateRecordingCheckpoint(recordingSessionId, {
          durationSec: result?.durationSec ?? 0.1,
          finalized: cur.finalized,
          interim: cur.interim,
          title: cur.title,
          location: cur.location,
        })
      }
      if (result?.blob?.size) {
        // Rounding down could discard a mark made in the final fractional second.
        const bookmarks = normalizeBookmarks(cur.recordingBookmarks, result.durationSec)
        const durationSec = Math.max((bookmarks.at(-1) ?? 0) + 1, Math.round(result.durationSec))
        get().addPart({
          type: 'audio', ref: result.ref, durationSec, ...(bookmarks.length ? { bookmarks } : {}),
          transcript, mime: result.mime, mediaType: 'audio',
          ...(cur.recordingMeeting && { meeting: cur.recordingMeeting }),
        }, result.blob)
      } else if (transcript) {
        get().addPart({ type: 'text', content: transcript, mediaType: 'text' })
      }
      set((s) => ({ capture: { ...s.capture, recording: false, finalized: '', interim: '', recordingSessionId: undefined, transcriptOnly: undefined, recordingMeeting: undefined, canPauseRecording: undefined, recordingPausedAt: undefined, recordingStartedAt: undefined, recordingBookmarks: undefined } }))
      if (!result?.blob?.size && !transcript) throw failure ?? new Error('No audio was captured')
    })().finally(() => { stoppingRecording = undefined })
    return stoppingRecording
  },
  finishSave: async () => {
    const capture = get().capture
    if (capture.saving || capture.recording || capture.parts.length === 0) return false
    const ownerRevision = getOwnerRevision()
    const ownerId = getCurrentOwner()
    const checkpointDraftId = capture.checkpointDraftId
    const saveRevision = ++captureSaveRevision
    const isCurrent = () => ownerRevision === getOwnerRevision() && saveRevision === captureSaveRevision
    set({ capture: { ...capture, saving: true } })
    const now = new Date().toISOString()
    const entry: Entry = {
      id: crypto.randomUUID(), ownerId,
      createdAt: now,
      updatedAt: now,
      status: 'processing',
      title: capture.title?.trim() || undefined,
      ...(capture.reflectionOf && focusedEntries([capture.reflectionOf], get().entries) && { reflectionOf: capture.reflectionOf }),
      parts: capture.parts,
      location: capture.location,
    }
    try {
      if (capture.parts.some((part) => captureMedia.has(part))) await persistCaptureParts(capture.parts)
      if (!isCurrent()) return false
      await di.storage.saveEntry(entry)
    } catch (e) {
      console.error('[store] saveEntry failed', e)
      if (isCurrent()) set((s) => ({ capture: { ...s.capture, saving: false } }))
      return false
    }

    if (!isCurrent()) return false
    // The persisted draft is recoverable until the entry has been committed.
    const draftId = capture.resumedDraftId
    if (draftId) {
      try {
        if (capture.resumedUpdatedAt) await di.storage.deleteDraft(draftId, capture.resumedUpdatedAt)
        else await di.storage.deleteDraft(draftId)
        if (isCurrent()) set((s) => ({ drafts: s.drafts.filter((d) => d.id !== draftId) }))
      } catch (e) {
        console.error('[store] deleteDraft(resumed) failed', e)
      }
    }
    if (checkpointDraftId) {
      await deleteRecordingCheckpointsForDraft(checkpointDraftId, ownerId)
        .catch((e) => console.error('[store] clear recording checkpoint failed', e))
    }
    if (!isCurrent()) return false
    set((s) => ({
      capture: s.capture.saving && s.capture.parts === capture.parts
        ? emptyDraft
        : s.capture.saving
          ? { ...s.capture, saving: false, parts: s.capture.parts.filter((part) => !capture.parts.includes(part)), resumedDraftId: undefined, resumedUpdatedAt: undefined }
          : s.capture,
      entries: [entry, ...s.entries.filter((item) => item.id !== entry.id)],
      justSaved: true,
    }))
    void get().processEntry(entry.id, true)
    return true
  },
  denyMic: () => set((s) => ({ capture: { ...s.capture, micDenied: true, recording: false } })),
  allowMic: () => set((s) => ({ capture: { ...s.capture, micDenied: false } })),
  addPart: (p, blob) => {
    if (p.type !== 'text' && blob) {
      captureMedia.set(p, { ref: p.ref, blob })
      // Start early for preview. Keep failed blobs in memory for the next save.
      void persistCaptureMedia(p)?.catch(() => {})
    }
    set((s) => ({ capture: { ...s.capture, parts: [...s.capture.parts, p] } }))
  },
  setCaptureParts: (parts) => {
    const capture = get().capture
    if (capture.saving) return
    // Metadata edits replace an object while the original Blob may still need
    // its first write or a retry. Keep the write tied to this draft and ref.
    const pending = new Map<string, MediaWrite>()
    for (const old of capture.parts) {
      const write = captureMedia.get(old)
      if (write && !write.saved) pending.set(write.ref, write)
    }
    for (const part of parts) {
      const write = part.type !== 'text' && pending.get(part.ref)
      if (write) captureMedia.set(part, write)
    }
    set({ capture: { ...capture, parts, hasLocalInput: true } })
  },
  noteCaptureInput: () => {
    const capture = get().capture
    if (!capture.hasLocalInput) set({ capture: { ...capture, hasLocalInput: true } })
  },
  clearDraft: () => {
    draftLoadRevision++
    captureSaveRevision++
    // 内存草稿清空 + 若续自某草稿则删该 Dexie 行（避免清空后下次又恢复）。
    const capture = get().capture
    const { resumedDraftId: draftId, resumedUpdatedAt, checkpointDraftId } = capture
    const ownerId = getCurrentOwner()
    const revision = getOwnerRevision()
    set({ capture: emptyDraft })
    if (checkpointDraftId && !capture.recording) {
      void deleteRecordingCheckpointsForDraft(checkpointDraftId, ownerId)
        .catch((e) => console.error('[store] clear recording checkpoint failed', e))
    }
    if (draftId) {
      void di.storage.deleteDraft(draftId, resumedUpdatedAt)
        .then(() => {
          if (getOwnerRevision() === revision) set((st) => ({ drafts: st.drafts.filter((d) => d.id !== draftId) }))
        })
        .catch((e) => console.error('[store] clearDraft deleteDraft failed', e))
    }
  },
  saveDraft: async () => {
    const capture = get().capture
    if (capture.saving || capture.recording || capture.parts.length === 0) return false
    const ownerRevision = getOwnerRevision()
    const ownerId = getCurrentOwner()
    const checkpointDraftId = capture.checkpointDraftId
    const saveRevision = ++captureSaveRevision
    const isCurrent = () => ownerRevision === getOwnerRevision() && saveRevision === captureSaveRevision
    set({ capture: { ...capture, saving: true } })
    const now = new Date().toISOString()
    const id = capture.resumedDraftId ?? checkpointDraftId ?? `draft-${crypto.randomUUID()}`
    const existing = get().drafts.find((d) => d.id === id)
    let draft: Draft = {
      id,
      parts: capture.parts,
      title: capture.title,
      reflectionOf: capture.reflectionOf,
      location: capture.location,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    let preserved: Draft | undefined
    try {
      if (capture.parts.some((part) => captureMedia.has(part))) await persistCaptureParts(capture.parts)
      if (!isCurrent()) return false
      const result = await di.storage.saveDraft(draft, capture.resumedUpdatedAt)
      draft = result?.saved ?? draft
      preserved = result?.preserved
      if (checkpointDraftId) {
        await deleteRecordingCheckpointsForDraft(checkpointDraftId, ownerId)
          .catch((e) => console.error('[store] clear recording checkpoint failed', e))
      }
    } catch (e) {
      console.error('[store] saveDraft failed', e)
      if (isCurrent()) set((s) => ({ capture: { ...s.capture, saving: false } }))
      return false
    }
    if (!isCurrent()) return false
    set((s) => ({
      capture: s.capture.saving
        ? { ...s.capture, saving: false, resumedDraftId: draft.id, resumedUpdatedAt: draft.updatedAt, checkpointDraftId: undefined }
        : s.capture,
      drafts: [draft, ...(preserved ? [preserved] : []), ...s.drafts.filter(d => d.id !== id && d.id !== draft.id)],
    }))
    return true
  },
  loadDraft: async (id) => {
    const initial = get().capture
    if (initial.recording || initial.saving) return
    if (!id && (initial.parts.length > 0 || initial.title || initial.reflectionOf || initial.hasLocalInput)) return
    const revision = id ? ++draftLoadRevision : draftLoadRevision
    const draft = id ? await di.storage.getDraft(id) : (await di.storage.listDrafts())[0]
    if (draftLoadRevision !== revision || get().capture !== initial || !draft?.parts.length) return
    set({ capture: { ...emptyDraft, parts: draft.parts, title: draft.title, reflectionOf: draft.reflectionOf, location: draft.location,
      resumedDraftId: draft.id, resumedUpdatedAt: draft.updatedAt } })
  },
  deleteDraft: async (id) => {
    // 丢弃一条草稿。若该草稿正被 capture 续着（resumedDraftId===id），同步清 capture。
    const revision = getOwnerRevision()
    const initial = get().capture
    const expected = initial.resumedDraftId === id ? initial.resumedUpdatedAt : get().drafts.find(d => d.id === id)?.updatedAt
    await di.storage.deleteDraft(id, expected)
    if (revision !== getOwnerRevision()) return
    set((s) => {
      const cap = s.capture === initial && s.capture.resumedDraftId === id ? emptyDraft : s.capture
      return { drafts: s.drafts.filter((d) => d.id !== id), capture: cap }
    })
    if (getCurrentOwner() === 'local' && initial.resumedDraftId === id) await collectUnusedMedia('local', di.storage)
  },
  beginReflection: async id => {
    const revision = getOwnerRevision()
    const current = () => revision === getOwnerRevision() && !!focusedEntries([id], get().entries)
    const initial = get().capture
    if (!current() || initial.recording || initial.saving || startingRecording || stoppingRecording) return false
    if (initial.reflectionOf === id) return true
    // Keep the user's current work in Drafts. Never relabel it as a reply,
    // and never clear an unsaved title, an active microphone or new input.
    if (initial.parts.length) {
      if (!initial.parts.some(part => part.type !== 'text' || part.content.trim())) {
        if (initial.title || initial.resumedDraftId || initial.checkpointDraftId) return false
      } else if (!await get().saveDraft() || !current()) return false
      const saved = get().capture
      if (saved.parts !== initial.parts || saved.title !== initial.title || saved.recording || saved.saving) return false
    } else if (initial.title || initial.resumedDraftId) return false
    draftLoadRevision++
    set({ capture: { ...emptyDraft, reflectionOf: id } })
    return true
  },
  setFavorite: (id, on) => changeLibrary({ type: 'star', id, on }, updates =>
    set(s => ({ entries: s.entries.map(e => updates.get(e.id) ?? e) }))),
  editProject: change => changeLibrary(change, updates =>
    set(s => ({ entries: s.entries.map(e => updates.get(e.id) ?? e) }))),
  trashEntry: async (id) => {
    cancelMeeting(id)
    // 软删：从 entries 移到 trashed（deletedAt=now）。关联 pending/snoozed 提醒先 cancel timeout（条目进回收站不 fire）。
    const revision = getOwnerRevision()
    const saved = await di.storage.trashEntry(id)
    if (revision !== getOwnerRevision()) return
    const linked = get().reminders.filter(r => linkedTo(r, id))
    linked.forEach((r) => { if (r.status === 'pending' || r.status === 'snoozed') clearScheduledTimeout(r.id) })
    set((s) => {
      const moved = s.entries.find((e) => e.id === id) ?? s.privateEntries.find((e) => e.id === id)
      if (!moved) return s
      summaryCache.clearEntryPeriods(moved.createdAt)
      const wasPrivate = !!moved.privateAt
      const trashed = wasPrivate || saved?.privateAt ? s.trashed :
        [saved ?? { ...moved, deletedAt: new Date().toISOString() }, ...s.trashed]
      return {
        entries: s.entries.filter((e) => e.id !== id),
        aggregates: s.aggregates.filter(a => !a.entryIds.includes(id)),
        privateEntries: s.privateEntries.filter((e) => e.id !== id),
        privateCount: wasPrivate ? Math.max(0, s.privateCount - 1) : s.privateCount,
        reminders: s.reminders.filter(r => !linkedTo(r, id)),
        firingReminder: linked.some(r => r.id === s.firingReminder?.reminderId) ? null : s.firingReminder,
        pendingReminder: s.pendingReminder?.entryId === id ? null : s.pendingReminder,
        trashed: trashed.sort((a, b) => new Date(b.deletedAt!).getTime() - new Date(a.deletedAt!).getTime()),
      }
    })
  },
  recoverEntry: async (id) => {
    // 从回收站恢复：清 deletedAt，移回 entries（按 createdAt 时序位）。重 arm 关联提醒（scheduleReminders）。
    const revision = getOwnerRevision()
    const saved = await di.storage.recoverEntry(id)
    if (revision !== getOwnerRevision()) return
    const reminders = await di.storage.listReminders()
    if (revision !== getOwnerRevision()) return
    set((s) => {
      const found = s.trashed.find((e) => e.id === id)
      if (!found) return s
      const rest = { ...(saved ?? found) }
      delete rest.deletedAt
      if (rest.privateAt) {
        const privateEntries = s.privateUnlocked
          ? [...s.privateEntries, rest].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
          : s.privateEntries
        return {
          trashed: s.trashed.filter((e) => e.id !== id),
          privateEntries,
          privateCount: s.privateCount + 1,
        }
      }
      const entries = [...s.entries, rest].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      return { trashed: s.trashed.filter((e) => e.id !== id), entries, reminders }
    })
    scheduleReminders()
  },
  setupPrivatePasscode: async (passcode) => {
    const revision = getOwnerRevision()
    await setPrivatePasscode(passcode)
    if (revision !== getOwnerRevision()) return
    const privateEntries = (await di.storage.listPrivateEntries?.()) ?? []
    if (revision !== getOwnerRevision()) return
    const aiPairs = await Promise.all(
      privateEntries.map((e) => di.storage.getEntryAi(e.id).then((ai) => (ai ? [e.id, ai] as const : null))),
    )
    if (revision !== getOwnerRevision()) return
    set((s) => ({
      privateHasPasscode: true,
      privateUnlocked: true,
      privateEntries,
      privateCount: privateEntries.length,
      aiByEntry: { ...s.aiByEntry, ...Object.fromEntries(aiPairs.filter(Boolean) as [string, EntryAi][]) },
    }))
  },
  unlockPrivate: async (passcode) => {
    const revision = getOwnerRevision()
    const ok = await verifyPrivatePasscode(passcode)
    if (!ok || revision !== getOwnerRevision()) return false
    const privateEntries = (await di.storage.listPrivateEntries?.()) ?? []
    if (revision !== getOwnerRevision()) return false
    const aiPairs = await Promise.all(
      privateEntries.map((e) => di.storage.getEntryAi(e.id).then((ai) => (ai ? [e.id, ai] as const : null))),
    )
    if (revision !== getOwnerRevision()) return false
    set((s) => ({
      privateUnlocked: true,
      privateEntries,
      privateCount: privateEntries.length,
      aiByEntry: { ...s.aiByEntry, ...Object.fromEntries(aiPairs.filter(Boolean) as [string, EntryAi][]) },
    }))
    return true
  },
  changePrivatePasscode: async (oldPasscode, newPasscode) => {
    const ok = await verifyPrivatePasscode(oldPasscode)
    if (!ok) return false
    await setPrivatePasscode(newPasscode)
    return true
  },
  lockPrivate: () => {
    set((s) => {
      if (!s.privateUnlocked && s.privateEntries.length === 0) return s
      const privateIds = new Set(s.privateEntries.map((e) => e.id))
      const aiByEntry = Object.fromEntries(Object.entries(s.aiByEntry).filter(([id]) => !privateIds.has(id)))
      return { privateUnlocked: false, privateEntries: [], aiByEntry }
    })
  },
  moveToPrivate: async (id) => {
    cancelMeeting(id)
    const revision = getOwnerRevision()
    const updated = await di.storage.setEntryPrivate?.(id, true)
    if (!updated || revision !== getOwnerRevision()) return false
    chatAnswerCache.clear()
    summaryCache.clearEntryPeriods(updated.createdAt)
    for (const r of get().reminders) {
      if (linkedTo(r, id) && (r.status === 'pending' || r.status === 'snoozed')) clearScheduledTimeout(r.id)
    }
    set((s) => {
      const wasInEntries = s.entries.some((e) => e.id === id)
      const entries = s.entries.filter((e) => e.id !== id)
      const privateEntries = s.privateUnlocked
        ? [updated, ...s.privateEntries.filter((e) => e.id !== id)].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        : s.privateEntries
      const aiByEntry = s.privateUnlocked
        ? s.aiByEntry
        : Object.fromEntries(Object.entries(s.aiByEntry).filter(([k]) => k !== id))
      return {
        entries,
        privateEntries,
        aggregates: s.aggregates.filter(a => !a.entryIds.includes(id)),
        privateCount: wasInEntries ? s.privateCount + 1 : Math.max(s.privateCount, privateEntries.length),
        aiByEntry,
        reminders: s.reminders.filter(r => !linkedTo(r, id)),
        firingReminder: s.reminders.some(r => linkedTo(r, id) && r.id === s.firingReminder?.reminderId) ? null : s.firingReminder,
        pendingReminder: s.pendingReminder?.entryId === id ? null : s.pendingReminder,
      }
    })
    return true
  },
  moveFromPrivate: async (id) => {
    const revision = getOwnerRevision()
    const updated = await di.storage.setEntryPrivate?.(id, false)
    if (!updated || revision !== getOwnerRevision()) return false
    const [ai, reminders] = await Promise.all([
      di.storage.getEntryAi(id),
      di.storage.listReminders(),
    ])
    if (revision !== getOwnerRevision()) return false
    chatAnswerCache.clear()
    summaryCache.clearEntryPeriods(updated.createdAt)
    set((s) => ({
      privateEntries: s.privateEntries.filter((e) => e.id !== id),
      privateCount: Math.max(0, s.privateCount - 1),
      entries: [updated, ...s.entries.filter((e) => e.id !== id)].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
      aiByEntry: ai ? { ...s.aiByEntry, [id]: ai } : s.aiByEntry,
      reminders,
    }))
    scheduleReminders()
    return true
  },
  deletePrivateEntry: async (id) => {
    const revision = getOwnerRevision()
    const existing = get().privateEntries.find((e) => e.id === id)
    if (!existing) return
    const linked = get().reminders.filter(r => linkedTo(r, id))
    await Promise.all(
      linked.map(async (r) => {
        clearScheduledTimeout(r.id)
        await di.storage.deleteReminder(r.id)
      }),
    )
    await di.storage.deleteEntry(id, { deletedAt: existing.deletedAt, updatedAt: existing.updatedAt })
    if (revision !== getOwnerRevision()) return
    set((s) => ({
      privateEntries: s.privateEntries.filter((e) => e.id !== id),
      privateCount: Math.max(0, s.privateCount - 1),
      aiByEntry: Object.fromEntries(Object.entries(s.aiByEntry).filter(([k]) => k !== id)),
      reminders: s.reminders.filter(r => !linkedTo(r, id)),
    }))
  },
  clearJustSaved: () => set({ justSaved: false }),
  dismissPendingReminder: () => set({ pendingReminder: null }),
  // D20: 到点弹窗 show/dismiss。showFiringReminder 由 reminderFire.ts 的 fire handler
  // 调用（payload 来自原生 listener 或 web webNotify）。dismiss 由弹窗组件按钮/遮罩点击。
  showFiringReminder: (p) => set({ firingReminder: p }),
  dismissFiringReminder: () => set({ firingReminder: null }),
  setOnline: (v) => set({ online: v }),
  setSettings: (patch) => {
    const next = { ...get().settings, ...patch }
    set({ settings: next })
    void di.storage.saveSettings(next).catch((e) => console.error('[store] saveSettings failed', e))
    // i18n：切语言 → 同步 currentLang 单例（t()/提示词构建读它），useT 订阅 settings.language 触发重渲。
    if (patch.language) setCurrentLang(patch.language)
  },
  setLlmConfig: (url, model, key) => {
    const cur = get().settings
    // D8: key 清空 → apiKeyRef 置 undefined + 删 localStorage 行。否则旧 key 残留、UI 仍显「已配置」、XSS 可读旧值。
    const next = { ...cur, llmUrl: url, llmModel: model, apiKeyRef: key ? 'llm:key' : undefined }
    set({ settings: next })
    void di.storage.saveSettings(next).catch((e) => console.error('[store] saveSettings failed', e))
    if (key) void di.secrets.set('llm:key', key).catch((e) => console.error('[store] setLlmKey failed', e))
    else void di.secrets.delete('llm:key').catch((e) => console.error('[store] deleteLlmKey failed', e))
  },
  setSttConfig: (model, key) => {
    const cur = get().settings
    // D8: 同 setLlmConfig——清空时删 secret + 清 ref。
    const next = { ...cur, sttModel: model, sttKeyRef: key ? 'stt:key' : undefined }
    set({ settings: next })
    void di.storage.saveSettings(next).catch((e) => console.error('[store] saveSettings failed', e))
    if (key) void di.secrets.set('stt:key', key).catch((e) => console.error('[store] setSttKey failed', e))
    else void di.secrets.delete('stt:key').catch((e) => console.error('[store] deleteSttKey failed', e))
  },
  setGeocodingConfig: (key) => {
    // D24: 高德反向地理编码 BYOK Key。清空 → 删 secret + 清 ref（回落 Nominatim）。
    const cur = get().settings
    const next = { ...cur, geocodingKeyRef: key ? 'geocoding:key' : undefined }
    set({ settings: next })
    void di.storage.saveSettings(next).catch((e) => console.error('[store] saveSettings failed', e))
    if (key) void di.secrets.set('geocoding:key', key).catch((e) => console.error('[store] setGeocodingKey failed', e))
    else void di.secrets.delete('geocoding:key').catch((e) => console.error('[store] deleteGeocodingKey failed', e))
  },
  setSearchConfig: (key) => {
    // 能力大补（2026-09-29）：Tavily 网络搜索 BYOK Key。镜像 setGeocodingConfig——
    // 清空 → 删 secret + 清 ref（问 AI 搜索意图友好降级）。
    const cur = get().settings
    const next = { ...cur, searchKeyRef: key ? 'search:key' : undefined }
    set({ settings: next })
    void di.storage.saveSettings(next).catch((e) => console.error('[store] saveSettings failed', e))
    if (key) void di.secrets.set('search:key', key).catch((e) => console.error('[store] setSearchKey failed', e))
    else void di.secrets.delete('search:key').catch((e) => console.error('[store] deleteSearchKey failed', e))
  },
  setKeySource: (source) => {
    const account = useAccountStore.getState().account
    if (source === 'builtin' && (!account || account.type === 'guest')) return
    const next = { ...get().settings, keySource: source }
    set({ settings: next })
    void di.storage.saveSettings(next).catch((e) => console.error('[store] saveSettings failed', e))
  },
  processEntry: async (entryId, isFresh) => {
    // §4：STT 失败原因收集——per-part try/catch 默认吞错，classify 因「无文本」失败时，
    // 外层 catch 据此顶用 STT 原始错误（额度/转码/超时）而非误导性的「无文本」。
    // 在 try 之前声明：catch 块需读取；每次 processEntry 调用需 fresh 一份。
    let sttFailedError: string | undefined
    const revision = getOwnerRevision()
    const isCurrent = () => revision === getOwnerRevision()
    const activeKey = `${revision}:${entryId}`
    activeProcesses.set(activeKey, (activeProcesses.get(activeKey) ?? 0) + 1)
    // Network work happens outside the transaction. Merge its result only into
    // the matching, still-live note. Never write a pre-request snapshot back.
    let analyzed: Entry | undefined
    let priorAi: EntryAi | undefined
    const patchCurrent = async (patch: (entry: Entry) => Promise<Partial<Entry> | undefined>) => {
      const updated = await di.storage.noteTransaction(async () => {
        const entry = await di.storage.getEntry(entryId)
        if (!isCurrent() || !entry || entry.deletedAt) return
        const changes = await patch(entry)
        if (!isCurrent() || !changes) return
        const next = { ...entry, ...changes, updatedAt: nextEntryTime(entry) }
        await di.storage.saveEntry(next)
        return next
      })
      if (isCurrent() && updated) {
        set(s => ({
          entries: s.entries.map(e => e.id === entryId ? updated : e),
          privateEntries: s.privateEntries.map(e => e.id === entryId ? updated : e),
        }))
        return updated
      }
    }
    const defer = async (reason: 'offline' | 'quota') => {
      await patchCurrent(async entry => {
        if (entry.privateAt || (entry.status === 'ready' && entry.aiId)) return
        if (entry.status === 'offline-pending' && entry.deferredReason === reason) return
        return { status: 'offline-pending', deferredReason: reason, processError: undefined }
      })
    }
    const sameAnalysis = async () => {
      const current = await di.storage.getEntryAi(entryId)
      return current?.id === priorAi?.id && current?.version === priorAi?.version
    }
    try {
      // D13: 后置回填地点地址。capture 屏的 enrichLocation effect 只更新 Zustand
      // capture.location，保存后 navigate('/') → capture 卸载 → effect cleanup
      // cancelled=true，Nominatim 返回被丢弃，entry 以纯 lat/lng 落库。此处对已落库
      // entry 的无 address location 做回填（await 串行，避免与 STT/classify 的 saveEntry
      // 并发覆盖）。不阻塞 finishSave（processEntry 是 fire-and-forget）；失败只 warn
      // 不影响后续 STT/classify（enrichLocation 内部已 catch 返原 loc，此处双保险）。
      const fresh0 = await di.storage.getEntry(entryId)
      if (!isCurrent() || !fresh0 || fresh0.deletedAt || fresh0.privateAt) return
      if (!get().online) {
        await defer('offline')
        return
      }
      if (fresh0.parts.some(isPendingMeeting)) {
        if (!await processMeetings(fresh0, patchCurrent) || !isCurrent()) return
      }
      priorAi = await di.storage.getEntryAi(entryId)
      if (!isCurrent()) return
      if (fresh0.location && !fresh0.location.address) {
        try {
          const geoKey = (await di.secrets.get('geocoding:key')) ?? undefined
          const enriched = await enrichLocation(fresh0.location, { key: geoKey })
          if (!isCurrent()) return
          if (enriched.address) {
            await patchCurrent(async entry => {
              const loc = entry.location
              if (!loc || loc.address || loc.lat !== enriched.lat || loc.lng !== enriched.lng) return
              return { location: { ...loc, address: enriched.address } }
            })
          }
        } catch (e) {
          console.warn('[store] enrichLocation backfill failed', e)
        }
      }
      // STT 终稿（保存后）：paraformer 重写音频/视频 transcript，比 WebSpeech live 预览准。
      // 无 stt:key → 跳过整步（用 WebSpeech 预览文本分类即可）；单 part 失败 → 回退预览文本，不阻断分类。
      // D25: 重试（isFresh=false）时不得覆盖已有 transcript——用户可能已手动编辑过转写文本，
      // 重跑 STT 会把手工修订抹掉（"手动编辑之后没有保存"的根因）。仅对新条目（isFresh）做
      // 预览→终稿升级，重试时只补 transcribe 缺失的 part（transcript 为空才跑）。
      if (!isCurrent()) return
      const settings = await di.storage.getSettings()
      const session = useAccountStore.getState().session
      // Local recording is independent of AI quota. Avoid uploading the
      // original when we already know the service cannot process it.
      const quota = settings.keySource === 'builtin' ? useQuotaStore.getState().quota : null
      const known = quota && Date.parse(quota.resetAt) > Date.now() ? quota : null
      let waitingForSpeech = false
      const shouldStt = (settings.keySource ?? 'byok') === 'byok'
        ? !!(await di.secrets.get('stt:key'))
        : !!session
      if (!isCurrent()) return
      if (shouldStt) {
        const fresh = await di.storage.getEntry(entryId)
        if (!isCurrent()) return
        if (fresh && !fresh.deletedAt && !fresh.privateAt) {
          const transcripts = new Map<string, { before?: string; after: string }>()
          // 内置服务同账号同时只接收一次转写。照片没有音轨，绝不送到转写服务。
          for (const p of fresh.parts) {
            if (p.type === 'text' || (p.type === 'video' && isPhotoPart(p))) continue
            // Meetings must never be sent to a second speech provider.
            if (p.type === 'audio' && p.meeting) continue
            if (!isFresh && p.transcript) continue
            if (known && known.sttLimitSec >= 0 && known.sttUsedSec >= known.sttLimitSec) {
              if (!p.transcript?.trim()) waitingForSpeech = true
              continue
            }
            if (!isCurrent()) return
            try {
              const text = await di.stt.transcribe(p.ref)
              if (!text) { sttFailedError ??= 'STT 转写为空'; continue }
              transcripts.set(p.ref, { before: p.transcript, after: text })
            } catch (e) {
              if (settings.keySource === 'builtin' && e instanceof Error && /^(AUTH|QUOTA)_429/.test(e.message)) {
                if (!p.transcript?.trim()) waitingForSpeech = true
                continue
              }
              console.error('[store] stt failed for ' + p.ref, e)
              sttFailedError ??= e instanceof Error ? e.message : String(e)
            }
          }
          if (!isCurrent()) return
          if (transcripts.size) {
            await patchCurrent(async entry => {
              let changed = false
              const parts = entry.parts.map(p => {
                if (p.type === 'text' || (p.type === 'video' && isPhotoPart(p))) return p
                const result = transcripts.get(p.ref)
                if (!result || result.before !== p.transcript || result.after === p.transcript) return p
                changed = true
                return { ...p, transcript: result.after }
              })
              return changed ? { parts } : undefined
            })
          }
        }
      }
      if (!isCurrent()) return
      if (waitingForSpeech || (known && known.llmLimit >= 0 && known.llmUsed >= known.llmLimit)) {
        await defer('quota')
        return
      }
      analyzed = await di.storage.getEntry(entryId)
      if (!analyzed || analyzed.deletedAt || !isCurrent() || !await sameAnalysis() || !isCurrent()) return
      if (analyzed.privateAt) return
      const ai = keepCurated(await di.llm.classify(entryId), priorAi)
      if (!isCurrent()) return
      const [categories, tags] = await Promise.all([di.storage.listCategories(), di.storage.listTags()])
      if (!isCurrent()) return
      const updated = await patchCurrent(async entry => {
        if (!await sameAnalysis()) return
        if (!analyzed || (entry.updatedAt !== analyzed.updatedAt && !sameAnalyzedEntry(entry, analyzed))) {
          // An initial classification lost a race with a manual edit. Do not leave the
          // UI spinning or attach a summary of content that no longer exists.
          return entry.status === 'processing' ? { status: 'failed', processError: t('detail.reprocessFailed') } : undefined
        }
        await di.storage.saveEntryAi(ai)
        return { status: 'ready', aiId: ai.id, processError: undefined, deferredReason: undefined }
      })
      if (!updated || updated.status !== 'ready' || !isCurrent()) return
      set(s => ({
        aiByEntry: !updated.privateAt || s.privateUnlocked
          ? { ...s.aiByEntry, [entryId]: ai }
          : s.aiByEntry,
        categories,
        tags,
      }))
      if (updated.privateAt) return
      // P-B 增量嵌（2026-10-03）：classify 成功后后台嵌该条目；embed 缺席/失败静默。
      void embedEntryNow(updated, ai)
      // 保存后弹窗：仅新建条目（finishSave→isFresh=true）+ LLM 检出 reminderSuggestion 时置，
      // AppShell 渲全局 ReminderPopup 让用户即时确认。detail 的 reprocess 走 isFresh=false 不弹。
      if (isFresh && ai.reminderSuggestion) {
        set({ pendingReminder: { entryId, dueAt: ai.reminderSuggestion.dueAt, label: ai.reminderSuggestion.label } })
      }
      // 分类成功 → 先把当日聚合置 stale，再触发重算。processEntry 必须置 stale 才能穿过
      // recomputeAggregate 的 skip-when-fresh 守卫——新条目 genuinely 让当日摘要过期。
      // （scope-switch 路径不置 stale → 守卫正确跳过新鲜聚合，省付费 LLM 调用。）
      const dayRange = scopeRange('day', new Date())
      const existingDay = await di.storage.getAggregate('day', dayRange)
      if (!isCurrent()) return
      if (existingDay && !existingDay.stale) {
        const staleAg: Aggregate = { ...existingDay, stale: true }
        await di.storage.saveAggregate(staleAg)
        if (!isCurrent()) return
        set((s) => ({
          aggregates: s.aggregates.map((a) => (a.id === existingDay.id ? staleAg : a)),
        }))
      }
      void get().recomputeAggregate('day').catch((e) => console.error('[store] recomputeAggregate failed', e))
    } catch (e) {
      if (!isCurrent()) return
      if (!get().online) {
        await defer('offline')
        return
      }
      if (e instanceof Error && /^builtinLlm HTTP 429:.*(?:QUOTA_429|额度)/.test(e.message)) {
        await defer('quota')
        return
      }
      console.error('[store] processEntry failed', e)
      await patchCurrent(async entry => {
        if (analyzed && (entry.updatedAt !== analyzed.updatedAt || !await sameAnalysis()) && entry.status !== 'processing') return
        let errMsg = e instanceof Error ? e.message : String(e)
        if (sttFailedError && /无文本|empty|无可用/.test(errMsg)) errMsg = sttFailedError
        return { status: 'failed', processError: errMsg }
      })
    } finally {
      const remaining = (activeProcesses.get(activeKey) ?? 1) - 1
      if (remaining > 0) activeProcesses.set(activeKey, remaining)
      else activeProcesses.delete(activeKey)
    }
  },
  recomputeAggregate: async (scope, range, detailLevel) => {
    const ref = new Date()
    const dateKey = range ?? scopeRange(scope, ref)
    // Wave 3: detailLevel 默认取 settings.aggregateDetailLevel；level 变更视为过期需重算。
    const lvl = detailLevel ?? get().settings.aggregateDetailLevel ?? 3
    const inRange = entriesInRange(get().entries, scope, dateKey)
    if (inRange.length === 0) return
    const entryIds = inRange.map((e) => e.id)
    const owner = getOwnerRevision()
    const wasEdited = () => {
      if (owner !== getOwnerRevision()) return true
      const current = new Map(get().entries.map(e => [e.id, e]))
      if (inRange.every(e => {
        const live = current.get(e.id)
        return live && (live.updatedAt === e.updatedAt || sameAnalyzedEntry(live, e))
      })) return false
      set(s => ({ recalculating: { ...s.recalculating, [scope + ':' + dateKey]: false } }))
      return true
    }
    // Snapshot existing aggregate to restore on failure (avoid stuck-stale).
    const stored = await di.storage.getAggregate(scope, dateKey)
    if (wasEdited()) return
    const eligible = new Set(entryIds)
    const existing = stored && stored.entryIds.every(id => eligible.has(id)) ? stored : undefined
    // 新鲜即跳过：scope 切换/挂载不再每次打付费 LLM；processEntry 先置 stale 再触发，真过期仍重算。
    // Wave 3: detailLevel 变了也算过期——避免级别改了却显示旧级别摘要。
    if (existing && !existing.stale && (existing.detailLevel ?? 3) === lvl) return
    // D27: Dexie 聚合是别的 detailLevel（切换 3→4→3 回到 3）或 stale 时，查本 lvl 的 localStorage
    // 缓存——缓存按 detailLevel 分桶保留之前生成过的结果，命中即跳过付费 LLM，UI 用缓存秒开。
    // D18: stale 时缓存兜底亦在此——LLM 失败后 catch restore stale=true，但缓存里有上次成功摘要；
    // shouldRefresh 对 day scope 比较 entryCount：新条目仍重算，LLM 失败后 entryCount 未变 → 缓存
    // fresh → return 跳过，避免死循环「生成中」。
    {
      const count = inRange.length
      const cached = summaryCache.get(scope, dateKey, lvl)
      if (cached !== null && !summaryCache.shouldRefresh(scope, dateKey, count, lvl)) {
        return
      }
    }
    const recalcingKey = `${scope}:${dateKey}`
    // D9: in-flight 守卫——processEntry 与 summary onRegen 并发调同 scope+range 时，第二个直接 return，
    // 不发第二次付费 LLM 调用（结果会互相踩）。summary sweep 的 RECOMPUTE_CONCURRENCY=2 只限单 source 内并发，
    // 不防跨 source；此守卫补上跨 source。in-flight 完成后会 set 聚合结果，跳过者自然看到更新。
    if (get().recalculating[recalcingKey]) return
    // recalculating 与 stale 分离：in-flight 标记驱动 UI spinner；失败时清 in-flight、留 stale → 显「重新生成」而非永转（1b 修）。
    set((s) => ({ recalculating: { ...s.recalculating, [recalcingKey]: true } }))
    const prevStale = existing?.stale ?? false
    if (existing) {
      const staleAg: Aggregate = { ...existing, stale: true }
      await di.storage.saveAggregate(staleAg)
      set((s) => ({
        aggregates: s.aggregates.map((a) => (a.id === existing.id ? staleAg : a)),
      }))
    }
    try {
      // 传 existing?.id → 适配器复用同主键 → saveAggregate put 原地替换，避免孤儿 stale 行（重载后重复卡片）。
      const ag = await di.llm.aggregate(entryIds, scope, dateKey, lvl, existing?.id)
      if (wasEdited()) return
      await di.storage.saveAggregate(ag)
      if (wasEdited()) return
      set((s) => {
        // Replace any existing aggregate for this scope+range, else prepend.
        const rest = s.aggregates.filter(
          (a) => !(a.scope.type === scope && a.scope.range === dateKey),
        )
        return { aggregates: [ag, ...rest], recalculating: { ...s.recalculating, [recalcingKey]: false } }
      })
    } catch (e) {
      if (wasEdited()) return
      // 聚合失败只伤 AI 层——条目已分类落库，存储不受影响。
      // 恢复 existing 的 stale 状态 + 清 in-flight（避免卡在「重新生成中」永转）。
      console.error('[store] recomputeAggregate failed', e)
      if (existing) {
        const restored: Aggregate = { ...existing, stale: prevStale }
        await di.storage.saveAggregate(restored)
        set((s) => ({
          aggregates: s.aggregates.map((a) => (a.id === existing.id ? restored : a)),
          recalculating: { ...s.recalculating, [recalcingKey]: false },
        }))
      } else {
        set((s) => ({ recalculating: { ...s.recalculating, [recalcingKey]: false } }))
      }
    }
  },
  // ── 提醒 actions（Phase 9 Batch 2b · B5 · D4 重构）────────────────────
  createReminder: async (dueAt, label) => {
    const revision = getOwnerRevision()
    const r = await saveNewReminder(get, dueAt, label)
    if (revision !== getOwnerRevision()) return
    set(s => ({ reminders: [r, ...s.reminders] }))
    scheduleReminders()
  },
  createTaskReminder: async (message, line, dueAt, label) => {
    const revision = getOwnerRevision()
    const r = await saveNewReminder(get, dueAt, label, { message, line })
    if (revision !== getOwnerRevision() || reminderSources(r).some(id => !get().entries.some(e => e.id === id))) return
    set(s => ({ reminders: [r, ...s.reminders.filter(old => old.id !== r.id)] }))
    scheduleReminders()
  },
  confirmReminder: async (entryId, dueAt, label) => {
    const revision = getOwnerRevision()
    const checkSource = () => {
      if (revision !== getOwnerRevision() || !get().entries.some(e => e.id === entryId && !e.privateAt && !e.deletedAt)) {
        throw new Error('Source unavailable')
      }
    }
    checkSource()
    // Q4：首次确认提醒时请求通知权限（情境相关，不无脑弹）。
    // permissionRequested flag 保证只问一次；denied 后不再骚扰，notify 走 toast 降级。
    // D4: 走 di.localNotifications（原生 requestPermissions / web Notification.requestPermission）
    // D4 修复：await requestPermission 检查返回值——未授权仍落库 Reminder 但 warn（不阻塞）。
    // E2：权限一次性请求块随调度簇迁至 reminderScheduler（原内联块逐字提取，行为一致）。
    await requestReminderPermissionOnce()
    checkSource()
    const r: Reminder = {
      id: crypto.randomUUID(),
      entryId,
      ...reminderValues(dueAt, label),
      status: 'pending',
      createdAt: new Date().toISOString(),
    }
    await di.storage.saveReminder(r)
    if (revision !== getOwnerRevision()) return
    checkSource()
    // 确认即消费 suggestion：清掉 EntryAi 上的 reminderSuggestion，避免 reload 后卡片重现 → 重确认建重复 Reminder。
    // D11: await saveEntryAi（不再 fire-and-forget）——否则在途 processEntry 的 saveEntryAi(含原 suggestion) 会覆盖
    // cleared 版本 → suggestion 复活 → reload 后 ReminderConfirm 卡重现 → 可重确认建重复 Reminder。写失败只记日志
    // 不让 confirmReminder reject（Reminder 已落库是关键步，suggestion 清除是 cosmetic；reject 反致用户重试建重复）。
    // 深链直达 detail 时 hydrate 可能尚未载入 aiByEntry → 从 Dexie 取，确保 suggestion 仍被清掉。
    const ai = get().aiByEntry[entryId] ?? (await di.storage.getEntryAi(entryId))
    if (revision !== getOwnerRevision()) return
    if (ai && (ai.reminderSuggestion || !ai.todoDismissed)) {
      // 建 Reminder 即"已选择" → 同时清 suggestion 并置 todoDismissed，detail 三按钮卡
      // 不再重弹（仅靠清 suggestion 反满足 TodoConfirm 显示条件；持久旗标才是真护栏）。
      const cleared: EntryAi = { ...ai, reminderSuggestion: undefined, todoDismissed: true }
      try {
        await di.storage.saveEntryAi(cleared)
        if (revision !== getOwnerRevision() || !get().entries.some(e => e.id === entryId)) return
        set((s) => ({ aiByEntry: { ...s.aiByEntry, [entryId]: cleared } }))
      } catch (e) {
        console.error('[store] clear reminderSuggestion failed', e)
      }
    }
    if (revision !== getOwnerRevision() || !get().entries.some(e => e.id === entryId)) return
    set((s) => ({ reminders: [r, ...s.reminders] }))
    scheduleReminders()
  },
  dismissReminder: async (id) => {
    const revision = getOwnerRevision()
    await di.storage.deleteReminder(id)
    if (revision !== getOwnerRevision()) return
    clearScheduledTimeout(id)
    set(s => ({
      reminders: s.reminders.filter(x => x.id !== id),
      firingReminder: s.firingReminder?.reminderId === id ? null : s.firingReminder,
    }))
  },
  snoozeReminder: async (id, minutes) => {
    const revision = getOwnerRevision()
    const cur = get().reminders.find(x => x.id === id)
    if (!cur || !Number.isFinite(minutes) || minutes <= 0) return
    const base = Math.max(Date.now(), new Date(cur.dueAt).getTime())
    const snoozed: Reminder = {
      ...cur,
      dueAt: new Date(base + minutes * 60_000).toISOString(),
      status: 'snoozed',
    }
    await di.storage.saveReminder(snoozed)
    if (revision !== getOwnerRevision()) return
    clearScheduledTimeout(id)
    set(s => ({
      reminders: s.reminders.map(x => x.id === id ? snoozed : x),
      firingReminder: s.firingReminder?.reminderId === id ? null : s.firingReminder,
    }))
    scheduleReminders()
  },
  editReminder: async (id, dueAt, label) => {
    const revision = getOwnerRevision()
    const cur = get().reminders.find(x => x.id === id)
    if (!cur || (cur.status !== 'pending' && cur.status !== 'snoozed')) throw new Error('Reminder unavailable')
    const updated: Reminder = { ...cur, ...reminderValues(dueAt, label) }
    // Keep the existing alarm armed if persistence fails.
    await di.storage.saveReminder(updated)
    if (revision !== getOwnerRevision()) return
    clearScheduledTimeout(id)
    set(s => ({ reminders: s.reminders.map(x => x.id === id ? updated : x) }))
    scheduleReminders()
  },
  // ── Wave 1 core actions（屏层纯消费，不碰 store.ts）─────────────────────
  saveCategory: async (cat) => {
    const existing = get().categories.find((c) => c.slug === cat.slug)
    const aliases = existing && existing.label !== cat.label
      ? [...new Set([...cat.aliases, existing.label])]
      : cat.aliases
    const saved: Category = { ...cat, aliases }
    await di.storage.saveCategory(saved)
    set((s) => {
      const exists = s.categories.some((c) => c.slug === saved.slug)
      return { categories: exists ? s.categories.map((c) => (c.slug === saved.slug ? saved : c)) : [...s.categories, saved] }
    })
  },
  mergeCategory: async (fromSlug, toSlug) => {
    if (!fromSlug || !toSlug || fromSlug === toSlug) return
    const revision = getOwnerRevision()
    const from = get().categories.find((c) => c.slug === fromSlug)
    const to = get().categories.find((c) => c.slug === toSlug)
    if (!from || !to) return
    const now = new Date().toISOString()
    const mergedTarget: Category = {
      ...to,
      aliases: [...new Set([...to.aliases, ...from.aliases, from.label, from.slug].filter((v) => v && v !== to.label))],
    }
    await di.storage.saveCategory(mergedTarget)
    if (revision !== getOwnerRevision()) return
    const affected = Object.values(get().aiByEntry).filter((ai) => ai.category === fromSlug)
    await Promise.all(
      affected.map(async (ai) => {
        const nextTags = from.label && !ai.tags.includes(from.label) ? [...ai.tags, from.label] : ai.tags
        const next: EntryAi = { ...ai, category: toSlug, tags: nextTags, version: ai.version + 1, createdAt: now }
        await di.storage.saveEntryAi(next)
        if (revision === getOwnerRevision()) {
          set((s) => ({ aiByEntry: { ...s.aiByEntry, [ai.entryId]: next } }))
        }
      }),
    )
    if (revision !== getOwnerRevision()) return
    await di.storage.deleteCategory(fromSlug)
    if (revision !== getOwnerRevision()) return
    set((s) => ({
      categories: s.categories
        .filter((c) => c.slug !== fromSlug)
        .map((c) => (c.slug === toSlug ? mergedTarget : c)),
    }))
  },
  primeLocation: () => {
    // 采集开始时取一次地点：recordLocation 关 + 尚未取到时触发；best-effort，失败/拒绝→ location 留 undefined。
    if (!get().settings.recordLocation) return
    if (get().capture.location) return
    const ownerRevision = getOwnerRevision()
    const draftRevision = draftLoadRevision
    const saveRevision = captureSaveRevision
    void di.capture.getLocation().then((loc) => {
      if (loc && ownerRevision === getOwnerRevision() && draftRevision === draftLoadRevision &&
        saveRevision === captureSaveRevision && get().settings.recordLocation && !get().capture.location) set((s) => ({ capture: { ...s.capture, location: loc } }))
    }).catch(() => {})
  },
  deleteCategory: async (slug) => {
    // 受影响条目：分类指向该 slug 的。重映射 category=''（未分类）而非删 AI 记录——保留 summary/tags/facets。
    const affected = Object.values(get().aiByEntry).filter((ai) => ai.category === slug)
    await Promise.all(
      affected.map(async (ai) => {
        const next: EntryAi = { ...ai, category: '', version: ai.version + 1, createdAt: new Date().toISOString() }
        await di.storage.saveEntryAi(next)
        set((s) => ({ aiByEntry: { ...s.aiByEntry, [ai.entryId]: next } }))
      }),
    )
    await di.storage.deleteCategory(slug)
    set((s) => ({ categories: s.categories.filter((c) => c.slug !== slug) }))
  },
  deleteEntry: async (id) => {
    const revision = getOwnerRevision()
    const linked = get().reminders.filter(r => linkedTo(r, id))
    // Storage removes linked reminders atomically with the confirmed deletion.
    const expected = get().trashed.find(entry => entry.id === id)
    if (!expected) throw new Error('Entry is no longer in trash')
    await di.storage.deleteEntry(id, expected)
    if (revision !== getOwnerRevision()) return
    for (const r of linked) clearScheduledTimeout(r.id)
    set((s) => ({
      entries: s.entries.filter((e) => e.id !== id),
      trashed: s.trashed.filter((e) => e.id !== id),
      aiByEntry: Object.fromEntries(Object.entries(s.aiByEntry).filter(([k]) => k !== id)),
      reminders: s.reminders.filter(r => !linkedTo(r, id)),
    }))
  },
  correctMeetingTurn: async (id, ref, index, expected, speaker, text) => {
    const entry = get().entries.find(e => e.id === id) ?? get().privateEntries.find(e => e.id === id)
    if (!entry || entry.deletedAt || (entry.privateAt && !get().privateUnlocked)) throw new Error(t('detail.editConflict'))
    const parts = correctTurn(entry, ref, index, expected, speaker, text)
    await get().updateEntry(id, { parts })
  },
  renameMeetingSpeaker: async (id, ref, speaker, name) => {
    const entry = get().entries.find(e => e.id === id) ?? get().privateEntries.find(e => e.id === id)
    if (!entry || entry.deletedAt || (entry.privateAt && !get().privateUnlocked)) throw new Error(t('detail.editConflict'))
    const parts = renameSpeaker(entry, ref, speaker, name)
    await get().updateEntry(id, { parts })
  },
  updateEntry: async (id, patch) => {
    // 手动编辑条目（如改文本/parts）：merge patch + bump updatedAt；id/createdAt 不变。
    const revision = getOwnerRevision()
    const snapshot = get().entries.find(e => e.id === id) ?? get().privateEntries.find(e => e.id === id)
    const result = await di.storage.noteTransaction(async () => {
      const storage = di.storage
      const cur = await storage.getEntry(id)
      if (!cur || cur.deletedAt || revision !== getOwnerRevision()) throw new Error('Entry unavailable')
      if (patch.parts && snapshot && revisionOf(cur.parts) !== revisionOf(snapshot.parts)) {
        throw new Error(t('detail.editConflict'))
      }
      if (cur.privateAt && !get().privateUnlocked) throw new Error(t('detail.editConflict'))
      const entry = { ...cur, ...patch, id, createdAt: cur.createdAt, updatedAt: nextEntryTime(cur) }
      if (patch.parts) {
        // A free-form transcript edit invalidates the timing. Never overwrite a
        // correction with old speaker text during a later rename or retry.
        entry.parts = patch.parts.map(p => {
          if (p.type !== 'audio' || !p.meeting) return p
          const before = cur.parts.find(old => old.type === 'audio' && old.ref === p.ref)
          if (before?.type !== 'audio' || p.transcript === before.transcript) return p
          if (p.meeting.turns?.length && (p.transcript === meetingTranscript(p.meeting, 'zh') ||
              p.transcript === meetingTranscript(p.meeting, 'en'))) return p
          const copy = { ...p }
          delete copy.meeting
          return copy
        })
      }
      const contentChanged = !!patch.parts && revisionOf(cur.parts) !== revisionOf(entry.parts)
      const stale: Aggregate[] = []
      let analysis: EntryAi | undefined
      if (contentChanged) {
        const mediaChanged = differentMedia(cur, entry)
        // A corrected attribution also retires earlier turns from AI context.
        // Keep unrelated photo analysis intact.
        if (mediaChanged || cur.parts.some(p => p.type === 'audio' && p.meeting && !entry.parts.some(
          n => n.type === 'audio' && n.ref === p.ref && n.transcript === p.transcript,
        ))) entry.mediaChangedAt = entry.updatedAt
        const previous = await storage.getEntryAi(id)
        if (previous) {
          analysis = nextAnalysis(restoreLegacyEdits(previous, cur), mediaChanged, entry.updatedAt)
          entry.aiId = analysis.id
          if (entry.status === 'processing') entry.status = 'ready'
          await storage.saveEntryAi(analysis)
        }
        await storage.invalidateEmbedding(id)
        for (const scope of ['day', 'week', 'month'] as const) {
          const aggregate = await storage.getAggregate(scope, scopeRange(scope, new Date(cur.createdAt)))
          if (aggregate) {
            const reset = { ...aggregate, stale: true, summary: '', highlights: [] }
            await storage.saveAggregate(reset)
            stale.push(reset)
          }
        }
      }
      await storage.saveEntry(entry)
      return {entry, analysis, stale, contentChanged}
    })
    if (revision !== getOwnerRevision()) throw new DOMException('Account changed', 'AbortError')
    const {entry, analysis, stale, contentChanged} = result
    if (contentChanged) {
      chatAnswerCache.clear()
      summaryCache.clearEntryPeriods(entry.createdAt)
    }
    set(s => ({
      entries: s.entries.map(e => e.id === id ? entry : e),
      privateEntries: s.privateEntries.map(e => e.id === id ? entry : e),
      aiByEntry: analysis && (!entry.privateAt || s.privateUnlocked) ? { ...s.aiByEntry, [id]: analysis } : s.aiByEntry,
      aggregates: stale.length ? s.aggregates.map(a => stale.find(x => x.id === a.id) ?? a) : s.aggregates,
      pendingReminder: contentChanged && s.pendingReminder?.entryId === id ? null : s.pendingReminder,
    }))
  },
  updateEntryAi: async (entryId, patch) => {
    // 手动编辑 AI 面板（如改类别/标题/摘要/标签）：bump version + 新 createdAt，同 id 原地 put。
    const revision = getOwnerRevision()
    const next = await di.storage.noteTransaction(async () => {
      const cur = await di.storage.getEntryAi(entryId)
      if (!cur || revision !== getOwnerRevision()) throw new Error('Entry analysis unavailable')
      const ai = { ...cur, ...patch, manualFields: trackManualFields(cur, patch), id: cur.id, entryId, version: cur.version + 1, createdAt: new Date().toISOString() }
      await di.storage.saveEntryAi(ai)
      return ai
    })
    if (revision !== getOwnerRevision()) throw new DOMException('Account changed', 'AbortError')
    set((s) => ({ aiByEntry: { ...s.aiByEntry, [entryId]: next } }))
  },
  updateChatMessage: (msgId, patch) => {
    // 照 updateEntry 的 map-replace 模式，只替换目标消息对象（配合气泡 memo 的引用比较）。
    // 纯内存：流式期间 ~80ms 一帧调用，暂存、切后台和最终落库由 chatTurn 管理。
    const cur = get().conversation
    if (!cur || !cur.messages.some((m) => m.id === msgId)) return
    set({
      conversation: { ...cur, messages: cur.messages.map((m) => (m.id === msgId ? { ...m, ...patch } : m)) },
    })
  },
  // Changes to a note and their receipts are committed together in noteAction.ts.
  resolveChatAction: async (msgId, choice) => {
    const revision = getOwnerRevision()
    const conv = get().conversation
    if (!conv) return
    const msg = conv.messages.find((m) => m.id === msgId)
    if (!msg || msg.kind !== 'actionConfirm' || !msg.action) return
    if (msg.action.op !== 'createReminder') {
      if (choice === 'confirm' || (typeof choice === 'object' && !('entryId' in choice))) return
      return resolveNoteAction(get, set, conv, msg, choice)
    }
    if (choice === 'undo') return
    let a = msg.action
    if (a.status !== 'pending' && a.status !== 'ambiguous') return // 终态 → no-op
    const op = a.op ?? 'changeCategory'

    // 闭包 conv 内原位更新该消息（竞态防护照 :1045 模式：set 前查当前会话 id，
    // 已切会话则只落库不 set 当前视图）。
    const replaceMsg = (c: Conversation, next: ChatMessage): Conversation => ({
      ...c,
      messages: c.messages.map((m) => (m.id === msgId ? next : m)),
      updatedAt: new Date().toISOString(),
    })
    // Finding 1 修复（2026-09-29 rc9）：在途多个 await 期间 sendMessage 可能已向同会话
    // 追加新消息——persist 前重取 get().conversation，是同一会话则在**新鲜** messages 上做
    // 消息级 merge（原位更新目标卡 + append 回执），不用 :912 旧快照整体覆写；
    // 会话已切 → 沿用旧守卫语义，只落库（旧快照派生）不 set 当前视图。
    const persist = async (target: ChatMessage, receipt?: ChatMessage): Promise<void> => {
      if (!chatExists(conv.id, revision)) return
      const fresh = get().conversation
      const same = fresh !== null && fresh.id === conv.id
      const run = chatInProgress(conv.id)
      const base = same && fresh ? fresh : run?.snapshot ?? conv
      const replaced = replaceMsg(base, target)
      const next = receipt ? appendMessage(replaced, { ...receipt, actionReceiptFor: msgId, retryable: false }) : replaced
      if (run) run.snapshot = next
      if (same) set({ conversation: next })
      try {
        await di.storage.saveConversation(next, { updateOnly: true, messageIds: receipt ? [msgId, receipt.id] : [msgId] })
        await get().refreshChatList()
      } catch (e) {
        console.error('[store] saveConversation(resolveChatAction) failed', e)
      }
    }

    if (choice === 'cancel') {
      const cancelled: ChatMessage = { ...msg, action: { ...a, status: 'cancelled' } }
      const receipt: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: t('chat.action.cancelled'),
        createdAt: new Date().toISOString(),
      }
      await persist(cancelled, receipt)
      return
    }

    if (op === 'createReminder') {
      if (choice !== 'confirm') {
        if (!('reminderLabel' in choice)) return
        const due = Date.parse(choice.reminderDueAt)
        if (!choice.reminderLabel.trim() || !Number.isFinite(due) || due <= Date.now()) {
          throw new Error(t('chat.flow.invalidReminder'))
        }
        a = { ...a, reminderLabel: choice.reminderLabel.trim(), reminderDueAt: new Date(due).toISOString() }
      }
      // 负载残缺（异常数据/杀进程恢复到半截卡）→ no-op，不建残 Reminder。
      if (!a.reminderLabel || !a.reminderDueAt) return
      if (!(Date.parse(a.reminderDueAt) > Date.now())) throw new Error(t('chat.flow.invalidReminder'))
      try {
        // 镜像 confirmReminder（:956）：首次请求通知权限一次（denied 只 warn 不阻塞落库）。
        // E2：同上，走 reminderScheduler 的一次性权限请求（原内联块逐字提取）。
        await requestReminderPermissionOnce()
        if (!chatExists(conv.id, revision)) return
        const r: Reminder = {
          // A replay or double tap must address the same reminder.
          id: msgId,
          entryId: undefined, // chat 建的提醒无源头条目（Reminder.entryId 可选，P-F 契约）
          dueAt: a.reminderDueAt,
          label: a.reminderLabel,
          status: 'pending',
          createdAt: new Date().toISOString(),
        }
        await di.storage.saveReminder(r)
        if (!chatExists(conv.id, revision)) return
        set((s) => ({ reminders: [r, ...s.reminders.filter(existing => existing.id !== r.id)] }))
        scheduleReminders()
      } catch (e) {
        // 失败复位 pending（卡仍可重试）——不 rethrow，只记日志。
        console.error('[store] resolveChatAction(createReminder) failed', e)
        await persist({ ...msg, action: { ...a, status: 'pending' } })
        return
      }
      const done: ChatMessage = { ...msg, action: { ...a, status: 'done' } }
      const receipt: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: t('chat.action.reminder.done', { label: a.reminderLabel, time: formatDueShort(a.reminderDueAt) }),
        createdAt: new Date().toISOString(),
      }
      await persist(done, receipt)
      return
    }

  },
  // 能力大补（2026-09-29）兼容壳：改分类确认卡抉择 → resolveChatAction（op 缺省=
  // changeCategory，choice 无 'confirm' 形态天然落 changeCategory 臂）。行为与原实现一致，
  // UI 迁移到 resolveChatAction 前旧调用点照常工作（P-F ③）。
  resolveCategoryAction: async (msgId, choice) => get().resolveChatAction(msgId, choice),
  sendMessage: (text, replay) => sendChatTurn(get, set, text, replay),
  stopChat: () => {
    const id = get().conversation?.id
    if (id) chatInProgress(id)?.stop()
  },
  retryChat: async (id, mode = 'retry') => {
    const current = get().conversation
    if (!current || !get().online || chatInProgress(current.id)) return
    const pair = replayTarget(current, id)
    if (!pair || (mode === 'continue' && !pair.target.interrupted)) return
    await get().sendMessage(pair.question.content, { id, mode })
  },
  setChatTask: async (message, line, checked) => {
    const conv = get().conversation
    if (!conv || !conv.messages.includes(message) || message.role !== 'assistant' || message.kind ||
        message.streaming || message.interrupted || message.error || !taskLine(message.content, line)) return
    const revision = getOwnerRevision()
    const updated = { ...message, taskChecks: { ...message.taskChecks, [line]: checked } }
    const next = { ...conv, messages: conv.messages.map(m => m === message ? updated : m) }
    set({ conversation: next })
    try {
      await di.storage.saveConversation(next, { updateOnly: true, messageIds: [message.id] })
    } catch (err) {
      const cur = get().conversation
      if (revision === getOwnerRevision() && cur?.id === conv.id && cur.messages.includes(updated)) {
        set({ conversation: { ...cur, messages: cur.messages.map(m => m === updated ? message : m) } })
      }
      throw err
    }
  },
  saveChatNote: async (raw, source) => {
    const revision = getOwnerRevision()
    const text = raw.trim()
    if (!text) throw new Error('No text')
    const conversationId = get().conversation?.id
    const lead = text.split(/[\n。！？]/u).map(line => line.trim()).find(line => /[\p{L}\p{N}]/u.test(line))
    const chars = Array.from(lead ?? '')
    const title = chars.slice(0, 32).join('') + (chars.length > 32 ? '…' : '')
    const now = new Date().toISOString()
    const entry: Entry = {
      id: crypto.randomUUID(), ownerId: getCurrentOwner(), createdAt: now, updatedAt: now,
      title: title || t('chat.flow.note'), status: get().online ? 'processing' : 'offline-pending',
      parts: [{ type: 'text', content: text }],
    }
    await di.storage.saveEntry(entry)
    if (revision !== getOwnerRevision()) throw new DOMException('Account changed', 'AbortError')
    set(s => ({ entries: [entry, ...s.entries] }))
    // Only attach the result if the user is still looking at this exact answer.
    // Saving the note itself succeeds independently of the chat history write.
    const conv = get().conversation
    if (conv && conv.id === conversationId && source && conv.messages.includes(source)) {
      const next = { ...conv, messages: conv.messages.map(m => m === source ? { ...m, savedEntryId: entry.id } : m) }
      set({ conversation: next })
      void di.storage.saveConversation(next, { updateOnly: true, messageIds: [source.id] })
        .catch(() => console.warn('[chat] could not attach saved note'))
    }
    if (get().online) void get().processEntry(entry.id, true)
    return entry.id
  },
  startFocusChat: (ids) => {
    if (!focusedEntries(ids, get().entries)) return false
    changeChatView()
    set({ conversation: {
      id: crypto.randomUUID(), ownerId: getCurrentOwner(), focusEntryIds: [...ids],
      messages: [], updatedAt: new Date().toISOString(),
    }, chatLoading: 'idle' })
    return true
  },
  newConversation: () => {
    changeChatView()
    set({ conversation: null, chatLoading: 'idle' })
  },
  loadConversation: async (id) => {
    const view = changeChatView()
    const revision = getOwnerRevision()
    const saved = await di.storage.getConversation(id)
    if (!sameChatView(view) || !chatExists(id, revision)) return
    const run = chatInProgress(id)
    if (run) set({ conversation: run.snapshot, chatLoading: run.phase })
    else if (saved?.messages.length) set({ conversation: stripStreamingFlags(saved), chatLoading: 'idle' })
  },
  deleteChatConversation: async (id) => {
    const revision = getOwnerRevision()
    discardChat(id)
    chatAnswerCache.clear()
    set(s => ({
      ...(s.conversation?.id === id ? { conversation: null, chatLoading: 'idle' as const } : {}),
      chatList: s.chatList.filter(c => c.id !== id),
    }))
    try {
      await di.storage.deleteConversation(id)
    } catch (error) {
      if (revision === getOwnerRevision()) {
        restoreChatId(id)
        await get().refreshChatList()
      }
      throw error
    }
  },
  refreshChatList: async () => {
    const revision = getOwnerRevision()
    try {
      const all = await di.storage.listConversations()
      if (revision === getOwnerRevision()) set({ chatList: all.filter(c => c.messages.length && chatExists(c.id, revision)) })
    } catch { console.warn('[chat] history unavailable') }
  },
  startChatVoice: async () => {
    // 复用 CapturePort.startAudio 的 WebSpeech live STT（zh-CN interim+final）。
    // transcript 写 chatVoice.finalized/interim，chat 屏实时渲染进输入框；blob 丢弃。
    set((s) => ({ chatVoice: { ...s.chatVoice, finalized: '', interim: '', micDenied: false } }))
    try {
      await di.capture.startAudio({
        onInterim: (t) => set((s) => ({ chatVoice: { ...s.chatVoice, interim: t } })),
        onFinal: (t) => set((s) => ({ chatVoice: { ...s.chatVoice, finalized: s.chatVoice.finalized + t, interim: '' } })),
      })
      set((s) => ({ chatVoice: { ...s.chatVoice, recording: true } }))
    } catch (e) {
      // getUserMedia NotAllowedError → micDenied；NotFoundError/SecurityError 也走这里。
      console.error('[store] chat startAudio failed', e)
      set((s) => ({ chatVoice: { ...s.chatVoice, recording: false, micDenied: true } }))
    }
  },
  stopChatVoice: async () => {
    if (!get().chatVoice.recording) return ''
    try {
      // stopAudio 释放 mic track + MediaRecorder；blob 忽略（chat 不存媒体）。
      await di.capture.stopAudio()
    } catch (e) {
      console.error('[store] chat stopAudio failed', e)
    }
    const cur = get().chatVoice
    const transcript = (cur.finalized + cur.interim).trim()
    set({ chatVoice: { recording: false, interim: '', finalized: '', micDenied: false } })
    return transcript
  },
  allowChatMic: () => set((s) => ({ chatVoice: { ...s.chatVoice, micDenied: false } })),
  // ── AI 记忆 actions（2026-07-22）──────────────────────────────────────────
  // 风格照抄 reminder 相关 action：save upsert + 内存态替换、delete 落库 + 过滤、toggle 翻转 enabled。
  // prompt 注入由 classify/answerChat 调用点自行 di.storage.listMemories() 拉取，store 不参与注入逻辑。
  // P-C 生命周期编排（2026-10-03 spec §2/§3）：embed 一次 batch 初筛（cosine≥0.85 top-3）→
  // adjudicateMemory 四选一 → applyMemoryVerdict 执行落库。降级矩阵（spec §5）：embed 缺席/
  // 抛错/返 null、无相似命中、裁决失败 → 全部走 ADD（与旧行为逐字节一致的新增路径）。
  saveMemory: (content, source = {}) => {
    const revision = getOwnerRevision()
    const current = () => revision === getOwnerRevision() && (!source.sourceConversationId || chatExists(source.sourceConversationId, revision))
    // 串行化（W0，见模块级 memoryQueue 注释）：整个函数体挂链尾执行。candidates 读取发生在
    // 链上任务真正运行时（非调用时），两次并行调用不再各持 T0 快照互踩。
    // 返回本次任务的 promise——调用方仍能 await/捕获本次错误（与串行 await 旧行为一致）；
    // 队列本身走 catch 分支续链，一次失败不毒化后续排队任务。
    const task = getMemoryQueue().then(async () => {
      if (!current()) return
      const trimmed = content.trim()
      if (!trimmed) return
      const nowIso = new Date().toISOString()
      // 初筛候选 = enabled && 未归档（spec §2「enabled 记忆原文」；归档行不再参与判重）。
      const candidates = get().memories.filter((m) => m.enabled && !m.archivedAt)
      let similar: { id: string; content: string }[] = []
      const embed = di.llm.embed
      if (embed && candidates.length > 0) {
        try {
          const vecs = await embed([trimmed, ...candidates.map((m) => m.content)])
          if (vecs && vecs.length === candidates.length + 1 && vecs[0]) {
            const hits = topSimilarMemories(
              vecs[0],
              candidates.map((m, i) => ({ id: m.id, content: m.content, vec: vecs[i + 1] ?? [] })),
            )
            similar = hits.map(({ id, content }) => ({ id, content }))
          }
        } catch {
          similar = [] // embed 抛错 → 降级 ADD（spec §5，静默）
        }
      }
      if (!current()) return
      let verdict: MemoryVerdict = { action: 'add' }
      if (similar.length > 0) {
        try {
          verdict = await di.llm.adjudicateMemory(trimmed, similar)
        } catch (e) {
          // 裁决失败兜底（spec §3）：默认 ADD 宁可多存不丢信息。
          console.warn('[store] adjudicateMemory failed, default ADD', e)
          verdict = { action: 'add' }
        }
      }
      if (!current()) return
      const upserts = applyMemoryVerdict({
        memories: get().memories,
        newContent: trimmed,
        verdict,
        similar,
        nowIso,
        newId: crypto.randomUUID(),
      }).map((row) => {
        const existing = get().memories.find((m) => m.id === row.id)
        const isNew = !existing
        const isUpdatedByVerdict = verdict.action === 'replace' && row.id !== verdict.oldId
        return isNew || isUpdatedByVerdict
          ? {
              ...row,
              sourceConversationId: source.sourceConversationId,
              sourceConversationTitle: source.sourceConversationTitle,
              sourceMessageId: source.sourceMessageId,
            }
          : {
              ...row,
              sourceConversationId: existing.sourceConversationId,
              sourceConversationTitle: existing.sourceConversationTitle,
              sourceMessageId: existing.sourceMessageId,
            }
      })
      for (const row of upserts) {
        if (!current()) return
        await di.storage.saveMemory(row)
      }
      if (!current()) return
      // 内存态合并：新行 prepend（新者在首），已有行原位替换。
      set((s) => {
        const byId = new Map(upserts.map((r) => [r.id, r]))
        const fresh = upserts.filter((r) => !s.memories.some((m) => m.id === r.id))
        return { memories: [...fresh, ...s.memories.map((m) => byId.get(m.id) ?? m)] }
      })
      // 归档扫描时机之一（spec §4）：saveMemory 成功后。await 保测试确定性；全表几十条开销可忽略。
      await get().archiveStaleMemories()
    })
    setMemoryQueue(task.catch((e) => console.error('[store] saveMemory task failed', e)))
    return task
  },
  restoreMemory: async (id) => {
    const cur = get().memories.find((m) => m.id === id)
    if (!cur) return
    const now = new Date().toISOString()
    // 清 archivedAt + 刷 lastConfirmedAt + 保持 enabled（spec §4「恢复即回到 enabled」）。
    const updated: Memory = { ...cur, archivedAt: undefined, lastConfirmedAt: now, updatedAt: now }
    await di.storage.saveMemory(updated)
    set((s) => ({ memories: s.memories.map((m) => (m.id === id ? updated : m)) }))
  },
  archiveStaleMemories: async (nowIso) => {
    const revision = getOwnerRevision()
    const nowMs = Date.parse(nowIso ?? new Date().toISOString())
    const stamp = new Date(nowMs).toISOString()
    const stale = get().memories.filter((m) => isStaleMemory(m, nowMs))
    if (stale.length === 0) return 0
    const rows = stale.map((m): Memory => ({ ...m, archivedAt: stamp }))
    for (const r of rows) {
      if (revision !== getOwnerRevision()) return 0
      await di.storage.saveMemory(r)
    }
    if (revision !== getOwnerRevision()) return 0
    const byId = new Map(rows.map((r) => [r.id, r]))
    set((s) => ({ memories: s.memories.map((m) => byId.get(m.id) ?? m) }))
    return rows.length
  },
  sweepProcessingCorpses: async () => {
    // t3：杀进程残留 processing 尸体统一转 failed（processError 中文用户可读，先例
    // 「登录已过期，请重新登录」）。每次写入前重新读取，保留并发收藏、项目和正文改动。
    const revision = getOwnerRevision()
    const corpses = get().entries.filter((e) => e.status === 'processing' && !activeProcesses.has(`${revision}:${e.id}`))
    if (corpses.length === 0) return
    for (const e of corpses) {
      if (revision !== getOwnerRevision()) return
      const fixed = await di.storage.noteTransaction(async () => {
        const live = await di.storage.getEntry(e.id)
        if (revision !== getOwnerRevision() || !live || live.status !== 'processing' ||
            live.privateAt || live.deletedAt || activeProcesses.has(`${revision}:${e.id}`)) return
        const next: Entry = { ...live, status: 'failed', processError: '应用中断，处理未完成，可重试', updatedAt: nextEntryTime(live) }
        await di.storage.saveEntry(next)
        return next
      })
      if (fixed && revision === getOwnerRevision()) {
        set(s => ({ entries: s.entries.map(row => row.id === fixed.id ? fixed : row) }))
      }
    }
  },
  retryFailedEntries: async () => {
    // t3：offline 直接 no-op；retrying 防并发重入（hydrate boot 链 × online 事件）。
    if (!get().online) return
    if (retrying) return
    retrying = true
    try {
      // Never upload a meeting on app start, reconnect, import or sync.
      const targets = get().entries.filter(e =>
        (e.status === 'failed' || e.status === 'offline-pending') &&
        !autoRetried.has(e.id) && !e.privateAt && !e.deletedAt && !e.parts.some(isPendingMeeting))
      for (const e of targets) {
        // 配额纪律：进 set 再调 processEntry——重试一次失败即停，会话内不再自动试第二次。
        autoRetried.add(e.id)
        // D11 串行铁律：逐个 await（BYOK 付费调用，禁 Promise.all）。
        // isFresh=false：不弹 reminderSuggestion 确认（防 boot/online 弹窗风暴）。
        // processEntry 内部全 catch（失败 → 条目回 failed），不会 reject 中断队列。
        if (!get().online || !get().entries.some(item => item.id === e.id && !item.privateAt && !item.deletedAt)) {
          autoRetried.delete(e.id)
          continue
        }
        await get().processEntry(e.id, false)
        if (get().entries.find(item => item.id === e.id)?.status === 'offline-pending') autoRetried.delete(e.id)
      }
    } finally {
      retrying = false
    }
  },
  deleteMemory: async (id) => {
    const revision = getOwnerRevision()
    const sourceConversationId = get().memories.find((memory) => memory.id === id)?.sourceConversationId
    await di.storage.deleteMemory(id)
    if (revision !== getOwnerRevision()) return
    set((s) => ({ memories: s.memories.filter((m) => m.id !== id) }))
    const conv = get().conversation
    if (conv && conv.id === sourceConversationId) {
      let changed = false
      const messages = conv.messages.map((message) => {
        if (message.memoryId !== id || message.memoryUndone) return message
        changed = true
        return { ...message, memoryUndone: true }
      })
      if (changed) {
        const next = { ...conv, messages }
        set({ conversation: next })
        const run = chatInProgress(conv.id)
        if (run) run.snapshot = next
        await di.storage.saveConversation(next, { updateOnly: true, messageIds: messages.filter(m => m.memoryId === id).map(m => m.id) })
        await get().refreshChatList()
      }
    } else if (sourceConversationId) {
      const sourceConv = await di.storage.getConversation(sourceConversationId)
      if (sourceConv && revision === getOwnerRevision()) {
        const messages = sourceConv.messages.map((message) =>
          message.memoryId === id ? { ...message, memoryUndone: true } : message,
        )
        const changed = messages.filter(m => m.memoryId === id)
        if (!changed.length) return
        await di.storage.saveConversation({ ...sourceConv, messages }, { updateOnly: true, messageIds: changed.map(m => m.id) })
        await get().refreshChatList()
      }
    }
  },
  toggleMemory: async (id) => {
    const cur = get().memories.find((m) => m.id === id)
    if (!cur) return
    const updated: Memory = { ...cur, enabled: !cur.enabled, updatedAt: new Date().toISOString() }
    await di.storage.saveMemory(updated)
    set((s) => ({ memories: s.memories.map((m) => (m.id === id ? updated : m)) }))
  },
}))

// E2（2026-10-05 store 拆分一阶）：晚绑定注入——reminderScheduler/chatHelpers 的运行时
// store 依赖在 create 完成后立即注入（两模块对 store 仅 import type，编译期抹除零运行时环）。
setCaptureMediaReader(() => [
  ...useUiStore.getState().capture.parts,
  ...Array.from(unsavedCaptures.values()).flatMap(capture => capture.parts),
])
initReminderScheduler({ getState: useUiStore.getState, setState: useUiStore.setState })
initChatHelpers({ getState: useUiStore.getState, setState: useUiStore.setState })

// 账号切换（login/register/bindNetwork/logout/registerGuest）后，accountStore 调本回调触发
// store 全量重载——清旧 owner 快照（隔离）。`if (hydrated)` 守卫：boot 期 accountStore.hydrate
// 的 post-adopt 触发时 store 尚未 hydrated → 跳过（store.hydrate 后续自读 adopt 后数据，不双载）。
// store→accountStore 单向依赖（本文件已 import accountStore），accountStore 不反向 import store，
// 故无环。注册替代动态 import（避免 Vite dev `?t=` HMR query 造成 useUiStore 实例分裂）。
registerStoreRehydrate(async () => {
  if (useUiStore.getState().hydrated) {
    await useUiStore.getState().rehydrate()
  }
})

subscribePrivateAutoLock(() => {
  useUiStore.getState().lockPrivate()
})

// Remove the previous account's visible snapshot before asynchronous rehydration.
onOwnerChange((previous, next) => {
  resetChats()
  chatAnswerCache.clear()
  queryVectorCache.clear()
  draftLoadRevision++
  captureSaveRevision++
  const state = useUiStore.getState()
  for (const reminder of state.reminders) clearScheduledTimeout(reminder.id)
  const { capture } = state
  if (capture.recording) void state.stopRecording().catch(() => {})
  if (capture.parts.length || capture.title) {
    unsavedCaptures.set(previous, { ...capture, saving: false, recording: false, transcriptOnly: undefined, recordingMeeting: undefined, canPauseRecording: undefined, recordingPausedAt: undefined, recordingStartedAt: undefined, recordingBookmarks: undefined, recordingSessionId: undefined, finalized: '', interim: '' })
  }
  const restored = unsavedCaptures.get(next)
  unsavedCaptures.delete(next)
  useUiStore.setState({ capture: restored ?? emptyDraft, justSaved: false, pendingReminder: null, firingReminder: null,
    entries: [], privateEntries: [], privateCount: 0, privateHasPasscode: false, privateUnlocked: false,
    aiByEntry: {}, categories: [], tags: [], drafts: [], trashed: [], aggregates: [], reminders: [],
    memories: [], recalculating: {}, conversation: null, chatList: [], chatLoading: 'idle' })
})
