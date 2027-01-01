import { useEffect, useState } from 'react'
import { useQuotaStore } from '@/app/quotaStore'
import { useUiStore } from '@/app/store'
import { MAX_MEETING_SECONDS } from '@/domain/meeting'

export function useRemainingVoiceSeconds() {
  return useQuotaStore(({ quota }) => quota && quota.sttLimitSec >= 0
    ? Math.max(0, Math.floor(quota.sttLimitSec - quota.sttUsedSec)) : undefined)
}

// Schedule only the two changes in the live region. The per-second recording
// timer stays independent, as do bookmarks and the recorder itself.
export function useMeetingTimeWarning() {
  const remaining = useRemainingVoiceSeconds()
  const limit = Math.min(MAX_MEETING_SECONDS, remaining ?? MAX_MEETING_SECONDS)
  const startedAt = useUiStore(s => s.capture.recordingStartedAt)
  const pausedAt = useUiStore(s => s.capture.recordingPausedAt)
  const [mountedAt] = useState(Date.now)
  const start = startedAt ?? mountedAt
  const [stage, setStage] = useState<'near' | 'reached'>()

  useEffect(() => {
    let timer: number | undefined
    const sync = () => {
      window.clearTimeout(timer)
      const left = start + limit * 1000 - (pausedAt ?? Date.now())
      if (left <= 0) {
        setStage('reached')
        return
      }
      const near = left <= 60_000
      setStage(near ? 'near' : undefined)
      if (pausedAt == null) timer = window.setTimeout(sync, near ? left : left - 60_000)
    }
    sync()
    if (pausedAt != null) return
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [start, pausedAt, limit])
  return { stage, limit }
}
