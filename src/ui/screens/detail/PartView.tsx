import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { MapPin } from 'lucide-react'
import { isPhotoPart } from '@/domain/mediaRef'
import type { EntryPart, GeoPoint } from '@/domain/types'
import { acquireMediaUrl, invalidateMediaUrl, useMediaRevision } from '@/app/mediaCache'
import { t } from '@/app/i18n'
import { useT } from '@/app/i18n/useT'
import { formatDateTime, formatDuration, partTypeLabel } from './helpers'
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
  return { ...(source.ref === mediaRef && source.revision === revision ? source : { status: 'loading' as const, url: null }), retry, unavailable }
}

export function AudioPlayer({ mediaRef, durationSec }: { mediaRef: string; durationSec: number }) {
  const t = useT()
  const { status, url, retry, unavailable } = useMediaSource(mediaRef)
  const [playback, setPlayback] = useState<{ url: string | null; playing: boolean; pending: boolean; error: boolean }>({ url: null, playing: false, pending: false, error: false })
  const { playing, pending: playPending, error: playError } = playback.url === url
    ? playback : { playing: false, pending: false, error: false }
  const audioRef = useRef<HTMLAudioElement>(null)
  const [position, setPosition] = useState<{ url: string; time: number; duration: number }>()
  const fallback = Number.isFinite(durationSec) ? Math.max(durationSec, 0) : 0
  const current = position?.url === url ? position : undefined
  const duration = current?.duration ?? fallback
  const time = Math.min(current?.time ?? 0, duration)
  const clock = `${formatDuration(time)} / ${formatDuration(Math.round(duration))}`
  const updatePosition = (audio: HTMLAudioElement) => {
    if (url && audio === audioRef.current) setPosition({
      url, time: audio.currentTime,
      duration: Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : fallback,
    })
  }
  const playRequest = useRef<object | null>(null)

  useEffect(() => {
    playRequest.current = null
    const audio = audioRef.current
    return () => {
      playRequest.current = null
      audio?.pause()
    }
  }, [url])

  const toggle = async () => {
    const a = audioRef.current
    if (!a || status !== 'ready' || playRequest.current) return
    if (playing) { a.pause(); setPlayback({ url, playing: false, pending: false, error: false }) }
    else {
      const request = {}
      playRequest.current = request
      setPlayback({ url, playing: false, pending: true, error: false })
      try {
        await a.play()
        if (playRequest.current === request && audioRef.current === a) setPlayback({ url, playing: true, pending: false, error: false })
      } catch {
        if (playRequest.current === request && audioRef.current === a) {
          setPlayback({ url, playing: false, pending: false, error: true })
        }
      } finally {
        if (playRequest.current === request) {
          playRequest.current = null
          setPlayback((current) => current.url === url ? { ...current, pending: false } : current)
        }
      }
    }
  }

  const disabled = status !== 'ready' || playPending
  if (status === 'none') {
    return (
      <div className="detail-media-error">
        <span className="flex size-3 items-center justify-center opacity-40">
          <PlayTriangle className="size-[10px]" />
        </span>
        <span>{t('detail.audioUnavailable')}</span>
        <span className="detail-audio__duration">{formatDuration(durationSec)}</span>
        <button type="button" onClick={retry}>{t('common.retry')}</button>
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="detail-audio">
        <button
          type="button"
          onClick={() => void toggle()}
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
            type="range"
            min={0} max={duration} step="any" value={time}
            disabled={status !== 'ready' || duration <= 0}
            aria-label={t('detail.folio.seek')}
            aria-valuetext={clock}
            onChange={(event) => {
              const audio = audioRef.current
              if (!audio) return
              audio.currentTime = Number(event.currentTarget.value)
              updatePosition(audio)
            }}
          />
        </div>
        <span className="detail-audio__duration">{clock}</span>
        {status === 'ready' && url && (
          <audio
            ref={audioRef}
            src={url}
            preload="metadata"
            onLoadedMetadata={(event) => updatePosition(event.currentTarget)}
            onDurationChange={(event) => updatePosition(event.currentTarget)}
            onTimeUpdate={(event) => updatePosition(event.currentTarget)}
            onPause={() => setPlayback((current) => ({ ...current, playing: false }))}
            onEnded={() => setPlayback((current) => ({ ...current, playing: false }))}
            onError={unavailable}
            className="hidden"
          />
        )}
      </div>
      {playError && <p role="alert" className="text-[12px] text-catFail">{t('detail.playFailed')}</p>}
    </div>
  )
}

export function VideoThumb({ mediaRef, durationSec, photo = durationSec === 0 }: { mediaRef: string; durationSec: number; photo?: boolean }) {
  // 取真实媒体 blob：durationSec===0 → 图片（<img>）；>0 → 视频（<video controls>）。
  const t = useT()
  const { status, url, retry, unavailable } = useMediaSource(mediaRef)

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
    return <video controls playsInline src={url} onError={unavailable} className="detail-media-frame" />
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
    part.type !== 'text' ? ' ' + formatDuration(part.durationSec) : ''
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
        <>
          {part.transcript && (
            <p className="detail-reading__text">{part.transcript}</p>
          )}
          <AudioPlayer mediaRef={part.ref} durationSec={part.durationSec} />
        </>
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
