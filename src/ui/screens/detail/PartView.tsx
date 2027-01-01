import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Bookmark, MapPin, RotateCcw, RotateCw } from 'lucide-react'
import { normalizeBookmarks } from '@/domain/audioBookmarks'
import { isPhotoPart } from '@/domain/mediaRef'
import type { AudioPart, EntryPart, GeoPoint } from '@/domain/types'
import { acquireMediaUrl, invalidateMediaUrl, useMediaRevision } from '@/app/mediaCache'
import { t } from '@/app/i18n'
import { useT } from '@/app/i18n/useT'
import { formatDateTime, formatDuration, partTypeLabel } from './helpers'
import { MeetingStatus, MeetingTranscript, type Dialogue, type MeetingActions } from './MeetingTranscript'
import { usePlaybackProgress } from './usePlaybackProgress'
import './detail.css'

// Decorative ticks for the seek control. Only the player determines progress.
const BAR_HEIGHTS = [11, 23, 8, 5, 14, 10, 15, 25, 10, 7, 12, 20, 8, 7, 12, 27, 12, 9, 19, 6, 10, 14, 24, 8,
  9, 17, 10, 25, 12, 8, 11, 17, 10, 29, 9, 21, 14, 7, 10, 18, 11, 23, 10, 16, 7, 14, 22, 12, 9]

// 点击图片 → 显示边框 + 右下角拖拽手柄；拖手柄沿对角线自由缩放（30%~160%）。
// Batch 8（调研 #20）补移动端标准手势：双指 pinch 缩放（30%~200%）+ 双击复位 100%。
// touch-action: pan-y —— 纵向滚动不挡，浏览器 pinch-zoom 默认行为禁用、事件全归我们。
// 外层 overflow-x-auto：放大超过容器宽时可横向滚动看全图，缩小则居中无留白。
function ImageZoomable({ src, onError }: { src: string; onError: () => void }) {
  const t = useT()
  const [pct, setPct] = useState(100)
  const [active, setActive] = useState(false)
  const dragRef = useRef<{ x: number; start: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  // pinch：活指 Map + 起始指距/缩放比。pinch 结束后抑制 click（防误触 active 翻转）。
  const pointersRef = useRef(new Map<number, { x: number; y: number }>())
  const pinchRef = useRef<{ dist: number; start: number } | null>(null)
  const suppressClickRef = useRef(false)
  // 双击复位：两次 tap 间隔 <350ms → pct 归 100。
  const lastTapRef = useRef(0)

  const clampPct = (v: number) => Math.min(200, Math.max(30, v))

  const onHandleDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.stopPropagation()
    e.preventDefault()
    dragRef.current = { x: e.clientX, start: pct }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onHandleMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    const dx = e.clientX - dragRef.current.x
    const w = wrapRef.current?.getBoundingClientRect().width || 300
    setPct(clampPct(dragRef.current.start + (dx / w) * 100))
  }
  const onHandleUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = null
    try { e.currentTarget.releasePointerCapture(e.pointerId) } catch { /* pointer already released */ }
  }

  const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y)

  const onImgPointerDown = (e: ReactPointerEvent<HTMLImageElement>) => {
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointersRef.current.size === 2) {
      const [a, b] = [...pointersRef.current.values()]
      pinchRef.current = { dist: dist(a, b), start: pct }
      suppressClickRef.current = true
    }
  }
  const onImgPointerMove = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const [a, b] = [...pointersRef.current.values()]
      const ratio = dist(a, b) / Math.max(1, pinchRef.current.dist)
      setPct(clampPct(pinchRef.current.start * ratio))
    }
  }
  const onImgPointerUp = (e: ReactPointerEvent<HTMLImageElement>) => {
    pointersRef.current.delete(e.pointerId)
    if (pointersRef.current.size < 2) pinchRef.current = null
  }
  const onImgClick = (e: ReactPointerEvent<HTMLImageElement> | React.MouseEvent<HTMLImageElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    const now = e.timeStamp
    const isDoubleTap = lastTapRef.current > 0 && now - lastTapRef.current < 350
    lastTapRef.current = now
    if (isDoubleTap) {
      // 双击复位（active chrome 随两次 click 翻转回原态，无需额外处理）。
      setPct(100)
      lastTapRef.current = 0
      return
    }
    setActive((a) => !a)
  }

  return (
    <div className="overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div ref={wrapRef} className="relative mx-auto block" style={{ width: `${pct}%` }}>
        <img
          src={src}
          alt=""
          role="button"
          tabIndex={0}
          aria-label={t('detail.aria.zoomImage')}
          aria-pressed={active}
          loading="lazy"
          onClick={onImgClick}
          onError={onError}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              setActive((value) => !value)
            }
          }}
          onPointerDown={onImgPointerDown}
          onPointerMove={onImgPointerMove}
          onPointerUp={onImgPointerUp}
          onPointerCancel={onImgPointerUp}
          style={{ touchAction: 'pan-y' }}
          className="detail-media-frame cursor-pointer object-cover"
        />
        {active && (
          <>
            <div className="pointer-events-none absolute inset-0 rounded-[12px] ring-2 ring-pri" />
            <div
              role="slider"
              tabIndex={0}
              aria-label={t('detail.aria.zoomImage')}
              aria-valuenow={Math.round(pct)}
              aria-valuemin={30}
              aria-valuemax={200}
              aria-valuetext={`${Math.round(pct)}%`}
              onKeyDown={(event) => {
                const delta = event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 10
                  : event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -10 : 0
                if (delta || event.key === 'Home' || event.key === 'End' || event.key === 'Enter') {
                  event.preventDefault()
                  setPct((value) => event.key === 'Home' ? 30 : event.key === 'End' ? 200 : event.key === 'Enter' ? 100 : clampPct(value + delta))
                }
              }}
              onPointerDown={onHandleDown}
              onPointerMove={onHandleMove}
              onPointerUp={onHandleUp}
              onPointerCancel={onHandleUp}
              className="absolute -bottom-2 -right-2 size-11 cursor-nwse-resize rounded-full border-2 border-pri bg-card touch-none focus-visible:ring-2 focus-visible:ring-pri/40"
            />
          </>
        )}
      </div>
    </div>
  )
}

