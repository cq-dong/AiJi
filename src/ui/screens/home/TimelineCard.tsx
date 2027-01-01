import { memo, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { isPendingMeeting } from '@/domain/meeting'
import { AudioLines, UsersRound, Video } from 'lucide-react'
import type { Entry, EntryAi, EntryPart } from '@/domain/types'
import { posterRefOf } from '@/domain/mediaRef'
import { acquireMediaUrl, useMediaRevision } from '@/app/mediaCache'
import { useT } from '@/app/i18n/useT'
import { PhotoSpread, photoRun, type PhotoItem } from '@/ui/folio'
import { firstThumb, modalityLabel, timeLabel } from './helpers'

interface CardProps {
  entry: Entry
  ai?: EntryAi
  catLabel?: string
}

// 保留整条记录的原始下标，跨文字、语音和视频收集所有照片。截取预览由 PhotoSpread 负责。
function timelineContent(parts: EntryPart[]) {
  const photos: PhotoItem[] = []
  let text = ''
  let transcript = ''
  let seconds: number | undefined
  let meetings = 0
  let speakers = 0
  let pending = false
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.type === 'text') {
      text ||= part.content.trim()
      continue
    }
    if (part.type === 'audio') {
      seconds = (seconds ?? 0) + part.durationSec
      if (part.meeting) {
        meetings++
        pending ||= isPendingMeeting(part)
        if (part.meeting.turns?.length) {
          if (meetings === 1) speakers = new Set(part.meeting.turns.map(row => row.speaker)).size
          transcript ||= part.meeting.turns.slice(0, 4).map(row => row.text).join(' ')
          continue
        }
      }
    } else {
      const run = photoRun(parts, i)
      if (run.length) {
        photos.push(...run)
        i += run.length - 1
        continue
      }
    }
    transcript ||= part.transcript?.trim() ?? ''
  }
  const pad = (value: number) => String(Math.floor(value)).padStart(2, '0')
  const duration = seconds === undefined ? null : `${pad(seconds / 60)}:${pad(seconds % 60)}`
  return { photos, duration, preview: text || transcript, meetings, speakers, pending }
}

export const TimelineCard = memo(function TimelineCard({ entry, ai, catLabel }: CardProps) {
  const navigate = useNavigate()
  const t = useT()
  const { parts, status } = entry
  const { photos, duration, preview, meetings, speakers, pending } = timelineContent(parts)
  const video = firstThumb(parts, true)
  const title = entry.title?.trim() || (status === 'ready' ? ai?.titleSuggestion?.trim() : '')
  const modality = modalityLabel(parts)
  const open = () => navigate(`/detail/${entry.id}`)
  return (
    <article
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          open()
        }
      }}
      className="home-entry"
    >
      <time className="home-rail" dateTime={entry.createdAt}>{timeLabel(entry.createdAt).padStart(5, '0')}</time>
      <div className="home-flow">
        <div className="home-meta">
          {status === 'ready' ? (
            <span className="truncate">{catLabel || modality}</span>
          ) : status === 'idle' ? (
            <span className="text-t2">{pending ? t('home.meeting.pending') : catLabel || modality}</span>
          ) : status === 'failed' ? (
            <span className="text-catFail dark:text-red-300">{t(pending ? 'home.meeting.failed' : 'home.card.status.failed.right')}</span>
          ) : status === 'offline-pending' ? (
            <span className="text-t2">{t(entry.deferredReason === 'quota' ? 'detail.savedWaiting' : 'home.card.status.offline.right')}</span>
          ) : (
            <span className="inline-flex items-center gap-2">
              {t(pending ? 'home.meeting.processing' : 'home.card.status.processing.right')}
              <span aria-hidden className="h-0.5 w-10 overflow-hidden rounded-full bg-priS">
                <span className="block h-full w-2/5 animate-indeterminate rounded-full bg-pri" />
              </span>
            </span>
          )}
          {(catLabel || status !== 'ready') && <span className="sr-only">{modality}</span>}
        </div>
        {title && <h3 className="font-print home-title">{title}</h3>}
        {preview && preview !== title && <p className="home-preview">{preview}</p>}
        {!title && !preview && !photos.length && !video && !duration &&
          <h3 className="font-print home-title">{t('home.card.untitled')}</h3>}
        {photos.length > 0 && (
          <div className="home-photos">
            <PhotoSpread mode="timeline" items={photos} />
          </div>
        )}
        {video && (
          <div className="home-video">
            <MediaThumb thumb={video} />
            <span><Video size={15} aria-hidden />{t('comp.modality.video')}</span>
          </div>
        )}
        {duration && (
          <span className="home-audio">
            {meetings ? <>
              <UsersRound size={14} aria-hidden />
              {t('home.meeting.label')} · {meetings === 1 && speakers > 1 ? t('home.meeting.count', { n: speakers }) + ' · ' : ''}
            </> : <AudioLines size={14} aria-hidden />}
            <span className="sr-only">{t('comp.modality.audio')}</span>
            {duration}
          </span>
        )}
      </div>
    </article>
  )
})

