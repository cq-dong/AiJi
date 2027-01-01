import { FocusBar, FocusIntro, FocusPicker } from './FocusNotes'
import { focusedEntries, missingFocusText } from '@/app/focusChat'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowDown, ArrowUp, ArrowUpLeft, BookOpen, CalendarDays, ChevronDown,
  ChevronLeft, History, LockKeyhole, MessageCircle, Mic, Pencil, Sparkles, Square, SquarePen,
} from 'lucide-react'
import { MotionConfig, motion } from 'framer-motion'
import { Spinner, cn } from '@/ui/components'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { getCurrentLang } from '@/app/currentLang'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import { isoWeekBounds } from '@/domain/dateRange'
import type { ChatMessage, Entry } from '@/domain/types'
import { dateKey, firstText, groupLabel } from '@/ui/screens/home/helpers'
import { ActionCard } from './ActionCard'
import { AiBubble } from './AiBubble'
import { HistorySheet } from './HistorySheet'
import './chatShell.css'

function TopBar({ onHistory, canNewChat, onPick, focus }: {
  onHistory: () => void; canNewChat: boolean; onPick: () => void; focus?: string[]
}) {
  const t = useT()
  const navigate = useNavigate()
  const newConversation = useUiStore((s) => s.newConversation)
  const [expanded, setExpanded] = useState(false)
  const scopeId = useId()

  return (
    <header className="relative z-10 shrink-0 bg-card">
      <div className="flex h-[54px] items-center px-1.5">
        <button type="button" onClick={() => focus && window.history.state?.idx > 0 ? navigate(-1) : navigate('/')} aria-label={t('chat.aria.back')} className="chat-icon">
          <ChevronLeft size={22} strokeWidth={1.8} />
        </button>
        <h1 className="font-print mr-auto pl-1 text-[20px] leading-tight">{t('chat.title')}</h1>
        <button type="button" onClick={onPick} className="flex min-h-11 items-center gap-1.5 rounded-btn px-2 text-[13px] font-medium text-pri active:bg-priS">
          <BookOpen size={17} aria-hidden />{t(focus ? 'focus.change' : 'focus.choose')}
        </button>
        <button type="button" onClick={onHistory} aria-label={t('chat.aria.history')} className="chat-icon">
          <History size={19} strokeWidth={1.8} />
        </button>
        <button type="button" onClick={() => newConversation()} disabled={!canNewChat}
          aria-label={t('chat.aria.newChat')} className="chat-icon">
          <SquarePen size={19} strokeWidth={1.8} />
        </button>
      </div>
      {focus ? <FocusBar ids={focus} onPick={onPick} /> :
      <div className="bg-priS/60 text-[12px] text-t2">
        <button type="button" aria-expanded={expanded} aria-controls={scopeId} onClick={() => setExpanded((v) => !v)}
          className="flex min-h-10 w-full items-center gap-1.5 px-4 py-1.5 text-left leading-snug">
          <LockKeyhole size={13} className="shrink-0" />
          <span className="mr-auto">{t('chat.shell.privacy')}</span>
          <span className="shrink-0 text-pri">{expanded ? t('chat.shell.collapse') : t('chat.shell.scope')}</span>
          <ChevronDown size={14} className={cn('shrink-0 text-pri transition-transform', expanded && 'rotate-180')} />
        </button>
        <div id={scopeId} hidden={!expanded} className="max-h-[25dvh] overflow-auto px-4 pb-3 text-[13px] leading-relaxed">
          <p>{t('chat.privacy')}</p>
          <p className="mt-1">{t('chat.shell.context')}</p>
        </div>
      </div>}
    </header>
  )
}