function PlayTriangle({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 10 10" className={className} fill="currentColor" aria-hidden="true">
      <polygon points="2,1 9,5 2,9" />
    </svg>
  )
}

function PauseIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 10 10" className={className} fill="currentColor" aria-hidden="true">
      <rect x="2" y="1" width="2" height="8" />
      <rect x="6" y="1" width="2" height="8" />
    </svg>
  )
}

function useMediaSource(mediaRef: string) {
  const revision = useMediaRevision(mediaRef)
  const [attempt, setAttempt] = useState(0)
  const [source, setSource] = useState<{ ref: string; revision: string; status: 'loading' | 'ready' | 'none'; url: string | null }>({ ref: mediaRef, revision, status: 'loading', url: null })
  useEffect(() => {
    let cancelled = false
    let release: (() => void) | undefined
    void (async () => {
      try {
        const result = await acquireMediaUrl(mediaRef)
        release = result?.release
        if (cancelled) { release?.(); return }
        setSource({ ref: mediaRef, revision, status: result ? 'ready' : 'none', url: result?.url ?? null })
      } catch {
        if (!cancelled) setSource({ ref: mediaRef, revision, status: 'none', url: null })
      }
    })()
    return () => {
      cancelled = true
      release?.()
    }
  }, [mediaRef, attempt, revision])

  const retry = () => {
    invalidateMediaUrl(mediaRef)
    setSource({ ref: mediaRef, revision, status: 'loading', url: null })
    setAttempt((value) => value + 1)
  }
  const unavailable = () => setSource({ ref: mediaRef, revision, status: 'none', url: null })
  // Do not render the old account/part's URL for even one effect frame.
  return { ...(source.ref === mediaRef && source.revision === revision ? source : { status: 'loading' as const, url: null }), revision, attempt, retry, unavailable }
}

function finiteSeconds(value: number) {
  return Number.isFinite(value) && value > 0 ? value : 0
}

type AudioProps = { mediaRef: string; durationSec: number; bookmarks?: number[]; dialogue?: Dialogue }

export function AudioPlayer({ mediaRef, durationSec, bookmarks, dialogue }: AudioProps) {
  const t = useT()
  const { status, url, revision, attempt, retry, unavailable } = useMediaSource(mediaRef)
  const fallback = status === 'none' && (
      <div className="detail-media-error">
        <span className="flex size-3 items-center justify-center opacity-40">
          <PlayTriangle className="size-[10px]" />
        </span>
        <span>{t('detail.audioUnavailable')}</span>
        <span className="detail-audio__duration">{formatDuration(finiteSeconds(durationSec))}</span>
        <button type="button" onClick={retry}>{t('common.retry')}</button>
      </div>
  )
  // Reset on clip/owner changes or retry, keeping the transcript mounted while the
  // media lease resolves (including missing media and deep-linked quotes).
  return <AudioControls key={JSON.stringify([mediaRef, revision, attempt])} mediaRef={mediaRef} url={url} durationSec={durationSec}
    bookmarks={bookmarks} unavailable={unavailable} fallback={fallback} dialogue={dialogue} />
}

