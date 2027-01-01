import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { motion } from 'framer-motion'
import { Bookmark, BookmarkPlus, Camera, Clock3, Mic, Pause, Play, Undo2, UsersRound, Video, X } from 'lucide-react'
import { cn } from '@/ui/components'
import { di } from '@/app/di'
import { useUiStore } from '@/app/store'
import { getMicAnalyser } from '@/adapters/webCapture'
import { haptic } from '@/ui/lib/haptics'
import { useT } from '@/app/i18n/useT'
import { MAX_BOOKMARKS, normalizeBookmarks } from '@/domain/audioBookmarks'
import type { AudioPart, EntryPart, VideoPart } from '@/domain/types'
import { acquireMediaUrl, invalidateMediaUrl, useMediaRevision } from '@/app/mediaCache'
import { useMeetingTimeWarning } from './meetingTime'

const KEYFRAMES =
  '@keyframes aji-wave { 0%,100% { transform: scaleY(0.35); } 50% { transform: scaleY(1); } } ' +
  '@keyframes aji-pulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(0.7); } }'

/** Local keyframes for the recording waveform + pulsing dot. Render once at the root. */
export function CaptureKeyframes() {
  return <style dangerouslySetInnerHTML={{ __html: KEYFRAMES }} />
}

export function fmtDur(sec: number): string {
  // D1 ①：Infinity/NaN 直出会渲成 "Infinity:NaN" / "NaN:NaN"——首行钳缺省。
  if (!Number.isFinite(sec)) return '00:00'
  const m = Math.floor(sec / 60)
  const s = Math.max(0, Math.floor(sec) % 60)
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return mm + ':' + ss
}

// ── Live waveform: 7 pri bars, animated — shown while voice-recording ──
const LIVE_HEIGHTS = [18, 40, 26, 54, 30, 46, 20]
// 与 RealtimeWave 同律（7 大条版）；当前无调用方，保留给全屏录音态复用。
export function LiveWaveform() {
  return <RealtimeWave bars={7} barWidth={5} gap={15} maxHeight={54} />
}

// ── Toast: brief auto-dismiss message ──
export function Toast({ message, onDone }: { message: string; onDone: () => void }) {
  useEffect(() => {
    const id = window.setTimeout(onDone, 1600)
    return () => window.clearTimeout(id)
  }, [onDone])
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-24 z-40 flex justify-center">
      <span className="rounded-btn bg-ink px-4 py-2 text-[13px] font-medium text-card shadow-pop">
        {message}
      </span>
    </div>
  )
}