const UserBubble = memo(function UserBubble({ msg, fresh }: { msg: ChatMessage; fresh: boolean }) {
  return (
    <motion.div
      className="flex justify-end"
      initial={fresh ? { opacity: 0, y: 8 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
    >
      <div className="max-w-[86%] whitespace-pre-wrap rounded-[18px] rounded-br-[5px] bg-priS px-4 py-2.5 text-[15px] leading-[1.55] text-[#183f76] dark:text-ink">
        {msg.content}
      </div>
    </motion.div>
  )
})

const LOADING_KEYS = {
  intent: 'chat.loading.intent',
  recall: 'chat.loading.recall',
  answer: 'chat.loading.answer',
  // 能力大补（2026-09-29）：weather/search 意图的专属相位（store chatLoading 联合类型同步扩展）。
  weather: 'chat.loading.weather',
  search: 'chat.loading.search',
} as const

type ChatLoadingPhase = keyof typeof LOADING_KEYS

function LoadingBubble({ phase }: { phase: ChatLoadingPhase }) {
  const t = useT()
  return (
    <div className="flex justify-start">
      <div className="flex items-center gap-2 py-2 text-[14px] text-t2">
        <Spinner size={14} />
        <span>{t(LOADING_KEYS[phase])}</span>
      </div>
    </div>
  )
}

// 记忆确认回执（2026-09-10 陪伴化）：kind='memoryConfirm' 的系统消息渲染为居中安静胶囊——
// 视觉语义是「系统回执」（Sparkles + 主色浅底），不是伙伴在说一段话，与对话气泡分化。
function MemoryConfirmBubble({ msg, fresh }: { msg: ChatMessage; fresh: boolean }) {
  const t = useT()
  const deleteMemory = useUiStore((s) => s.deleteMemory)
  const [undone, setUndone] = useState(false)
  return (
    <motion.div
      className="flex flex-col items-center gap-1"
      initial={fresh ? { opacity: 0, y: 8 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
    >
      <div className="flex max-w-[90%] items-start gap-1.5 rounded-chip bg-priS px-3 py-1.5 text-[12px] leading-relaxed text-pri">
        <Sparkles size={13} strokeWidth={2.2} className="mt-0.5 shrink-0" />
        <span>{msg.content}</span>
      </div>
      {msg.memoryId && !msg.memoryUndone && !undone && (
        <button type="button" onClick={() => { void deleteMemory(msg.memoryId!).then(() => setUndone(true)) }} className="min-h-10 px-3 text-[12px] text-pri underline underline-offset-2">
          {t('chat.memoryUndo')}
        </button>
      )}
      {(msg.memoryUndone || undone) && <span className="text-[11px] text-t3">{t('chat.memoryUndone')}</span>}
    </motion.div>
  )
}

// 跨天分隔条（2026-09-29 能力大补）：微信式日期界。系统分隔 ≠ 系统回执——中性灰调
// （不用 memoryConfirm 的 priS 主色浅底）。无入场动画（initial={false}），历史/新到都瞬显。
// key 以 'date-' 前缀（渲染处拼），不进 seenIds——分隔条不是消息，不参与 fresh 机制。
function DateSeparator({ label }: { label: string }) {
  return (
    <motion.div className="flex justify-center" initial={false} animate={{ opacity: 1 }}>
      <span data-testid="date-separator" className="text-[12px] text-t2">
        {label}
      </span>
    </motion.div>
  )
}

// 用真实本地日期挑选一条可读记录和一个回顾范围，不假设记录有序或本周有数据。
function pickNotes(entries: Entry[], now: Date) {
  const owner = getCurrentOwner()
  const monday = isoWeekBounds(now).start.getTime()
  let recent: Entry | undefined
  let earlier: Entry | undefined
  let weekCount = 0
  for (const entry of entries) {
    if (entry.deletedAt || (entry.ownerId && entry.ownerId !== owner)) continue
    const time = Date.parse(entry.createdAt)
    if (!Number.isFinite(time) || time > now.getTime()) continue
    if (!recent || time > Date.parse(recent.createdAt)) recent = entry
    if (time >= monday) weekCount++
    else if (!earlier || time < Date.parse(earlier.createdAt)) earlier = entry
  }
  return { recent, earlier, weekCount }
}

type Suggest = (text: string) => void

function EmptyTalk({ onSuggest, now }: { onSuggest: Suggest; now: Date }) {
  const t = useT()
  const entries = useUiStore((s) => s.entries)
  const aiByEntry = useUiStore((s) => s.aiByEntry)
  const today = dateKey(now.toISOString())
  const h = now.getHours()
  const greet = h < 5 || h >= 22 ? t('chat.greet.night') : h < 11 ? t('chat.greet.morning')
    : h < 18 ? t('chat.greet.afternoon') : t('chat.greet.evening')
  const { recent, earlier, weekCount } = pickNotes(entries, now)
  const dayQuestion = (entry: Entry) => {
    const date = new Date(entry.createdAt).toLocaleDateString(getCurrentLang() === 'zh' ? 'zh-CN' : 'en-US', {
      year: 'numeric', month: 'short', day: 'numeric',
    })
    return t('chat.shell.day', { date })
  }
  const suggestions = []
  if (recent) {
    const ai = aiByEntry[recent.id]
    const title = recent.title?.trim() || ai?.titleSuggestion?.trim() || firstText(recent.parts).trim() || ai?.summary?.trim()
    const chars = Array.from(title?.replace(/\s+/g, ' ') ?? '')
    const excerpt = chars.slice(0, 20).join('') + (chars.length > 20 ? '…' : '')
    suggestions.push({
      icon: BookOpen,
      label: groupLabel(recent.createdAt, today),
      text: excerpt ? t('chat.shell.note', { title: excerpt }) : dayQuestion(recent),
    })
  }
  if (weekCount > 1) {
    suggestions.push({ icon: CalendarDays, label: t('chat.shell.weekCount', { count: weekCount }), text: t('chat.shell.week') })
  } else if (earlier && recent && dateKey(earlier.createdAt) !== dateKey(recent.createdAt)) {
    suggestions.push({ icon: History, label: t('chat.shell.earlier'), text: dayQuestion(earlier) })
  }
  if (!recent) suggestions.push({ icon: Pencil, label: '', text: t('chat.shell.prompt') })
  if (suggestions.length === 1) suggestions.push({ icon: Sparkles, label: '', text: t('chat.shell.thought') })
  suggestions.push({ icon: MessageCircle, label: recent ? t('chat.shell.chat') : '', text: t('chat.sug.advice') })

  return (
    <section>
      <div lang={getCurrentLang()} className="chat-print flex w-full flex-col justify-center rounded-[18px]">
        <p className="text-[14px]">{greet}</p>
        <h2 className="font-print mt-1.5 max-w-[70%] text-[clamp(21px,6vw,28px)] leading-tight [text-wrap:balance]">
          {t('chat.emptyTitle')}
        </h2>
      </div>
      <div className="mt-3 divide-y divide-brd min-[360px]:mt-5">
        {suggestions.map(({ icon: Icon, label, text }) => (
          <button type="button" key={text} onClick={() => onSuggest(text)}
            className="flex min-h-[68px] w-full items-center gap-3 px-1 py-3 text-left transition-colors min-[360px]:min-h-[72px] min-[360px]:py-4 hover:bg-priS/50 active:bg-priS">
            <Icon size={19} strokeWidth={1.7} className="shrink-0 text-pri" aria-hidden />
            <span className="min-w-0 flex-1">
              {label && <span className="mb-1 block text-[12px] text-t2">{label}</span>}
              <span className="block text-[15px] leading-relaxed">{text}</span>
            </span>
            <ArrowUpLeft size={17} className="shrink-0 text-t3" aria-hidden />
          </button>
        ))}
      </div>
    </section>
  )
}

export const CHAT_WINDOW = 50
const NO_MESSAGES: ChatMessage[] = []

// 按会话重新挂载，只对本次进入后新增的消息做动效，窗口和滚动位置互不继承。
const Timeline = memo(function Timeline({ onSuggest }: { onSuggest: Suggest }) {
  const t = useT()
  const conversation = useUiStore((s) => s.conversation)
  const phase = useUiStore((s) => s.chatLoading)
  const messages = conversation?.messages ?? NO_MESSAGES
  const hasMessages = messages.length > 0
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const refresh = () => setNow(new Date())
    const next = new Date(now)
    next.setHours(now.getHours() + 1, 0, 0, 0)
    const timer = window.setTimeout(refresh, next.getTime() - Date.now())
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [now])
  const [limit, setLimit] = useState(CHAT_WINDOW)
  const [seenIds] = useState(() => new Set(messages.map((m) => m.id)))
  const visible = messages.slice(-limit)
  const latest = messages.findLast((m) => m.kind !== 'memoryConfirm' && !m.actionReceiptFor)
  const streaming = visible.some((m) => m.streaming)
  const scrollRef = useRef<HTMLDivElement>(null)
  const previousGap = useRef<number | null>(null)
  // 只暂停当前一轮的自动跟随。用户主动发出下一问后从新消息继续跟随。
  const turn = messages.findLast((m) => m.role === 'user')?.id ?? ''
  const [pausedTurn, setPausedTurn] = useState<string | null>(null)
  const showJump = pausedTurn === turn

  function jump() {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
    setPausedTurn(null)
  }

  const trackScroll = useCallback(() => {
    const el = scrollRef.current
    if (el) setPausedTurn(el.scrollHeight - el.scrollTop - el.clientHeight < 60 ? null : turn)
  }, [turn])

  function loadEarlier() {
    const el = scrollRef.current
    if (el) previousGap.current = el.scrollHeight - el.scrollTop
    setLimit((n) => n + CHAT_WINDOW)
  }

  // 扩窗时保留阅读位置。跟随流式更新及输入面高度变化，但不拉走正在上翻的用户。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (previousGap.current !== null) {
      el.scrollTop = el.scrollHeight - previousGap.current
      previousGap.current = null
    } else if (messages.length && !showJump) {
      el.scrollTop = el.scrollHeight
    }
    for (const m of messages.slice(-limit)) if (m.streaming) seenIds.add(m.id)
  }, [messages, limit, phase, seenIds, showJump])
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !hasMessages || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!showJump) el.scrollTop = el.scrollHeight
      else trackScroll()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMessages, showJump, trackScroll])

  const today = dateKey(now.toISOString())
  let prevDay: string | null = null
  const rows: React.ReactNode[] = []
  const visibleActions = new Set(visible.filter(m => m.kind === 'actionConfirm').map(m => m.id))
  for (const m of visible) {
    // The compact card already shows the outcome. Keep its receipt for history and accessibility elsewhere.
    if (m.actionReceiptFor && visibleActions.has(m.actionReceiptFor)) continue
    const day = dateKey(m.createdAt)
    if (day !== prevDay) {
      rows.push(<DateSeparator key={`date-${m.id}`} label={groupLabel(m.createdAt, today)} />)
      prevDay = day
    }
    const fresh = !m.streaming && !seenIds.has(m.id)
    rows.push(
      m.role === 'user' ? (
        <UserBubble key={m.id} msg={m} fresh={fresh} />
      ) : m.kind === 'memoryConfirm' ? (
        <MemoryConfirmBubble key={m.id} msg={m} fresh={fresh} />
      ) : m.kind === 'actionConfirm' ? (
        <ActionCard key={m.id} msg={m} fresh={fresh} />
      ) : (
        <AiBubble key={m.id} msg={m} fresh={fresh} isLatest={m === latest} onSuggest={onSuggest} />
      ),
    )
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scrollRef} onScroll={trackScroll} tabIndex={0} role="region" aria-label={t('chat.shell.messages')}
        className="chat-scroll h-full overflow-y-auto px-4 py-5">
        {!messages.length && phase === 'idle' ? (conversation?.focusEntryIds
          ? <FocusIntro ids={conversation.focusEntryIds} onSuggest={onSuggest} />
          : <EmptyTalk onSuggest={onSuggest} now={now} />) : (
          <div role="log" aria-label={t('chat.shell.messages')} aria-busy={phase !== 'idle'} className="space-y-5">
            {messages.length > limit && (
              <div className="flex justify-center">
                <button type="button" onClick={loadEarlier} className="min-h-11 rounded-full bg-priS px-4 text-[13px] text-pri">
                  {t('chat.loadEarlier', { count: messages.length - limit })}
                </button>
              </div>
            )}
            {rows}
            {phase !== 'idle' && !streaming && <LoadingBubble phase={phase} />}
          </div>
        )}
      </div>
      {showJump && hasMessages && (
        <button type="button" onClick={jump} aria-label={t('chat.shell.latest')}
          className="absolute bottom-3 right-4 grid size-11 place-items-center rounded-full border border-brd bg-card text-pri shadow-md">
          <ArrowDown size={19} />
        </button>
      )}
    </div>
  )
})