// The detail can contain several recordings and native video controls. Claim
// playback before awaiting play() so switching clips cancels pending sound too.
let activePlayback: { media: HTMLMediaElement; stop: () => void } | undefined

function claimPlayback(media: HTMLMediaElement, onStop?: () => void) {
  activePlayback?.stop()
  const request = {
    media,
    stop: () => {
      activePlayback = undefined
      media.pause()
      onStop?.()
    },
  }
  activePlayback = request
  return request
}

function usePlayerRef<T extends HTMLMediaElement>(url: string | null) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const media = ref.current
    return () => {
      if (media && activePlayback?.media === media) {
        activePlayback = undefined
        media.pause()
      }
    }
  }, [url])
  return ref
}

const PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75]

function AudioControls({ mediaRef, url, durationSec, bookmarks, unavailable, fallback, dialogue }: AudioProps & {
  url: string | null; unavailable: () => void; fallback: ReactNode
}) {
  const t = useT()
  const audioRef = usePlayerRef<HTMLAudioElement>(url)
  const sliderRef = useRef<HTMLInputElement>(null)
  const [playback, setPlayback] = useState<'idle' | 'pending' | 'playing' | 'error'>('idle')
  const [position, setPosition] = useState({ time: 0, duration: 0 })
  // MediaRecorder WebM often reports Infinity until the first seek.
  const duration = position.duration || finiteSeconds(durationSec)
  const { long, resumeAt, canResume, record } = usePlaybackProgress(audioRef, mediaRef, url, duration)
  const [rate, setRate] = useState(1)
  const [rateFailed, setRateFailed] = useState(false)
  const time = Math.min(position.time, duration)
  const clock = `${formatDuration(time)} / ${formatDuration(Math.round(duration))}`
  const marks = normalizeBookmarks(bookmarks, duration)
  const playing = playback === 'playing'
  const disabled = !url || playback === 'pending'

  const updatePosition = (audio: HTMLAudioElement) => {
    setPosition({ time: finiteSeconds(audio.currentTime), duration: finiteSeconds(audio.duration) })
  }

  const stopped = (audio: HTMLAudioElement) => {
    if (activePlayback?.media !== audio) return
    activePlayback = undefined
    setPlayback('idle')
  }

  const seek = (audio: HTMLAudioElement, second: number) => {
    try {
      const limit = finiteSeconds(audio.duration) || duration
      audio.currentTime = Math.max(0, Math.min(limit, second))
      updatePosition(audio)
      record(audio, 'seek')
      return true
    } catch {
      if (activePlayback?.media === audio) activePlayback.stop()
      setPlayback('error')
      return false
    }
  }

  const skip = (seconds: number) => {
    const audio = audioRef.current
    if (audio && !disabled) seek(audio, audio.currentTime + seconds)
  }

  const changeSpeed = () => {
    const audio = audioRef.current
    if (!audio || disabled) return
    try {
      audio.playbackRate = PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(rate) + 1) % PLAYBACK_RATES.length]
      setRate(audio.playbackRate)
      setRateFailed(false)
    } catch {
      setRateFailed(true)
    }
  }

  const play = async (second?: number) => {
    const audio = audioRef.current
    if (!audio || disabled) return
    if (second !== undefined) {
      // The decoded clip can be shorter than its stored duration. Playing
      // after a seek to the very end may restart the recording at zero.
      if (second >= (finiteSeconds(audio.duration) || duration)) {
        updatePosition(audio)
        return
      }
      if (!seek(audio, second)) return
    }
    if (activePlayback?.media === audio) {
      // A bookmark moves a playing clip. Only the main button pauses it.
      if (second === undefined && playing) activePlayback.stop()
      return
    }
    const request = claimPlayback(audio, () => setPlayback('idle'))
    setPlayback('pending')
    try {
      await audio.play()
      if (activePlayback === request) {
        record(audio, 'play')
        setPlayback('playing')
      }
    } catch {
      if (activePlayback !== request) return
      activePlayback = undefined
      setPlayback('error')
    }
  }

  const controls = fallback || (
    <div className="flex flex-col gap-1">
      <div className="detail-audio">
        <button
          type="button"
          onClick={() => void play()}
          disabled={disabled}
          aria-label={playing ? t('detail.aria.pause') : t('detail.aria.play')}
          className="detail-audio__play"
        >
          {playing ? <PauseIcon className="size-[17px]" /> : <PlayTriangle className="size-[17px]" />}
        </button>
        <div className="detail-audio__wave">
          {BAR_HEIGHTS.map((height, i) => (
            <span key={i} aria-hidden="true" style={{ height }} className={i * duration < time * BAR_HEIGHTS.length ? 'played' : ''} />
          ))}
          <input
            ref={sliderRef}
            type="range"
            min={0} max={duration} step="any" value={time}
            disabled={!url || duration <= 0}
            aria-label={t('detail.folio.seek')}
            aria-valuetext={clock}
            onChange={(event) => {
              const audio = audioRef.current
              if (audio) seek(audio, Number(event.currentTarget.value))
            }}
          />
        </div>
        <span className="detail-audio__duration">{clock}</span>
        {url && (
          <audio
            ref={audioRef}
            src={url}
            preload="metadata"
            onLoadedMetadata={(event) => updatePosition(event.currentTarget)}
            onDurationChange={(event) => updatePosition(event.currentTarget)}
            onTimeUpdate={({ currentTarget }) => {
              updatePosition(currentTarget)
              record(currentTarget, 'tick')
            }}
            onPause={({ currentTarget }) => {
              if (!currentTarget.paused) return
              record(currentTarget, 'flush')
              stopped(currentTarget)
            }}
            onEnded={({ currentTarget }) => {
              record(currentTarget, 'ended')
              stopped(currentTarget)
            }}
            onError={unavailable}
            className="hidden"
          />
        )}
      </div>
      {long && (
        <div className="detail-audio__tools">
          <button type="button" disabled={disabled} onClick={() => skip(-10)} aria-label={t('detail.audio.back')}>
            <RotateCcw size={28} strokeWidth={1.6} aria-hidden />
            <span aria-hidden>10</span>
          </button>
          <button type="button" disabled={disabled} onClick={() => skip(10)} aria-label={t('detail.audio.forward')}>
            <RotateCw size={28} strokeWidth={1.6} aria-hidden />
            <span aria-hidden>10</span>
          </button>
          <button type="button" disabled={disabled} onClick={changeSpeed}
            aria-label={t('detail.audio.speed', { rate })} aria-live="polite">
            {rate}×
          </button>
          {resumeAt !== undefined && (
            <button type="button" disabled={disabled} className="detail-audio__resume" onClick={event => {
              const audio = audioRef.current
              if (!audio) return
              if (!canResume(finiteSeconds(audio.duration) || duration)) {
                updatePosition(audio)
                return
              }
              // The resume button disappears. Keep keyboard focus in this player.
              if (event.detail === 0) sliderRef.current?.focus({ preventScroll: true })
              void play(resumeAt)
            }}>
              {t('detail.audio.resume', { time: formatDuration(resumeAt) })}
            </button>
          )}
        </div>
      )}
      {long && rateFailed && <p role="alert" className="text-[12px] text-catFail">{t('detail.audio.speedFailed')}</p>}
      {marks.length > 0 && (
        <div role="group" aria-label={t('detail.bookmarks')} className="flex min-w-0 gap-2 overflow-x-auto">
          {marks.map((second) => (
            <button
              type="button"
              key={second}
              disabled={disabled}
              aria-label={t('detail.playBookmark', { time: formatDuration(second) })}
              onClick={() => void play(second)}
              className="flex min-h-11 shrink-0 items-center rounded-chip text-pri focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pri disabled:opacity-50"
            >
              <span className="flex items-center gap-1 rounded-chip border border-pri/20 bg-card px-2 py-1 text-[13px] leading-5 tabular-nums">
                <Bookmark size={13} aria-hidden="true" />
                {formatDuration(second)}
              </span>
            </button>
          ))}
        </div>
      )}
      {playback === 'error' && <p role="alert" className="text-[12px] text-catFail">{t('detail.playFailed')}</p>}
    </div>
  )
  return <>
    {controls}
    {dialogue && <MeetingTranscript {...dialogue} disabled={disabled} duration={duration}
      playingMs={playing ? time * 1000 : undefined} onPlay={play} />}
  </>
}