// ── Auto-growing borderless textarea: the writing surface itself.
// Height tracks the whole paragraph. No border,
// no card — the page is the editor (flomo/Notes-style freedom).
//
// IME 安全约束：Android WebView 的中文/手写输入在 composition 期间若由 React
// 受控回写 value，会打断系统 InputConnection，出现字符倒序、光标跳走或丢字。
// 因此这里让 DOM 成为输入中的唯一事实源：uncontrolled + 外部重置时才同步
// .value；composition 期间连高度重排也推迟到结束后。 ──
export function AutoGrowTextarea({
  value,
  onChange,
  onKeyDown,
  placeholder,
  ariaLabel,
  minHeight,
  autoFocus,
  textareaRef,
  index,
  name = 'captureText',
  maxLength,
}: {
  index?: number
  name?: string
  maxLength?: number
  value: string
  onChange: (v: string) => void
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void
  placeholder?: string
  ariaLabel: string
  minHeight?: number
  autoFocus?: boolean
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>
}) {
  const innerRef = useRef<HTMLTextAreaElement>(null)
  const ref = textareaRef ?? innerRef
  const composingRef = useRef(false)
  const pendingExternalValueRef = useRef<string | null>(null)
  const lastReportedValueRef = useRef(value)

  const resize = useCallback((el: HTMLTextAreaElement) => {
    const scroll = el.closest('.capture-main')
    const top = scroll?.scrollTop ?? 0
    el.style.height = '0px'
    el.style.height = Math.max(minHeight ?? 0, el.scrollHeight) + 'px'
    if (scroll && scroll.scrollTop !== top) scroll.scrollTop = top
  }, [minHeight])

  const emit = (el: HTMLTextAreaElement) => {
    if (lastReportedValueRef.current === el.value) return
    lastReportedValueRef.current = el.value
    onChange(el.value)
  }

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const incoming = value
    const external = incoming !== lastReportedValueRef.current

    if (external) {
      // 父级主动清空/替换（保存、清空、恢复草稿）。若用户此刻仍在 IME
      // composition 中，先记下来，等 compositionend 后再一次落回 DOM，
      // 不能在候选词提交前抢写。
      if (composingRef.current) {
        pendingExternalValueRef.current = incoming
        return
      }
      if (el.value !== incoming) el.value = incoming
      lastReportedValueRef.current = incoming
      pendingExternalValueRef.current = null
    }

    if (!composingRef.current) resize(el)
  }, [value, resize, ref])

  // Reflow when the available line width or loaded title font changes.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      if (!composingRef.current) resize(el)
    })
    observer.observe(el)
    if (name === 'captureTitle') {
      void document.fonts?.ready.then(() => {
        if (el.isConnected && !composingRef.current) resize(el)
      })
    }
    return () => observer.disconnect()
  }, [ref, resize, name])

  useEffect(() => {
    if (autoFocus) ref.current?.focus()
  }, [autoFocus, ref])

  return (
    <textarea
      ref={ref}
      name={name}
      data-index={index}
      maxLength={maxLength}
      aria-label={ariaLabel}
      defaultValue={value}
      onInput={e => {
        if ((e.nativeEvent as InputEvent).isComposing) composingRef.current = true
        emit(e.currentTarget)
      }}
      onCompositionStart={() => {
        composingRef.current = true
      }}
      onCompositionEnd={(e) => {
        composingRef.current = false
        const el = e.currentTarget
        const pending = pendingExternalValueRef.current
        if (pending !== null) {
          pendingExternalValueRef.current = null
          if (el.value !== pending) el.value = pending
          lastReportedValueRef.current = pending
          resize(el)
          return
        }
        emit(el)
        resize(el)
      }}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      rows={1}
      className="block w-full resize-none bg-transparent text-ink caret-pri outline-none"
      style={{ minHeight }}
    />
  )
}

function BookmarkCount({ count }: { count: number }) {
  const t = useT()
  return count === 1 ? t('capture.oneBookmark') : t('capture.bookmarkCount', { count })
}

// Native controls also work for media restored from another session. A lease
// belongs to one revision of one ref, and must be released even on a late read.
export function MediaPart({ part, preview, onRemove }: {
  part: AudioPart | VideoPart
  preview?: string
  onRemove: () => void
}) {
  const t = useT()
  const revision = useMediaRevision(part.ref)
  const [loaded, setLoaded] = useState<{ revision: string; url?: string }>()
  const [failed, setFailed] = useState<string>()
  const audio = part.type === 'audio'
  const bookmarkCount = audio ? normalizeBookmarks(part.bookmarks, part.durationSec).length : 0

  useEffect(() => {
    if (preview) return
    let cancelled = false
    let release: (() => void) | undefined
    void acquireMediaUrl(part.ref).catch(() => null).then(lease => {
      if (cancelled) { lease?.release(); return }
      release = lease?.release
      setLoaded({ revision, url: lease?.url })
    })
    return () => { cancelled = true; release?.() }
  }, [part.ref, preview, revision])

  const current = loaded?.revision === revision ? loaded : undefined
  const url = preview ?? current?.url
  const label = audio
    ? t(part.meeting ? 'capture.meeting.part' : 'capture.voicePart', { duration: fmtDur(part.durationSec) })
    : t('detail.partType.video')
  const MediaIcon = audio ? (part.meeting ? UsersRound : Mic) : Video
  return <div className={audio ? 'capture-audio-part' : 'capture-media-part capture-video-part'} data-media-ref={part.ref}>
    <div className="capture-media-heading">
      <MediaIcon className="shrink-0" size={16} aria-hidden />
      <span className="capture-media-title">
        <span>{label}{!audio && ' · ' + fmtDur(part.durationSec)}</span>
        {bookmarkCount > 0 && <span className="capture-media-bookmarks">
          <Bookmark size={13} fill="currentColor" aria-hidden />
          <BookmarkCount count={bookmarkCount} />
        </span>}
      </span>
      <button type="button" onClick={onRemove} aria-label={t(audio ? 'capture.aria.removeVoice' : 'capture.aria.removePart')}>
        <X size={17} />
      </button>
    </div>
    {failed === revision || (current && !url) ? (
      <div className="capture-media-failure">
        {t(audio ? 'detail.audioUnavailable' : 'detail.videoUnavailable')}
        <button type="button" onClick={() => {
          setFailed(undefined)
          invalidateMediaUrl(part.ref)
        }}>{t('common.retry')}</button>
      </div>
    ) : !url ? <span role="status">{t('common.loading')}</span>
      : audio ? <audio controls src={url} preload="metadata" aria-label={label} onError={() => setFailed(revision)} />
        : <video controls playsInline src={url} preload="metadata" aria-label={label} onError={() => setFailed(revision)} />}
    {part.transcript && <p>{part.transcript}</p>}
  </div>
}

