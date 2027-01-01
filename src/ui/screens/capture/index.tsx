import { getCurrentLang } from '@/app/currentLang'
import { getOwnerRevision } from '@/app/currentOwner'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link2, X } from 'lucide-react'
import { visibleNote } from '@/app/focusChat'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { useUiStore } from '@/app/store'
import { useAccountStore } from '@/app/accountStore'
import { useQuotaStore } from '@/app/quotaStore'
import { di } from '@/app/di'
import { useT } from '@/app/i18n/useT'
import { enrichLocation } from '@/adapters/geocoding'
import type { EntryPart } from '@/domain/types'
import { isPhotoPart, posterRefOf } from '@/domain/mediaRef'
import type { PhotoItem } from '@/ui/folio'
import { AutoGrowTextarea, CameraView, CaptureKeyframes, InterimBubble, NoMicPanel, Toast, VoiceBar } from './widgets'
import { CaptureHeader, CaptureMeta, CaptureToolbar, PhotoToolbar } from './EditorControls'
import { MeetingSheet } from './MeetingSheet'
import { PartsFlow } from './PartsFlow'
import { hasContent, usePartsEditor } from './usePartsEditor'
import './capture.css'

// Task 16: toast 可携带可选 action（"注册网络账号"链接），pointer-events 启用以便点击。
function ActionToast({
  message,
  actionLabel,
  onAction,
  onDone,
}: {
  message: string
  actionLabel?: string
  onAction?: () => void
  onDone: () => void
}) {
  useEffect(() => {
    const id = window.setTimeout(onDone, 3200)
    return () => window.clearTimeout(id)
  }, [onDone])
  return (
    <div className="pointer-events-auto absolute inset-x-0 bottom-24 z-40 flex justify-center px-4">
      <div className="flex max-w-full items-center gap-3 rounded-btn bg-ink px-4 py-2.5 text-[13px] font-medium text-card shadow-pop">
        <span className="flex-1">{message}</span>
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={() => { onAction(); onDone() }}
            className="shrink-0 rounded-btn bg-pri px-2.5 py-1 text-[12px] font-semibold text-white active:opacity-70"
          >
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  )
}

type View = 'compose' | 'camera'

// A long paragraph is part of the page, not an inner scroll area. Measure
// only the lines through the caret without touching the IME's active field.
function writingBounds(field: HTMLTextAreaElement, available: number) {
  const bounds = field.getBoundingClientRect()
  if (!available || bounds.height <= available - 40 || !field.parentElement) return bounds
  const line = parseFloat(getComputedStyle(field).lineHeight)
  const probe = field.cloneNode(false) as HTMLTextAreaElement
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText = 'position:absolute;visibility:hidden;inset:0 auto auto 0;height:0;min-height:0;width:' + bounds.width + 'px'
  probe.value = field.value.slice(0, field.selectionEnd) + '\u200b'
  field.parentElement.appendChild(probe)
  const bottom = bounds.top + probe.scrollHeight
  probe.remove()
  return { top: bottom - line, bottom }
}

// Use a separate editor session for every account. This also scopes the
// local undo stack and immediate preview URLs to the owner that created them.
export default function Capture() {
  const revision = useUiStore(() => getOwnerRevision())
  return <CaptureSession key={revision} />
}