export function AudioRecording({ part, actions, highlight, children, original }: {
  part: AudioPart
  actions?: MeetingActions
  highlight?: Dialogue['highlight']
  children?: ReactNode
  original?: boolean
}) {
  const dialogue = part.meeting?.turns?.length ? {
    meeting: part.meeting, mediaRef: part.ref, highlight, actions,
  } : undefined
  return <>
    {original && !dialogue && children}
    <AudioPlayer mediaRef={part.ref} durationSec={part.durationSec} bookmarks={part.bookmarks} dialogue={dialogue} />
    {part.meeting && !dialogue && <MeetingStatus {...actions} />}
    {!original && !dialogue && children}
  </>
}

export function VideoThumb({ mediaRef, durationSec, photo = durationSec === 0 }: { mediaRef: string; durationSec: number; photo?: boolean }) {
  // 取真实媒体 blob：durationSec===0 → 图片（<img>）；>0 → 视频（<video controls>）。
  const t = useT()
  const { status, url, retry, unavailable } = useMediaSource(mediaRef)
  const videoRef = usePlayerRef<HTMLVideoElement>(photo ? null : url)

  if (status === 'none') {
    return (
      <div className="detail-media-error">
        <span>
          {photo ? t('detail.imageUnavailable') : t('detail.videoUnavailable')}
        </span>
        <button type="button" onClick={retry}>{t('common.retry')}</button>
      </div>
    )
  }

  if (status === 'ready' && url) {
    if (photo) {
      return <ImageZoomable key={url} src={url} onError={unavailable} />
    }
    return (
      <video
        ref={videoRef} controls playsInline src={url} onError={unavailable} className="detail-media-frame"
        onPlay={({ currentTarget }) => {
          if (!currentTarget.paused && activePlayback?.media !== currentTarget) claimPlayback(currentTarget)
        }}
        onPause={({ currentTarget }) => {
          if (currentTarget.paused && activePlayback?.media === currentTarget) activePlayback = undefined
        }}
      />
    )
  }

  return (
    <div className="detail-media-loading">
      <span className="flex size-11 items-center justify-center rounded-full border border-pri/20">
        <PlayTriangle className="size-4" />
      </span>
    </div>
  )
}