// 视频先读采集时保存的 JPEG poster。老记录没有 poster 时才用原视频首帧。
export interface ThumbRef {
  ref: string
  isVideo: boolean
}

export function MediaThumb({ thumb }: { thumb: ThumbRef }) {
  const version = useMediaRevision(thumb.ref)
  const posterVersion = useMediaRevision(posterRefOf(thumb.ref))
  return <ThumbFrame key={JSON.stringify([thumb.ref, thumb.isVideo, version, posterVersion])} thumb={thumb} />
}

function ThumbFrame({ thumb }: { thumb: ThumbRef }) {
  const { ref, isVideo } = thumb
  const [media, setMedia] = useState<{ url: string; isVideo: boolean } | null>(null)
  useEffect(() => {
    // settled/cancelled 协议的双 acquire 扩展（accept-pa F1，2026-10-03；Q6 重构）：
    // cleanup 只 release「已交接给它的」held 列表；cleanup 之后才 resolve 的 acquire
    // 由 continuation 自查 cancelled 立即 release——两侧配对，每 ref 恰好 release 一次。
    //（F1 原案：缓存命中时 refs++ 与 cleanup 可在 continuation 前交错，单侧守卫会
    // 双 release 或漏 release。）
    let cancelled = false
    const held: Array<() => void> = []
    const acquire = async (key: string): Promise<{ r: { url: string; mime: string } | null; aborted: boolean }> => {
      const r = await acquireMediaUrl(key)
      if (cancelled) {
        r?.release() // cleanup 已跑且看不到本 key → 自己配对
        return { r, aborted: true }
      }
      if (r) held.push(r.release) // 交接给 cleanup
      return { r, aborted: false }
    }
    void (async () => {
      try {
        if (isVideo) {
          const { r: poster, aborted } = await acquire(posterRefOf(ref))
          if (aborted) return
          if (poster) {
            setMedia({ url: poster.url, isVideo: false }) // poster 恒为 JPEG → <img>
            return
          }
        }
        const { r, aborted } = await acquire(ref)
        if (aborted || !r) return
        // 渲染判定用 isVideo prop（part 元数据，IDB 持久）——OPFS blob type 不持久化，
        // 不可作依据（MAJOR-1）。
        setMedia({ url: r.url, isVideo })
      } catch {
        // getMedia 失败（IDB 异常）：保持灰块占位，不冒 unhandled rejection。
      }
    })()
    return () => {
      cancelled = true
      for (const release of held) release()
      held.length = 0
    }
  }, [ref, isVideo])
  if (!media) {
    return <div className="size-[68px] shrink-0 rounded-lg bg-page" aria-hidden="true" />
  }
  const cls = 'size-[68px] shrink-0 rounded-lg object-cover'
  if (media.isVideo) {
    return (
      <video
        src={`${media.url}#t=0.1`}
        preload="metadata"
        muted
        playsInline
        className={cls}
        aria-hidden="true"
      />
    )
  }
  return <img src={media.url} alt="" loading="lazy" draggable={false} className={cls} />
}