function CaptureSession() {
  const navigate = useNavigate()
  const fromReview = useLocation().state?.fromReview === true
  const source = useUiStore(s => s.capture.reflectionOf
    ? s.entries.find(e => e.id === s.capture.reflectionOf && visibleNote(e)) : undefined)
  const leave = () => fromReview && window.history.state?.idx > 0 ? navigate(-1) : navigate('/')
  const parts = useUiStore((s) => s.capture.parts)
  const recording = useUiStore((s) => s.capture.recording)
  const saving = useUiStore((s) => s.capture.saving)
  const micDenied = useUiStore((s) => s.capture.micDenied)
  const finalized = useUiStore((s) => s.capture.finalized)
  const interim = useUiStore((s) => s.capture.interim)
  const location = useUiStore((s) => s.capture.location)
  const title = useUiStore((s) => s.capture.title)
  const hydrated = useUiStore((s) => s.hydrated)
  const startRecording = useUiStore((s) => s.startRecording)
  const stopRecording = useUiStore((s) => s.stopRecording)
  const finishSave = useUiStore((s) => s.finishSave)
  const allowMic = useUiStore((s) => s.allowMic)
  const clearDraft = useUiStore((s) => s.clearDraft)
  const saveDraft = useUiStore((s) => s.saveDraft)
  const primeLocation = useUiStore((s) => s.primeLocation)
  const t = useT()

  const [view, setView] = useState<View>('compose')
  const meetingsEnabled = import.meta.env.VITE_AIJI_MEETINGS !== 'off'
  const [meetingOpen, setMeetingOpen] = useState(false)
  const [retryMeeting, setRetryMeeting] = useState(false)
  const [openedAt] = useState(() => new Date())
  const resumedAt = useUiStore(s => s.drafts.find(d => d.id === s.capture.resumedDraftId)?.createdAt)
  const editor = usePartsEditor()
  const [stacked, setStacked] = useState(false)
  const [writingIndex, setWritingIndex] = useState<number>()
  const selected = editor.selectedIndex === undefined ? undefined : parts[editor.selectedIndex]
  const photos: PhotoItem[] = parts.flatMap((part, index) =>
    part.type === 'video' && isPhotoPart(part) ? [{ part, index }] : [])
  const count = parts.filter(hasContent).length
  const [newMedia, setNewMedia] = useState<string>()
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({})
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const captureMainRef = useRef<HTMLElement>(null)
  const activeWritingRef = useRef<HTMLTextAreaElement | null>(null)
  const blurTimerRef = useRef<number | null>(null)
  const [writing, setWriting] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [saveError, setSaveError] = useState(false)
  const [acquiring, setAcquiring] = useState(false)
  const acquiringRef = useRef(false)
  // Task 16: 富 toast（带可选 action 链接）—— 采集失败引导 / session 过期。
  const [actionToast, setActionToast] = useState<{
    message: string
    actionLabel?: string
    onAction?: () => void
  } | null>(null)

  // Task 16: quota 耗尽 + 账号态。keySource 默认 'byok'（domain types: undefined→byok）。
  // quota 仅对 builtin 用户有意义（byok 用自己的 key，不耗内置额度）。
  const account = useAccountStore((s) => s.account)
  const sessionStale = useAccountStore((s) => s.sessionStale)
  const quotaExhausted = useQuotaStore((s) => s.exhausted)
  const settings = useUiStore((s) => s.settings)
  const keySource = settings?.keySource ?? 'byok'
  const isGuest = !account || account.type === 'guest'
  // 额度仅影响 AI 服务和会议校验，本地采集与草稿始终可用。
  const aiQuotaExhausted = keySource === 'builtin' && quotaExhausted

  // Task 16: session 过期信号——accountStore hydrate 时 refresh 失败置 sessionStale=true（网络
  // 抖动）或 sessionExpired=true（确定性失效）。两者都提示；expired 时设置页额度行显重登 CTA。
  // 此处不自动 logout（spec: LLM 失败只伤 AI 层；让用户看到失败条目再手动登出）。
  const sessionExpired = useAccountStore((s) => s.sessionExpired)
  useEffect(() => {
    if (!sessionStale && !sessionExpired) return
    setActionToast({
      message: t('capture.sessionStale'),
    })
  }, [sessionStale, sessionExpired, t])
  const resumedId = useUiStore(s => s.capture.resumedDraftId)
  const [dismissedId, setDismissedId] = useState<string>()
  // 键盘会同时压缩可视高度、上移底部 inset；两者生效的时序在不同 ROM/WebView
  // 上并不一致。输入框聚焦、文本增长和 viewport 尺寸变化后都做一次最小滚动，
  // 只调整采集页自己的滚动容器，避免把外层 BareLayout 一起滚动。
  const revealWritingSurface = useCallback((behavior: ScrollBehavior = 'auto') => {
    const scroller = captureMainRef.current
    const target = activeWritingRef.current
    if (!scroller || !target || !scroller.contains(target)) return
    const scrollerRect = scroller.getBoundingClientRect()
    const targetRect = writingBounds(target, scrollerRect.height)
    const inset = 20
    let delta = 0
    if (targetRect.bottom > scrollerRect.bottom - inset) {
      delta = targetRect.bottom - scrollerRect.bottom + inset
    } else if (targetRect.top < scrollerRect.top + inset) {
      delta = targetRect.top - scrollerRect.top - inset
    }
    if (delta !== 0) {
      if (typeof scroller.scrollBy === 'function') {
        scroller.scrollBy({ top: delta, behavior })
      } else {
        scroller.scrollTop += delta
      }
    }
  }, [])

  const beginWriting = useCallback((target: HTMLTextAreaElement) => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current)
      blurTimerRef.current = null
    }
    activeWritingRef.current = target
    setWritingIndex(target.dataset.index ? Number(target.dataset.index) : undefined)
    setWriting(true)
  }, [])

  const focusComposer = useCallback((behavior: ScrollBehavior = 'auto') => {
    const composer = composerRef.current
    if (!composer) return
    beginWriting(composer)
    composer.focus({ preventScroll: true })
    window.requestAnimationFrame(() => revealWritingSurface(behavior))
  }, [beginWriting, revealWritingSurface])

  useEffect(() => {
    if (!writing) return
    const frame = window.requestAnimationFrame(() => revealWritingSurface())
    return () => window.cancelAnimationFrame(frame)
  }, [writing, parts, title, revealWritingSurface])

  useEffect(() => {
    if (!writing) return
    const visualViewport = window.visualViewport
    const page = captureMainRef.current?.parentElement
    const scheduleReveal = () => {
      // On web the keyboard may only shrink the visual viewport. Native
      // WebView already shrinks the frame or applies --safe-ime in BareLayout.
      if (visualViewport && visualViewport.scale === 1 && visualViewport.height < window.innerHeight - 80) {
        const gap = Math.max(0, (page?.getBoundingClientRect().top ?? 0) - visualViewport.offsetTop)
        page?.style.setProperty('--capture-viewport', (visualViewport.height - gap) + 'px')
      } else page?.style.removeProperty('--capture-viewport')
      window.requestAnimationFrame(() => revealWritingSurface())
    }
    scheduleReveal()
    visualViewport?.addEventListener('resize', scheduleReveal)
    visualViewport?.addEventListener('scroll', scheduleReveal)
    window.addEventListener('resize', scheduleReveal)
    // 等键盘动画和 --safe-ime 注入都稳定后再校正一次。
    const settleTimer = window.setTimeout(scheduleReveal, 320)
    return () => {
      visualViewport?.removeEventListener('resize', scheduleReveal)
      visualViewport?.removeEventListener('scroll', scheduleReveal)
      window.removeEventListener('resize', scheduleReveal)
      window.clearTimeout(settleTimer)
      page?.style.removeProperty('--capture-viewport')
    }
  }, [writing, revealWritingSurface])

  useEffect(() => () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current)
  }, [])

  // Mirror into a ref so the unmount cleanup revokes the latest object URLs.
  const urlsRef = useRef<Record<string, string>>({})
  urlsRef.current = mediaUrls
  useEffect(() => () => { Object.values(urlsRef.current).forEach((u) => URL.revokeObjectURL(u)) }, [])

  // Keep a deleted preview only as long as undo can still bring it back.
  useEffect(() => {
    const live = new Set(parts.flatMap(p => p.type === 'text' ? [] : [p.ref]))
    for (const action of editor.history) {
      if (action.kind === 'remove' && action.part.type !== 'text') live.add(action.part.ref)
    }
    const retired = Object.keys(mediaUrls).filter(ref => !live.has(ref))
    if (!retired.length) return
    const next = { ...mediaUrls }
    for (const ref of retired) {
      URL.revokeObjectURL(next[ref])
      delete next[ref]
    }
    setMediaUrls(next)
  }, [parts, editor.history, mediaUrls])

  const wantFocusRef = useRef(false)
  const navTimerRef = useRef<number | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // Empty review sessions should not attach the next ordinary quick note.
      // StrictMode remounts before this microtask.
      const { capture } = useUiStore.getState()
      if (capture.reflectionOf && !capture.recording && !capture.saving && !capture.resumedDraftId &&
          !capture.parts.length && !capture.title) {
        queueMicrotask(() => {
          if (!mounted.current && useUiStore.getState().capture === capture) {
            useUiStore.setState({ capture: { ...capture, reflectionOf: undefined } })
          }
        })
      }
      if (navTimerRef.current !== null) window.clearTimeout(navTimerRef.current)
    }
  }, [])

  // L1: 卸载时若在录音/相机 → 停 tracks，免麦克风指示灯/相机常驻（用户按 X 关、navigate 离开均触发 unmount）。
  // stopRecording 把在录音频 finalize 成 part 落到 store（post-unmount set 仍生效），stopCamera 释放相机流。
  useEffect(() => {
    const ownerRevision = getOwnerRevision()
    return () => {
      void di.capture.stopCamera()
      if (getOwnerRevision() !== ownerRevision) return
      if (useUiStore.getState().capture.recording) {
        void useUiStore.getState().stopRecording().catch((e) => console.warn('[capture] stop on exit failed', e))
      }
    }
  }, [])

  // NoMicPanel「改用文本」：面板卸载、Composer 挂载后再聚焦（wantFocusRef 延迟消费）。
  useEffect(() => {
    if (micDenied || !wantFocusRef.current) return
    wantFocusRef.current = false
    focusComposer()
  }, [micDenied, focusComposer])

  // recordLocation 修复：capture 屏挂载即取地点，覆盖文本/相机/相册条目（此前仅语音
  // startRecording 调 primeLocation → 其他条目类型 entry.location 恒丢）。幂等：recordLocation
  // 关/已取则 no-op。等 hydrated 再取，避免 boot 竞态用 seed 默认覆盖用户已关的设置。
  useEffect(() => {
    if (!hydrated) return
    primeLocation()
  }, [hydrated, primeLocation])

  // D5: async reverse-geocode the captured coordinates into a human-readable
  // address. Fires when location arrives (from primeLocation) and has no address
  // yet. Non-blocking — if the user saves before the address comes back, the
  // entry persists with lat/lng only. Guarded against re-enrichment (address set
  // → skip) to avoid infinite loops.
  useEffect(() => {
    if (!location) return
    if (location.address) return
    let cancelled = false
    void (async () => {
      const geoKey = (await di.secrets.get('geocoding:key')) ?? undefined
      const enriched = await enrichLocation(location, { key: geoKey })
      if (cancelled || !enriched.address) return
      useUiStore.setState((s) => ({
        capture: { ...s.capture, location: enriched },
      }))
    })()
    return () => { cancelled = true }
  }, [location])

  // The toolbar follows the photo across group boundaries, including
  // movement past text, videos, and voice recordings.
  useEffect(() => {
    const scroller = captureMainRef.current
    if (!scroller || view !== 'compose') return
    const active = editor.selectedIndex !== undefined
      ? scroller.querySelector<HTMLElement>('[data-selected]')
      : newMedia && Array.from(scroller.querySelectorAll<HTMLElement>('[data-media-ref]'))
          .find(node => node.dataset.mediaRef === newMedia)
    if (!active) return
    setNewMedia(undefined)
    const reveal = () => {
      const box = scroller.getBoundingClientRect()
      const target = active.getBoundingClientRect()
      if (target.top < box.top || target.bottom > box.bottom) {
        scroller.scrollTop += target.height > box.height || target.top < box.top
          ? target.top - box.top - 10 : target.bottom - box.bottom + 10
      }
    }
    reveal()
    if (editor.selectedIndex === undefined || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(scroller)
    observer.observe(active)
    return () => observer.disconnect()
  }, [editor.selectedIndex, editor.captioning, view, mediaUrls, newMedia])

  // Persist a media blob + add the part. Keeps a local object URL for live preview.
  const addMediaPart = (part: EntryPart, blob: Blob, posterBlob?: Blob) => {
    if (!mounted.current || part.type === 'text' || useUiStore.getState().capture.saving) return
    const url = URL.createObjectURL(blob)
    setNewMedia(part.ref)
    setMediaUrls((m) => ({ ...m, [part.ref]: url }))
    editor.insertMedia(part, blob)
    // Q6 ②：视频 poster 帧随主 blob 一并落 OPFS（键 posterRefOf(ref)）——列表 MediaThumb
    // 直出 <img> 免滚动解码。镜像主 blob 的 fire-and-forget 风格；失败仅记日志，消费方回落
    // <video #t=0.1>。durationSec>0 守卫：拍照 part（mediaType=image, durationSec=0）不存 poster。
    if (posterBlob && part.type === 'video' && part.durationSec > 0) {
      void di.storage.saveMedia(posterRefOf(part.ref), posterBlob).catch((e) => console.error('[capture] saveMedia poster failed', e))
    }
  }

  // D3: On Capacitor native (Android WebView), navigator.permissions.query is
  // unreliable — it may return 'denied'/'prompt' even when the system permission
  // is granted. Probe with an actual getUserMedia({audio:true}) call (via
  // requestMicPermission) to avoid false-negative denial. If the probe succeeds,
  // proceed to startRecording; if it fails, the NoMicPanel stays.
  // D3 修复：native 路径先 probe，成功才清 micDenied——此前 allowMic() 先清再 probe，
  // probe 失败时 micDenied 残留 false，UI 卡在无 NoMicPanel 但 startRecording 又失败。
  const beginAcquiring = () => {
    if (acquiringRef.current || useUiStore.getState().capture.saving) return false
    acquiringRef.current = true
    setAcquiring(true)
    return true
  }

  const endAcquiring = () => {
    acquiringRef.current = false
    setAcquiring(false)
  }

  const beginVoice = async (meeting?: { speakerCount?: number }) => {
    if (!beginAcquiring()) return
    try {
      if (micDenied && Capacitor.isNativePlatform()) {
        const ok = await di.capture.requestMicPermission()
        if (!ok || !mounted.current) return
      }
      if (micDenied) allowMic()
      if (meeting) {
        await startRecording({ meeting: true, ...meeting })
        // A microphone retry must not silently switch to ordinary voice capture.
        if (mounted.current) setRetryMeeting(useUiStore.getState().capture.micDenied)
      } else await startRecording()
      if (!mounted.current) await stopRecording()
    } catch {
      if (mounted.current) void showCaptureFailureToast()
    } finally {
      endAcquiring()
    }
  }
  const handleVoice = () => beginVoice()
  const handleStopVoice = () => {
    void stopRecording().then(() => {
      // The new clip may be several screens below the current paragraph.
      const clip = useUiStore.getState().capture.parts.at(-1)
      if (mounted.current && clip?.type === 'audio' && (clip.meeting || clip.bookmarks?.length)) setNewMedia(clip.ref)
    }).catch(() => showCaptureFailureToast())
  }

  const openCamera = () => {
    editor.rememberCaret(activeWritingRef.current)
    setView('camera')
  }

  const handleGallery = async () => {
    if (!beginAcquiring()) return
    editor.rememberCaret(activeWritingRef.current)
    try {
      const r = await di.capture.pickMedia()
      if (!r || !mounted.current) return
      addMediaPart(
        { type: 'video', ref: r.ref, durationSec: r.kind === 'image' ? 0 : Math.max(1, Math.round(r.durationSec)), mime: r.mime, mediaType: r.kind === 'image' ? 'image' : 'video' },
        r.blob,
        r.posterBlob,
      )
    } catch {
      if (mounted.current) void showCaptureFailureToast()
    } finally {
      endAcquiring()
    }
  }

  // Task 16: 采集失败引导——仅 guest 或 (byok 且未配 stt:key) 时附"注册网络账号"链接。
  // network+builtin 用户失败只显纯文案 toast（无链接）。
  const showCaptureFailureToast = async () => {
    const eligible = isGuest || (keySource === 'byok' && !(await di.secrets.get('stt:key')))
    if (eligible) {
      setActionToast({
        message: t('capture.captureFailed'),
        actionLabel: t('capture.registerNetwork'),
        onAction: () => navigate('/login'),
      })
    } else {
      setActionToast({ message: t('capture.captureFailedRetry') })
    }
  }

  // 直达参数：?mode=voice 仅进入记录页的语音准备态，不自动开录——
  // 由用户进入后再点一次「语音」才开始录音，避免误触直接录音。
  const [searchParams] = useSearchParams()
  const modeHandledRef = useRef(false)
  useEffect(() => {
    if (modeHandledRef.current) return
    const mode = searchParams.get('mode')
    if (!mode) return
    modeHandledRef.current = true
    // mode === 'voice'：只进入记录页展示录音按钮，不自动开录，第二次点击「语音」才录音。
    if (mode === 'voice') return
    else if (mode === 'camera') openCamera()
    else if (mode === 'gallery') void handleGallery()
    else if (mode === 'text') {
      focusComposer()
    }
    // eslint 依赖数组写全会每渲染重跑——guard ref 已保证幂等，刻意只在挂载消费。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  const handleTitleChange = (value: string) => {
    useUiStore.setState(s => ({ capture: { ...s.capture, title: value || undefined, hasLocalInput: true } }))
  }

  const handleClear = () => {
    if (window.confirm(t('capture.clearConfirm'))) {
      editor.reset()
      clearDraft()
      setSaveError(false)
      setToast(t('capture.cleared'))
    }
  }

  const handleSaveDraft = async () => {
    if (acquiringRef.current || useUiStore.getState().capture.saving) return
    if (!editor.prepareSave()) return
    setSaveError(false)
    setToast(null)
    const saved = await saveDraft()
    if (!mounted.current) return
    if (saved) {
      setDismissedId(useUiStore.getState().capture.resumedDraftId)
      setToast(t('capture.draftSaved'))
    } else setSaveError(true)
  }

  const handleSave = async () => {
    if (acquiringRef.current || useUiStore.getState().capture.saving) return
    if (!editor.prepareSave()) return
    setSaveError(false)
    setToast(null)
    const hasAudio = useUiStore.getState().capture.parts.some((p) => p.type === 'audio')
    const saved = await finishSave()
    if (!mounted.current) return
    if (!saved) {
      setSaveError(true)
      return
    }

    editor.reset()
    const missingSttKey = hasAudio && (isGuest ||
      (keySource === 'byok' && !(await di.secrets.get('stt:key').catch(() => undefined))))
    if (!mounted.current) return
    if (missingSttKey) {
      setActionToast({
        message: t('capture.noSttKey'),
        actionLabel: t('capture.registerNetwork'),
        onAction: () => navigate('/login'),
      })
      navTimerRef.current = window.setTimeout(() => {
        navTimerRef.current = null
        // Allow the user to start another record while the toast is visible.
        const capture = useUiStore.getState().capture
        if (!capture.parts.length && !capture.recording && !capture.title) leave()
      }, 3500)
      return
    }
    leave()
  }

  const liveTranscript = (finalized + interim).trim()
  const busy = saving || acquiring
  const hideKeyboard = () => {
    activeWritingRef.current?.blur()
    activeWritingRef.current = null
    setWritingIndex(undefined)
    setWriting(false)
  }
  const focusEnd = () => {
    const field = composerRef.current
    if (!field) return
    field.setSelectionRange(field.value.length, field.value.length)
    focusComposer()
  }
  const handleAddText = () => {
    if (writingIndex === undefined && !parts.length) {
      focusComposer()
      return
    }
    const index = editor.insertText(writingIndex)
    window.requestAnimationFrame(() => {
      const field = captureMainRef.current?.querySelector<HTMLTextAreaElement>(`textarea[data-index="${index}"]`)
      field?.focus({ preventScroll: true })
    })
  }

  return (
    <div
      lang={getCurrentLang()}
      className="capture-page folio-page relative flex h-full min-h-0 w-full flex-col overflow-hidden"
      onFocusCapture={(e) => {
        if (!(e.target instanceof HTMLTextAreaElement)) return
        if (e.target.name !== 'captureCaption') editor.deselect()
        beginWriting(e.target)
        window.requestAnimationFrame(() => revealWritingSurface())
      }}
      onBlurCapture={(e) => {
        if (!(e.target instanceof HTMLTextAreaElement)) return
        if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current)
        blurTimerRef.current = window.setTimeout(() => {
          blurTimerRef.current = null
          if (document.activeElement instanceof HTMLTextAreaElement) return
          activeWritingRef.current = null
          setWriting(false)
          setWritingIndex(undefined)
        }, 80)
      }}
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          editor.deselect()
          hideKeyboard()
        }
      }}
    >
      <CaptureKeyframes />
      {view === 'compose' && (
        <CaptureHeader saving={saving} disabled={busy || recording || count === 0 || micDenied}
          onClose={leave} onSaveDraft={handleSaveDraft} onSave={handleSave} />
      )}

      <main ref={captureMainRef} inert={busy} className="capture-main relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
        onClick={e => {
          if (e.target === e.currentTarget && view === 'compose') focusEnd()
        }}>
        {view === 'compose' && (
          micDenied && !recording ? (
            <NoMicPanel
              onUseText={() => {
                setRetryMeeting(false)
                wantFocusRef.current = true
                allowMic()
              }}
              onRetry={retryMeeting ? () => setMeetingOpen(true) : handleVoice}
            />
          ) : (
            <article className="capture-flow">
              <CaptureMeta count={count} date={resumedAt ? new Date(resumedAt) : openedAt} location={location}
                showDraft={!!resumedId && resumedId !== dismissedId} onDismiss={() => setDismissedId(resumedId)}
                onClear={handleClear} canClear={!recording && !!(parts.length || title || resumedId)} />
              {source && <div className="flex min-h-11 items-center gap-2 text-[13px] text-pri">
                <Link2 size={16} className="shrink-0" aria-hidden />
                <span className="truncate">{t('review.link')} · {source.title?.trim() ||
                  source.parts.find(p => p.type === 'text')?.content || t('review.originalLink')}</span>
                {!recording && <button className="ml-auto grid size-11 shrink-0 place-items-center" type="button"
                  aria-label={t('review.detach')} onClick={() => useUiStore.setState(s => ({
                    capture: { ...s.capture, reflectionOf: undefined },
                  }))}><X size={15} aria-hidden /></button>}
              </div>}
              {aiQuotaExhausted && (
                <p className="capture-quota-banner text-t2">
                  {t(!recording && parts.some(p => p.type !== 'text') ? 'capture.saveOriginals' : 'capture.keepOriginals')}
                </p>
              )}
              <div className="capture-title font-print">
                <AutoGrowTextarea name="captureTitle" maxLength={60}
                  ariaLabel={t('capture.aria.entryTitle')} placeholder={t('capture.titleHint')}
                  value={title ?? ''} onChange={handleTitleChange}
                  onKeyDown={e => {
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
                    e.preventDefault()
                    captureMainRef.current?.querySelector<HTMLTextAreaElement>('textarea[name=captureText]')?.focus()
                  }} />
              </div>
              <PartsFlow parts={parts} allPhotos={photos} composerRef={composerRef} previews={mediaUrls} stacked={stacked}
                selectedIndex={editor.selectedIndex} onSelect={index => {
                  if (recording) return
                  hideKeyboard()
                  editor.pick(index)
                }}
                onText={editor.changeText} onRemove={editor.remove} />
              {recording && <InterimBubble liveTranscript={liveTranscript} />}
            </article>
          )
        )}
        {view === 'camera' && (
          <CameraView onPart={addMediaPart} onClose={() => setView('compose')} />
        )}
      </main>

      {(toast || actionToast) && (
        <div className={recording ? 'relative [&>div]:bottom-3' : 'contents'}>
          {toast && <Toast message={toast} onDone={() => setToast(null)} />}
          {actionToast && (
            <ActionToast
              message={actionToast.message}
              actionLabel={actionToast.actionLabel}
              onAction={actionToast.onAction}
              onDone={() => setActionToast(null)}
            />
          )}
        </div>
      )}

      {view === 'compose' && (
        recording ? (
          <VoiceBar onStop={handleStopVoice} />
        ) : !micDenied && (
          <footer className={'capture-footer ' + (writing ? 'capture-footer--writing' : 'capture-footer--idle')}>
            {saveError && <p role="alert" className="text-[12px] text-catFail">{t('capture.saveFailed')}</p>}
            {selected?.type === 'video' && editor.selectedIndex !== undefined ? (
              <div inert={busy}>
                <PhotoToolbar photo={selected} first={editor.selectedIndex === 0} last={editor.selectedIndex === parts.length - 1}
                  captioning={editor.captioning} onMove={editor.move} onCaption={editor.beginCaption}
                  onChange={editor.changeCaption} onRemove={() => {
                    if (editor.selectedIndex !== undefined) editor.remove(editor.selectedIndex)
                  }}
                  onDone={() => { hideKeyboard(); editor.deselect() }} />
              </div>
            ) : (
              <CaptureToolbar onText={handleAddText} onVoice={handleVoice} onCamera={openCamera}
                onMeeting={meetingsEnabled ? () => setMeetingOpen(true) : undefined}
                onGallery={handleGallery} writing={writing} disabled={busy}
                onUndo={() => { hideKeyboard(); editor.undo() }} canUndo={editor.history.length > 0}
                onToggle={() => setStacked(!stacked)} stacked={stacked} canStack={photos.length > 1}
                onHide={hideKeyboard} onRemoveText={writingIndex !== undefined && parts[writingIndex]?.type === 'text'
                  ? () => { hideKeyboard(); editor.remove(writingIndex) } : undefined} />
            )}
          </footer>
        )
      )}
      {meetingsEnabled && meetingOpen && <MeetingSheet
        needsLogin={isGuest || sessionStale || sessionExpired} builtin={keySource === 'builtin'}
        quotaBlocked={aiQuotaExhausted}
        onClose={() => setMeetingOpen(false)}
        onStart={options => {
          setMeetingOpen(false)
          void beginVoice(options)
        }} />}
    </div>
  )
}