function appendSpeech(text: string, speech: string) {
  return speech ? [text.trimEnd(), speech].filter(Boolean).join(' ') : text
}

function Composer({ inputRef, id, text, onChange, hasMessages }: {
  inputRef: RefObject<HTMLTextAreaElement | null>
  id: string | null
  text: string
  onChange: (text: string) => void
  hasMessages: boolean
}) {
  const t = useT()
  const loading = useUiStore((s) => s.chatLoading !== 'idle')
  const online = useUiStore((s) => s.online)
  const send = useUiStore((s) => s.sendMessage)
  const stopChat = useUiStore((s) => s.stopChat)
  const voice = useUiStore((s) => s.chatVoice)
  const startVoice = useUiStore((s) => s.startChatVoice)
  const stopVoice = useUiStore((s) => s.stopChatVoice)
  const composing = useRef(false)
  const [voiceBusy, setVoiceBusy] = useState(false)
  // store 中麦克风是单例。只有启动它的输入框能显示或接收转写。
  const voiceSession = useRef<{ stopping: boolean } | null>(null)
  const [voiceTarget, setVoiceTarget] = useState<string | null>()
  const recording = voice.recording && voiceTarget === id
  const value = recording ? appendSpeech(text, voice.finalized + voice.interim) : text

  useLayoutEffect(() => {
    composing.current = false
    return () => {
      const session = voiceSession.current
      voiceSession.current = null
      if (session && !session.stopping && useUiStore.getState().chatVoice.recording) {
        void useUiStore.getState().stopChatVoice()
      }
    }
  }, [id])

  async function toggleVoice() {
    if (voiceBusy) return
    setVoiceBusy(true)
    try {
      const session = voiceSession.current
      if (session && recording) {
        session.stopping = true
        const speech = await stopVoice()
        if (voiceSession.current === session) {
          voiceSession.current = null
          if (speech) onChange(appendSpeech(text, speech))
        }
      } else {
        const next = { stopping: false }
        setVoiceTarget(id)
        voiceSession.current = next
        await startVoice()
        // 权限弹窗期间已离开会话，迟到的授权也要释放。
        if (voiceSession.current !== next && useUiStore.getState().chatVoice.recording) await stopVoice()
      }
    } finally {
      setVoiceBusy(false)
    }
  }

  // 老 WebView 没有 field-sizing。测量真实折行高度，横竖屏切换后重算。
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input || globalThis.CSS?.supports?.('field-sizing', 'content')) return
    function resize(el: HTMLTextAreaElement) {
      el.style.height = 'auto'
      el.style.height = `${Math.min(140, Math.max(44, el.scrollHeight + 20))}px`
    }
    resize(input)
    const onResize = () => resize(input)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [value, inputRef])

  const canSend = !!text.trim() && online && !loading && !voice.recording && !voiceBusy
  function submit() {
    if (!canSend || composing.current) return
    onChange('')
    void send(text.trim())
  }

  const placeholder = recording ? t('chat.placeholderListening') : !online ? t('chat.placeholderOffline')
    : loading ? t('chat.shell.next') : hasMessages ? t('chat.shell.followUp') : t('chat.placeholder')

  return (
    <form onSubmit={(e) => { e.preventDefault(); submit() }} className="shrink-0 border-t border-brd bg-card px-2 pb-3 pt-2.5">
      {(!online || voice.micDenied) && (
        <div role="status" className="mb-2 px-2 text-[12px] text-catFail">
          {!online && <p>{t('chat.offlineHint')}</p>}
          {voice.micDenied && <p>{t('chat.micDenied')}</p>}
        </div>
      )}
      <div className="flex items-end gap-1.5">
        <button type="button" onClick={toggleVoice} disabled={voiceBusy || (!recording && (!online || voice.recording))}
          aria-label={recording ? t('chat.aria.stopVoice') : t('chat.aria.startVoice')}
          className={cn('chat-icon', recording && 'bg-catFail/10 text-catFail')}>
          {recording ? <Square size={16} fill="currentColor" /> : <Mic size={21} strokeWidth={1.8} />}
        </button>
        <textarea
          ref={inputRef}
          value={value}
          onChange={(e) => { if (!recording) onChange(e.target.value) }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.shiftKey) return
            if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
            e.preventDefault()
            if (!e.repeat) submit()
          }}
          aria-label={t('chat.shell.input')}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          placeholder={placeholder}
          readOnly={recording}
          rows={1}
          className="chat-input min-w-0 flex-1 resize-none bg-page text-[16px] text-ink placeholder:text-t3"
        />
        {loading ? (
          <button key="stop" type="button" aria-label={t('chat.shell.stop')} onClick={() => stopChat()}
            className="grid size-11 shrink-0 place-items-center rounded-full bg-ink text-card active:scale-95">
            <Square size={15} fill="currentColor" />
          </button>
        ) : (
          <button key="send" type="submit" disabled={!canSend} aria-label={t('chat.aria.send')}
            className="grid size-11 shrink-0 place-items-center rounded-full bg-pri text-card transition-colors enabled:active:scale-95 disabled:bg-priS disabled:text-pri">
            <ArrowUp size={21} />
          </button>
        )}
      </div>
    </form>
  )
}

