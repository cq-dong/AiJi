import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, RotateCcw, Trash2 } from 'lucide-react'
import { Button, EmptyState, Sheet, Skeleton, SwipeableCard, cn } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { getOwnerRevision } from '@/app/currentOwner'
import { useT } from '@/app/i18n/useT'
import type { Entry, EntryAi } from '@/domain/types'
import { daysSince, entryPreview, entryTitle, mmdd } from './helpers'

function TopBar({ onBack, disabled }: { onBack: () => void; disabled: boolean }) {
  const t = useT()
  return (
    <div className="flex h-11 items-center gap-2">
      <button
        type="button"
        onClick={onBack}
        disabled={disabled}
        aria-label={t('common.back')}
        className="flex size-11 cursor-pointer items-center justify-center rounded-btn text-t2 transition duration-base ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
      >
        <ArrowLeft size={22} strokeWidth={2} />
      </button>
      <h1 tabIndex={-1} data-screen-title className="text-[24px] font-bold leading-tight text-ink">{t('trash.title')}</h1>
    </div>
  )
}

// Confirm before hard delete (deleteEntry cascades AI + reminders; unrecoverable).
// Use the shared sheet so pending, dismissal and focus follow other editors.
function ConfirmHardDeleteDialog({
  onConfirm,
  onClose,
  title,
  deleting,
  error,
}: {
  onConfirm: () => Promise<void> | void
  onClose: () => void
  title: string
  deleting: boolean
  error: boolean
}) {
  const t = useT()
  return (
    <Sheet title={t('trash.permanentDelete')} onClose={onClose} dismissible={!deleting} footer={
        <>
          <Button type="button" variant="secondary" size="lg" className="flex-1" onClick={onClose} disabled={deleting}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="lg"
            className="flex-1 bg-catFail"
            onClick={() => void onConfirm()}
            disabled={deleting}
          >
            {deleting ? t('trash.deleting') : t('trash.permanentDelete')}
          </Button>
        </>
    }>
      <p className="break-words text-[14px] font-medium text-ink">{title}</p>
      <p className="text-[13px] leading-relaxed text-t2">{t('trash.hardDeleteConfirm')}</p>
      {error && <p role="alert" className="text-[12px] text-catFail">{t('trash.deleteFailed')}</p>}
    </Sheet>
  )
}

// 右滑「恢复」（直接生效，清 deletedAt 移回活动列表）；左滑「删除」→ 开不可逆确认对话框。
function TrashedCard({
  entry,
  ai,
  onRecover,
  onRequestHardDelete,
  busy,
  recovering,
}: {
  entry: Entry
  ai: EntryAi | undefined
  onRecover: () => Promise<void>
  onRequestHardDelete: () => void
  busy: boolean
  recovering: boolean
}) {
  const t = useT()
  // Countdown anchored at deletedAt (the trash time), not createdAt.
  const days = daysSince(entry.deletedAt ?? entry.createdAt)
  const remaining = Math.max(0, 30 - days)
  const urgent = remaining <= 3
  const countdownText =
    remaining === 0 ? t('trash.cleaningSoon') : t('trash.autoCleanIn', { n: remaining })
  const title = entry.title || entryTitle(ai, entry.parts)
  const preview = entryPreview(entry.parts)

  return (
    <SwipeableCard
      className="shadow-card"
      leftActions={busy ? [] : [
        {
          key: 'recover',
          label: t('trash.recover'),
          icon: <RotateCcw size={16} />,
          color: 'bg-pri',
          hapticStyle: 'success',
          onAction: () => onRecover(),
        },
      ]}
      rightActions={busy ? [] : [
        {
          key: 'hardDelete',
          label: t('common.delete'),
          icon: <Trash2 size={16} />,
          color: 'bg-catFail',
          hapticStyle: 'warning',
          onAction: onRequestHardDelete,
        },
      ]}
    >
      <div className="flex flex-col gap-2 p-3">
        <p className="line-clamp-1 text-[14px] font-medium text-ink">{title}</p>
        <p className="line-clamp-2 text-[13px] leading-relaxed text-t2">
          {preview || t('trash.mediaOnly')}
        </p>
        <div className="flex items-center gap-2">
          <span className={cn('text-[11px]', urgent ? 'text-catFail' : 'text-t3')}>
            {countdownText}
          </span>
          <span className="text-[11px] text-t3">·</span>
          <span className="text-[11px] text-t3">
            {t('trash.originalDate', { date: mmdd(entry.createdAt) })}
          </span>
        </div>
        <div className="-mb-2 flex items-center justify-between gap-2 border-t border-brd/60 pt-1">
          <button type="button" data-trash-recover aria-label={t('trash.recover')} onClick={() => void onRecover()} disabled={busy} className="inline-flex min-h-11 items-center gap-1.5 rounded-btn px-1 text-[13px] font-medium text-pri focus-visible:ring-2 focus-visible:ring-pri/40 disabled:opacity-50">
            <RotateCcw size={15} aria-hidden="true" />{recovering ? t('trash.recovering') : t('trash.recover')}
          </button>
          <button type="button" aria-label={t('trash.permanentDelete')} onClick={onRequestHardDelete} disabled={busy} className="inline-flex min-h-11 items-center gap-1.5 rounded-btn px-1 text-[12px] text-catFail focus-visible:ring-2 focus-visible:ring-pri/40 disabled:opacity-50">
            <Trash2 size={15} aria-hidden="true" />{t('trash.permanentDelete')}
          </button>
        </div>
      </div>
    </SwipeableCard>
  )
}

