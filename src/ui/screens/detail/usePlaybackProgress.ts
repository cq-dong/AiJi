import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { LONG_RECORDING_SECONDS, readPlaybackProgress, resumeSecond, savePlaybackProgress } from '@/adapters/playbackProgress'

// Only the reading and source views of a visible entry supply this capability.
// A late pause/cleanup must check the live entry again, including its audio ref.
export const PlaybackEntry = createContext<{
  ownerId: string
  entryId: string
  canRemember: (ref: string) => boolean
} | undefined>(undefined)

type Action = 'play' | 'seek' | 'tick' | 'flush' | 'ended'

export function usePlaybackProgress(
  ref: RefObject<HTMLAudioElement | null>, mediaRef: string, url: string | null, duration: number,
) {
  const entry = useContext(PlaybackEntry)
  const [resumeAt, setResumeAt] = useState<number>()
  const status = useRef<'fresh' | 'active' | 'ended'>('fresh')
  const last = useRef<number | undefined>(undefined)
  const long = duration >= LONG_RECORDING_SECONDS

  useLayoutEffect(() => {
    if (!entry || !url || !entry.canRemember(mediaRef)) return
    // A decoded duration can invalidate a stop based on the saved estimate.
    if (!long && last.current !== undefined) {
      savePlaybackProgress({ ...entry, mediaRef }, 0, duration)
      last.current = undefined
      setResumeAt(undefined)
    }
    if (!long || status.current !== 'fresh') return
    last.current = readPlaybackProgress({ ...entry, mediaRef }, duration)
    setResumeAt(last.current)
  }, [entry, mediaRef, url, long, duration])

  const record = useCallback((audio: HTMLAudioElement, action: Action) => {
    if (!entry) return
    if (action === 'tick' || action === 'flush') {
      // A zero-time metadata event or an untouched visit must not erase a previous stop.
      if (status.current === 'ended' || (status.current === 'fresh' && !audio.currentTime)) return
    }
    if (status.current === 'fresh') setResumeAt(undefined)
    status.current = action === 'ended' ? 'ended' : 'active'
    if (!long) return
    const length = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration
    const time = action === 'ended' || audio.ended ? 0 : audio.currentTime
    const second = resumeSecond(time, length)
    if (second === last.current && action !== 'ended') return
    if (action === 'tick' && second !== undefined && last.current !== undefined
      && Math.abs(second - last.current) < 5) return
    if (!entry.canRemember(mediaRef)) return
    savePlaybackProgress({ ...entry, mediaRef }, time, length)
    last.current = second
  }, [entry, mediaRef, long, duration])

  useLayoutEffect(() => {
    const audio = ref.current
    if (!entry || !audio || !long) return
    const flush = () => record(audio, 'flush')
    const onVisibility = () => { if (document.hidden) flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onVisibility)
      flush()
    }
  }, [ref, entry, url, long, record])

  const canResume = (length: number) => resumeAt !== undefined && status.current === 'fresh'
    && entry?.canRemember(mediaRef) && resumeSecond(resumeAt, length) !== undefined

  return { long, record, canResume, resumeAt: entry && long && url ? resumeAt : undefined }
}