// ── Realtime waveform: canvas bars driven by AnalyserNode 频谱（真实采样）。
// analyser 不可得（Capacitor 适配器 / AudioContext 失败）→ 回退 CSS 假条。
// 语音能量集中在低频段，取 bin 1..~60 均分 N 桶；lerp 平滑避免视觉跳动。
function RealtimeWave({ bars, barWidth, gap, maxHeight }: { bars: number; barWidth: number; gap: number; maxHeight: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(() => getMicAnalyser())

  // startAudio 异步——VoiceBar 挂载时 analyser 可能尚未就绪，轮询几次再放弃。
  useEffect(() => {
    if (analyser) return
    let tries = 0
    const timer = setInterval(() => {
      const a = getMicAnalyser()
      if (a || ++tries >= 10) {
        clearInterval(timer)
        if (a) setAnalyser(a)
      }
    }, 150)
    return () => clearInterval(timer)
  }, [analyser])

  useEffect(() => {
    if (!analyser) return
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const dpr = window.devicePixelRatio || 1
    const width = bars * barWidth + (bars - 1) * gap
    canvas.width = width * dpr
    canvas.height = maxHeight * dpr
    ctx.scale(dpr, dpr)
    const data = new Uint8Array(analyser.frequencyBinCount)
    const levels = new Array<number>(bars).fill(0)
    let raf = 0
    const draw = () => {
      analyser.getByteFrequencyData(data)
      ctx.clearRect(0, 0, width, maxHeight)
      ctx.fillStyle = getComputedStyle(canvas).color || '#1d4ed8'
      for (let i = 0; i < bars; i++) {
        // 桶映射：跳过 DC bin，语音能量区（约 bin 1-60）均分。
        const from = 1 + Math.floor((i * 59) / bars)
        const to = 1 + Math.floor(((i + 1) * 59) / bars)
        let sum = 0
        for (let b = from; b <= to && b < data.length; b++) sum += data[b]
        const avg = sum / Math.max(1, to - from + 1) / 255
        // 平方曲线压小噪声、保留峰值动态；下限 0.08 让静默时仍有微小呼吸条。
        const target = Math.max(0.08, avg * avg * 1.4)
        levels[i] += (Math.min(1, target) - levels[i]) * 0.35
        const h = Math.max(2, levels[i] * maxHeight)
        const x = i * (barWidth + gap)
        const y = (maxHeight - h) / 2
        ctx.beginPath()
        ctx.roundRect(x, y, barWidth, h, barWidth / 2)
        ctx.fill()
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [analyser, bars, barWidth, gap, maxHeight])

  if (!analyser) {
    // CSS 假条回退（与原 aji-wave 动画一致）
    return (
      <span className="flex items-center" style={{ gap }}>
        {LIVE_HEIGHTS.slice(0, bars).map((h, i) => (
          <span
            key={i}
            className="rounded-[2px] bg-pri"
            style={{
              width: barWidth,
              height: Math.min(h, maxHeight),
              transformOrigin: 'center',
              animation: 'aji-wave 1s ease-in-out ' + i * 0.12 + 's infinite',
            }}
          />
        ))}
      </span>
    )
  }
  const cssWidth = bars * barWidth + (bars - 1) * gap
  return <canvas ref={canvasRef} style={{ width: cssWidth, height: maxHeight }} aria-hidden="true" />
}

// Keep timer ticks local. A suspended WebView can skip many ticks at once.
function RecordingTimer({ pausedAt }: { pausedAt?: number }) {
  const t = useT()
  const meeting = useUiStore(s => s.capture.recordingMeeting)
  const startedAt = useUiStore(s => s.capture.recordingStartedAt)
  const [mountedAt] = useState(Date.now)
  const start = startedAt ?? mountedAt
  const [now, setNow] = useState(Date.now)
  const elapsed = Math.max(0, (pausedAt ?? now) - start) / 1000
  useLayoutEffect(() => {
    if (pausedAt != null) return
    let timeout: number
    const sync = () => {
      window.clearTimeout(timeout)
      const time = Date.now()
      const ms = Math.max(0, time - start)
      setNow(time)
      timeout = window.setTimeout(sync, 1000 - ms % 1000)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.clearTimeout(timeout)
    }
  }, [start, pausedAt])
  return (
    <span className="capture-voice-bar__timer" role="timer" aria-live="off">
      <span className="capture-voice-bar__label" aria-live="polite">
        {pausedAt == null && <span className="capture-voice-bar__dot" aria-hidden />}
        {t(pausedAt != null ? 'capture.pausedLabel' : meeting ? 'capture.meeting.recording' : 'capture.recordingLabel')}
      </span>
      {fmtDur(elapsed)}
    </span>
  )
}

function MeetingTimeNotice() {
  const t = useT()
  const { stage, limit } = useMeetingTimeWarning()
  return <p className="capture-voice-bar__limit" aria-live="polite" aria-atomic="true">
    {stage && <>
      <Clock3 size={16} className="mt-0.5 shrink-0 text-pri" aria-hidden />
      {stage === 'near' ? t('capture.meeting.nearLimit', { time: fmtDur(limit) }) : t('capture.meeting.limitReached')}
    </>}
  </p>
}

export function VoiceBar({ onStop }: { onStop: () => void }) {
  const t = useT()
  const meeting = useUiStore(s => s.capture.recordingMeeting)
  const transcriptOnly = useUiStore(s => s.capture.transcriptOnly)
  const canPause = useUiStore(s => s.capture.canPauseRecording)
  const pausedAt = useUiStore(s => s.capture.recordingPausedAt)
  const paused = pausedAt != null
  const togglePause = useUiStore(s => paused ? s.resumeRecording : s.pauseRecording)
  const toggleLabel = t(paused ? 'capture.resumeRecording' : 'capture.pauseRecording')
  const [toggleFailed, setToggleFailed] = useState(false)
  const bookmarks = useUiStore(s => s.capture.recordingBookmarks)
  const mark = useUiStore(s => s.markRecording)
  const undo = useUiStore(s => s.undoRecordingMark)
  const markButton = useRef<HTMLButtonElement>(null)
  const pauseButton = useRef<HTMLButtonElement>(null)
  const count = bookmarks?.length ?? 0
  const last = bookmarks?.at(-1)
  const full = count >= MAX_BOOKMARKS

  return (
    <footer className="capture-voice-bar animate-slide-up">
      {meeting && !transcriptOnly && <MeetingTimeNotice />}
      {toggleFailed && <p role="alert" className="pt-2 text-center text-xs text-catFail">
        {t(paused ? 'capture.resumeFailed' : 'capture.pauseFailed')}
      </p>}
      {transcriptOnly ? <p role="status" className="pb-1 text-center text-xs text-t2">{t('capture.transcriptOnly')}</p> :
      <div className="capture-voice-bar__feedback">
        <span role="status" aria-atomic="true" className={last === undefined ? 'sr-only' : 'capture-voice-bar__summary'}>
          {last !== undefined && <>
            <Bookmark size={15} fill="currentColor" aria-hidden />
            <strong>{t('capture.markedAt', { time: fmtDur(last) })}</strong>
            <span aria-hidden>·</span>
          </>}
          {full ? t('capture.bookmarkLimit', { count }) : <BookmarkCount count={count} />}
        </span>
        {last !== undefined && (
          <button type="button" className="capture-voice-bar__undo" aria-label={t('capture.undoRecordingMark')}
            onClick={() => {
              if (count === 1) (paused ? pauseButton : markButton).current?.focus({ preventScroll: true })
              undo()
            }}>
            <Undo2 size={16} aria-hidden />
            {t('capture.undo')}
          </button>
        )}
      </div>}
      <div className="capture-voice-bar__controls">
        <div className="capture-voice-bar__indicator" aria-hidden>
          {paused ? <Pause size={18} fill="currentColor" /> : (
            <span className="capture-voice-bar__wave">
              <RealtimeWave bars={7} barWidth={2.5} gap={2} maxHeight={24} />
            </span>
          )}
        </div>
        <RecordingTimer pausedAt={pausedAt} />
        {!transcriptOnly && <button ref={markButton} type="button" className="capture-voice-bar__mark" disabled={paused || full}
          aria-label={t('capture.markRecording')} onClick={mark}>
          <BookmarkPlus size={18} aria-hidden />
          {t('capture.markRecording')}
        </button>}
        {canPause && !transcriptOnly && <button ref={pauseButton} type="button" className="capture-voice-bar__pause"
          aria-label={toggleLabel} title={toggleLabel} onClick={() => setToggleFailed(!togglePause())}>
          {paused ? <Play size={21} fill="currentColor" aria-hidden /> : <Pause size={21} fill="currentColor" aria-hidden />}
        </button>}
        <button type="button" className="capture-voice-bar__stop" aria-label={t('capture.aria.stopRecording')} onClick={onStop}>
          <span className="block size-5 rounded-[3px]" />
        </button>
      </div>
    </footer>
  )
}

// ── Interim transcription bubble (shown in main area during recording) ──
// Wave 3 #2: live transcript shown inline below the parts list so the user
// can see what's being captured without a full-screen takeover.
export function InterimBubble({ liveTranscript }: { liveTranscript: string }) {
  const t = useT()
  const meeting = useUiStore(s => s.capture.recordingMeeting)
  const paused = useUiStore(s => s.capture.recordingPausedAt != null)
  if (meeting) {
    return <div className="capture-interim">
      <p className="flex items-center gap-2 text-sm font-medium text-pri">
        <UsersRound className="shrink-0" size={17} aria-hidden />
        {t('capture.meeting.title')} · {meeting.speakerCount
          ? t('capture.meeting.count', { count: meeting.speakerCount }) : t('capture.meeting.auto')}
      </p>
      <p className="capture-interim__text">{t('capture.meeting.pending')}</p>
    </div>
  }
  if (!liveTranscript) return null
  return (
    <div className="capture-interim rounded-card border border-pri/20 bg-card p-3 animate-fade-in-up">
      <p className="capture-interim__label flex items-center gap-1.5 text-[11px] font-medium text-pri">
        {!paused && <span className="inline-block size-1.5 animate-pulse rounded-full bg-pri" />}
        {t(paused ? 'capture.pausedLabel' : 'capture.transcribing')}
      </p>
      <p className="capture-interim__text mt-1.5 min-h-[1.5em] text-[13px] leading-relaxed text-t2">
        {liveTranscript}
      </p>
    </div>
  )
}

// ── No-mic denial panel ──
// D3: On Capacitor native, navigator.permissions.query is unreliable — the panel
// may show even when the system permission is granted. The retry button probes
// with an actual getUserMedia call (via requestMicPermission) to re-detect.
export function NoMicPanel({ onUseText, onRetry }: { onUseText: () => void; onRetry: () => void }) {
  const isNative = Capacitor.isNativePlatform()
  const t = useT()
  return (
    <div className="capture-no-mic flex flex-col items-center gap-4 px-6 py-16 text-center">
      <div className="capture-no-mic__icon flex size-20 items-center justify-center rounded-full border border-brd bg-card">
        <Mic size={32} strokeWidth={1.8} className="text-t3" />
      </div>
      <div>
        <p className="text-[16px] font-bold text-ink">{t('capture.micDeniedTitle')}</p>
        <p className="mt-2 max-w-[280px] text-[12px] leading-relaxed text-t2">
          {isNative
            ? t('capture.micDeniedNative')
            : t('capture.micDeniedWeb')}
        </p>
      </div>
      <div className="flex w-full max-w-[280px] gap-3">
        <button
          type="button"
          onClick={onUseText}
          className="flex h-11 flex-1 items-center justify-center rounded-btn bg-pri text-[13px] font-medium text-white cursor-pointer transition duration-base ease-out active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card outline-none"
        >
          {t('capture.useText')}
        </button>
        <button
          type="button"
          onClick={onRetry}
          className="flex h-11 flex-1 items-center justify-center rounded-btn border border-brd bg-card text-[13px] font-medium text-t2 cursor-pointer transition duration-base ease-out active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card outline-none"
        >
          {t('common.retry')}
        </button>
      </div>
    </div>
  )
}

// ── Camera capture overlay. Owns startCamera/stopCamera lifecycle via effect.
// Wave 3 #1: mode (photo/video) is internal state + segmented toggle at top.
// 'photo' captures a still on shutter; 'video' toggles record on shutter.
// D8: video recording needs CAMERA + RECORD_AUDIO. If startCamera({video,audio})
// fails, we probe with {video-only} to distinguish camera-denied from mic-denied.
// When mic is denied for video, camera still works for photos — we show a banner
// and let the user switch to photo mode or record silent video. ──
export function CameraView({
  onPart,
  onClose,
}: {
  onPart: (part: EntryPart, blob: Blob, posterBlob?: Blob) => void
  onClose: () => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [mode, setMode] = useState<'photo' | 'video'>('photo')
  const [facing, setFacing] = useState<'user' | 'environment'>('environment')
  const [recording, setRecording] = useState(false)
  const [denied, setDenied] = useState(false)
  // D8: camera is granted but mic is not — video mode can preview (video-only
  // stream) but recording will be silent. User should switch to photo or grant mic.
  const [micDeniedForVideo, setMicDeniedForVideo] = useState(false)
  const [busy, setBusy] = useState(false)
  // 快门白闪：key 递增触发一次性 fade-out 覆盖层（模拟系统相机快门反馈）。
  const [flashKey, setFlashKey] = useState(0)
  const t = useT()

  // Start camera on mount / facing switch / mode switch; release on unmount +
  // when the PWA is backgrounded (pagehide) so the camera light doesn't stay on.
  useEffect(() => {
    let active = true
    void (async () => {
      const withAudio = mode === 'video'
      const ok = await di.capture.startCamera({
        preview: videoRef.current ?? undefined,
        facingMode: facing,
        withAudio,
      })
      if (!active) {
        void di.capture.stopCamera()
        return
      }
      if (ok) {
        setDenied(false)
        setMicDeniedForVideo(false)
        return
      }
      // D8: startCamera with audio failed. If we were requesting audio (video
      // mode), probe with video-only to check if the camera itself is granted.
      if (withAudio) {
        const probeOk = await di.capture.startCamera({
          preview: videoRef.current ?? undefined,
          facingMode: facing,
          withAudio: false,
        })
        if (!active) {
          void di.capture.stopCamera()
          return
        }
        if (probeOk) {
          // Camera works, mic doesn't — keep stream for photo mode / silent video.
          setDenied(false)
          setMicDeniedForVideo(true)
          return
        }
      }
      // Camera itself is denied (or probe also failed).
      setDenied(true)
      setMicDeniedForVideo(false)
    })()
    const onHide = () => { void di.capture.stopCamera() }
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      void di.capture.stopCamera()
    }
  }, [facing, mode])

  const handleShutter = async () => {
    if (busy || denied) return
    setBusy(true)
    try {
      if (mode === 'photo') {
        // 快门反馈先行（不等抓帧 await）——白闪+触感即时，感知零延迟。
        haptic('medium')
        setFlashKey((k) => k + 1)
        const r = await di.capture.capturePhoto()
        // D7: mark mediaType='image' so LLM prompt can chunk "以下图片内容：".
        if (r) onPart({ type: 'video', ref: r.ref, durationSec: 0, mime: r.mime, mediaType: 'image' }, r.blob)
        // 白闪 250ms 播完再关视图——否则 CameraView 秒卸，闪根本不可见。
        await new Promise((res) => setTimeout(res, 220))
        void di.capture.stopCamera()
        onClose()
      } else {
        if (!recording) {
          haptic('light')
          await di.capture.startVideo()
          setRecording(true)
        } else {
          const r = await di.capture.stopVideo()
          setRecording(false)
          // D7: mark mediaType='video' so LLM prompt can chunk "以下视频内容：".
          // Q6 ②: poster 帧透传（落 OPFS 由 capture 屏 addMediaPart 负责）。
          if (r) onPart({ type: 'video', ref: r.ref, durationSec: Math.max(1, Math.round(r.durationSec)), mime: r.mime, mediaType: 'video' }, r.blob, r.posterBlob)
          void di.capture.stopCamera()
          onClose()
        }
      }
    } catch (e) {
      console.error('[capture] camera shutter failed', e)
      setRecording(false)
    } finally {
      setBusy(false)
    }
  }

  const handleClose = async () => {
    if (recording) {
      try { await di.capture.stopVideo() } catch { /* noop */ }
      setRecording(false)
    }
    void di.capture.stopCamera()
    onClose()
  }

  const switchMode = (m: 'photo' | 'video') => {
    if (m === mode || recording || busy) return
    setMode(m)
  }

  return (
    <div className="absolute inset-0 z-30 flex flex-col bg-black">
      <div className="flex h-12 shrink-0 items-center justify-between px-4 text-white">
        <button
          type="button"
          onClick={handleClose}
          aria-label={t('capture.aria.closeCamera')}
          className="flex size-11 items-center justify-center rounded-full bg-white/15 cursor-pointer transition duration-base ease-out active:scale-90 focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card outline-none"
        >
          <X size={20} strokeWidth={2.2} />
        </button>
        {/* Wave 3 #1: segmented toggle to switch photo/video mode */}
        <div className="flex items-center rounded-full bg-white/15 p-0.5">
          {(['photo', 'video'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => switchMode(m)}
              disabled={recording || busy}
              className={cn(
                'flex min-h-11 items-center justify-center gap-1 rounded-full px-3 text-[13px] font-medium cursor-pointer transition duration-base ease-out active:scale-[0.97] disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card outline-none',
                mode === m ? 'bg-white text-black' : 'text-white/80',
              )}
            >
              {m === 'photo' ? <Camera size={14} strokeWidth={2.2} /> : <Video size={14} strokeWidth={2.2} />}
              {m === 'photo' ? t('capture.modePhoto') : t('capture.modeVideo')}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setFacing((f) => (f === 'user' ? 'environment' : 'user'))}
          disabled={recording}
          aria-label={t('capture.aria.switchCamera')}
          className="flex size-11 items-center justify-center rounded-full bg-white/15 cursor-pointer transition duration-base ease-out active:scale-90 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card outline-none"
        >
          <Camera size={18} strokeWidth={2.2} />
        </button>
      </div>

      {/* D8: mic denied for video — show banner so user knows recording will be silent */}
      {micDeniedForVideo && mode === 'video' && !denied && (
        <div className="shrink-0 bg-amber-500/90 px-4 py-2 text-center text-[12px] font-medium text-white">
          {t('capture.videoMicDenied')}
        </div>
      )}

      <div className="relative flex-1 overflow-hidden">
        {denied ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center text-white/80">
            <Camera size={36} strokeWidth={1.6} />
            <p className="text-[14px] font-medium">{t('capture.cameraDeniedTitle')}</p>
            <p className="max-w-[260px] text-[12px] leading-relaxed text-white/60">
              {t('capture.cameraDeniedHint')}
            </p>
            <button
              type="button"
              onClick={handleClose}
              className="mt-2 flex h-11 items-center justify-center rounded-btn bg-white/15 px-5 text-[13px] font-medium text-white cursor-pointer transition duration-base ease-out active:scale-95 focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card outline-none"
            >
              {t('common.back')}
            </button>
          </div>
        ) : (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className={cn(
              'h-full w-full object-cover',
              facing === 'user' && '-scale-x-100',
            )}
          />
        )}
        {/* 快门白闪：只在预览区闪（不盖顶栏/快门钮），250ms 消隐对齐系统相机。 */}
        {flashKey > 0 && (
          <motion.div
            key={flashKey}
            initial={{ opacity: 0.85 }}
            animate={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: 'easeOut' }}
            onAnimationComplete={() => setFlashKey(0)}
            className="pointer-events-none absolute inset-0 z-10 bg-white"
          />
        )}
      </div>

      <div className="flex h-32 shrink-0 items-center justify-center gap-10">
        <span className="w-12" />
        <button
          type="button"
          onClick={handleShutter}
          disabled={busy || denied}
          aria-label={mode === 'video' ? (recording ? t('capture.aria.stopRecord') : t('capture.aria.startRecord')) : t('capture.aria.takePhoto')}
          className={cn(
            'flex items-center justify-center rounded-full border-4 border-white bg-white/10 cursor-pointer transition duration-base ease-out active:scale-95 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card outline-none',
            recording ? 'size-16 border-red-500' : 'size-[68px]',
          )}
        >
          <span className={cn('rounded-full', recording ? 'size-6 bg-red-500' : 'size-14 bg-white')} />
        </button>
        <span className="flex w-12 justify-center">
          {recording && (
            <span className="flex items-center gap-1 text-[11px] font-medium text-red-400">
              <span
                className="inline-block size-2 rounded-full bg-red-500"
                style={{ animation: 'aji-pulse 1s ease-in-out infinite' }}
              />
              REC
            </span>
          )}
        </span>
      </div>
    </div>
  )
}