export default function Trash() {
  const revision = useUiStore(() => getOwnerRevision())
  return <TrashContent key={revision} />
}

function TrashContent() {
  const navigate = useNavigate()
  const t = useT()
  const trashed = useUiStore((s) => s.trashed)
  const aiByEntry = useUiStore((s) => s.aiByEntry)
  const hydrated = useUiStore((s) => s.hydrated)
  // 删除 is destructive → confirm dialog keyed by entry id. 恢复 is non-destructive
  // (clears deletedAt, moves back to active) → no confirm, item leaves list on success.
  const [confirmEntry, setConfirmEntry] = useState<Entry | null>(null)
  const [pending, setPending] = useState<{ kind: 'recover' | 'delete'; id: string } | null>(null)
  const pendingRef = useRef(false)
  const [deleteError, setDeleteError] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const active = useRef(true)
  const page = useRef<HTMLDivElement>(null)
  const focusAfterAction = useRef<number | null>(null)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => {
    if (pending || focusAfterAction.current === null) return
    const rows = page.current?.querySelectorAll<HTMLButtonElement>('[data-trash-recover]')
    const target = rows?.length ? rows[Math.min(rows.length - 1, focusAfterAction.current)] : page.current?.querySelector<HTMLElement>('[data-screen-title]')
    target?.focus({ preventScroll: true })
    focusAfterAction.current = null
  }, [trashed, pending, confirmEntry])

  const handleRecover = async (id: string) => {
    if (pendingRef.current) return
    pendingRef.current = true
    setPending({ kind: 'recover', id })
    setMessage(null)
    const revision = getOwnerRevision()
    try {
      await useUiStore.getState().recoverEntry(id)
      if (!active.current || getOwnerRevision() !== revision) return
      focusAfterAction.current = Math.max(0, trashed.findIndex((entry) => entry.id === id))
      setMessage({ text: t('trash.recovered'), error: false })
    } catch {
      if (active.current && getOwnerRevision() === revision) setMessage({ text: t('trash.recoverFailed'), error: true })
    } finally {
      pendingRef.current = false
      if (active.current && getOwnerRevision() === revision) setPending(null)
    }
  }

  const handleHardDelete = async () => {
    if (!confirmEntry || pendingRef.current) return
    const latest = useUiStore.getState().trashed.find((entry) => entry.id === confirmEntry.id)
    if (!latest || latest.deletedAt !== confirmEntry.deletedAt || latest.updatedAt !== confirmEntry.updatedAt) {
      focusAfterAction.current = Math.max(0, trashed.findIndex((entry) => entry.id === confirmEntry.id))
      setConfirmEntry(null)
      setMessage({ text: t('trash.changed'), error: true })
      return
    }
    pendingRef.current = true
    setPending({ kind: 'delete', id: confirmEntry.id })
    setDeleteError(false)
    setMessage(null)
    const revision = getOwnerRevision()
    try {
      await useUiStore.getState().deleteEntry(confirmEntry.id)
      if (!active.current || getOwnerRevision() !== revision) return
      focusAfterAction.current = Math.max(0, trashed.findIndex((entry) => entry.id === confirmEntry.id))
      setConfirmEntry(null)
      setMessage({ text: t('trash.deleted'), error: false })
    } catch {
      if (active.current && getOwnerRevision() === revision) setDeleteError(true)
    } finally {
      pendingRef.current = false
      if (active.current && getOwnerRevision() === revision) setPending(null)
    }
  }
  const requestHardDelete = (entry: Entry) => {
    if (pendingRef.current) return
    setDeleteError(false)
    setConfirmEntry(entry)
  }

  return (
    <div ref={page} className="flex flex-col gap-3 px-4 pt-2 pb-8">
      <TopBar onBack={() => navigate('/categories')} disabled={pending !== null} />
      {message && <p role={message.error ? 'alert' : 'status'} className={`text-[12px] ${message.error ? 'text-catFail' : 'text-pri'}`}>{message.text}</p>}
      {!hydrated && trashed.length === 0 ? (
        <div role="status" aria-label={t('common.loading')} className="space-y-3"><Skeleton className="h-36 w-full" /><Skeleton className="h-36 w-full" /></div>
      ) : trashed.length === 0 ? (
        <EmptyState
          title={t('trash.emptyTitle')}
          subtitle={t('trash.emptySubtitle')}
        />
      ) : (
        <>
          <p className="text-[12px] text-t3">{t('trash.retentionNote')}</p>
          <div className="flex flex-col gap-3">
            {trashed.map((e) => (
              <TrashedCard
                key={e.id}
                entry={e}
                ai={aiByEntry[e.id]}
                onRecover={() => handleRecover(e.id)}
                onRequestHardDelete={() => requestHardDelete(e)}
                busy={pending !== null}
                recovering={pending?.kind === 'recover' && pending.id === e.id}
              />
            ))}
          </div>
        </>
      )}
      {confirmEntry && (
        <ConfirmHardDeleteDialog
          onConfirm={handleHardDelete}
          onClose={() => setConfirmEntry(null)}
          title={confirmEntry.title || entryTitle(aiByEntry[confirmEntry.id], confirmEntry.parts)}
          deleting={pending?.kind === 'delete'}
          error={deleteError}
        />
      )}
    </div>
  )
}