function ChatSession() {
  const t = useT()
  const id = useUiStore((s) => s.conversation?.id ?? null)
  const hasMessages = useUiStore((s) => !!s.conversation?.messages.length)
  const focus = useUiStore(s => s.conversation?.focusEntryIds)
  const unavailable = useUiStore(s => !!s.conversation?.focusEntryIds && !focusedEntries(s.conversation.focusEntryIds, s.entries))
  const noText = useUiStore(s => {
    const ids = s.conversation?.focusEntryIds
    const notes = ids && focusedEntries(ids, s.entries)
    return !!notes && missingFocusText(notes, s.aiByEntry)
  })
  const [picking, setPicking] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  // 空会话用 null 独立占位。仅在本屏内保留草稿，不写入聊天历史或设备存储。
  const [drafts, setDrafts] = useState(() => new Map<string | null, string>())
  const writeDraft = useCallback((key: string | null, value: string) => {
    setDrafts((previous) => {
      const next = new Map(previous)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    })
  }, [])
  const onChange = useCallback((value: string) => writeDraft(id, value), [id, writeDraft])
  const onSuggest = useCallback((value: string) => {
    onChange(value)
    inputRef.current?.focus({ preventScroll: true })
  }, [onChange])

  return (
    <MotionConfig reducedMotion="user">
      <div className="chat-shell flex h-full min-h-0 flex-col">
        <TopBar onHistory={() => setHistoryOpen(true)} canNewChat={hasMessages || !!focus}
          onPick={() => setPicking(true)} focus={focus} />
        {picking && <FocusPicker ids={focus} close={() => setPicking(false)} onStart={ids => {
          const store = useUiStore.getState()
          if (!store.startFocusChat(ids)) return
          const nextId = useUiStore.getState().conversation?.id
          const draft = drafts.get(id)
          if (nextId && draft && !hasMessages) {
            writeDraft(nextId, draft)
            writeDraft(id, '')
          }
          setPicking(false)
        }} />}
        {unavailable ? <div className="flex-1" /> : <Timeline key={id} onSuggest={onSuggest} />}
        {noText && <p role="status" className="border-t border-brd bg-card px-5 py-4 text-sm leading-relaxed text-t2">{t('focus.noText')}</p>}
        {!unavailable && !noText && <Composer id={id} text={drafts.get(id) ?? ''} onChange={onChange} inputRef={inputRef} hasMessages={hasMessages} />}
        <HistorySheet open={historyOpen} onClose={() => setHistoryOpen(false)} drafts={drafts}
          onDeleted={(deletedId) => writeDraft(deletedId, '')} />
      </div>
    </MotionConfig>
  )
}

export default function Chat() {
  // onOwnerChange 即使把 null 会话重置为 null，也会通知 store。同步销毁旧输入面和所有草稿。
  const revision = useUiStore(() => getOwnerRevision())
  return <ChatSession key={revision} />
}