// D7: media type label for display. Prefers explicit `mediaType` field (set at
// capture time); falls back to inferring from `part.type` + `durationSec` (so
// pre-D7 parts without mediaType still display correctly).
function mediaTypeLabel(part: EntryPart): string {
  if (part.mediaType) {
    switch (part.mediaType) {
      case 'text': return t('detail.partType.text')
      case 'image': return t('detail.partType.image')
      case 'video': return t('detail.partType.video')
      case 'audio': return t('detail.partType.audio')
    }
  }
  if (part.type === 'text') return t('detail.partType.text')
  if (part.type === 'audio') return t('detail.partType.audio')
  // VideoPart with durationSec=0 is a photo; >0 is a video.
  if (part.type === 'video') return isPhotoPart(part) ? t('detail.partType.image') : t('detail.partType.video')
  return ''
}

function MediaTypeBadge({ part }: { part: EntryPart }) {
  return (
    <span className="shrink-0 text-pri">
      {mediaTypeLabel(part)}
    </span>
  )
}

// D5: Location badge — shows a pin icon + address (or lat/lng fallback).
// Exported so detail/index.tsx can import and display the entry's location
// alongside the parts list. Displays `address` (reverse-geocoded) → `label`
// (LLM/user-curated) → formatted lat/lng as last resort.
export function LocationBadge({ location }: { location?: GeoPoint }) {
  const t = useT()
  if (!location) {
    return (
      <p className="detail-location">
        <MapPin size={12} strokeWidth={2} />
        <span>{t('detail.locationNone')}</span>
      </p>
    )
  }
  const display = location.address ?? location.label ?? `${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}`
  return (
    <p className="detail-location">
      <MapPin size={12} strokeWidth={2} className="text-pri" />
      <span>{display}</span>
    </p>
  )
}

export function PartView({ part, iso, location }: { part: EntryPart; iso: string; location?: GeoPoint }) {
  const helper = `${formatDateTime(iso)} · ${partTypeLabel(part)}${
    part.type !== 'text' ? ' ' + formatDuration(finiteSeconds(part.durationSec)) : ''
  }`
  return (
    <article className="detail-reading__media">
      <div className="detail-source-part__meta flex items-center gap-3">
        <p>{helper}</p>
        <MediaTypeBadge part={part} />
      </div>
      {part.type === 'text' && (
        <p className="detail-reading__text">{part.content}</p>
      )}
      {part.type === 'audio' && (
        <AudioRecording part={part} original>
          {part.transcript && (
            <p className="detail-reading__text">{part.transcript}</p>
          )}
        </AudioRecording>
      )}
      {part.type === 'video' && (
        <>
          <VideoThumb mediaRef={part.ref} durationSec={part.durationSec} photo={isPhotoPart(part)} />
          {part.transcript && (
            <p className="detail-transcript">{part.transcript}</p>
          )}
        </>
      )}
      {/* D5: show location on the first part's card (or wherever passed) */}
      {location && <LocationBadge location={location} />}
    </article>
  )
}
