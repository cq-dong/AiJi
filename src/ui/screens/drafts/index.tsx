import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Bookmark, Trash2 } from 'lucide-react'
import { Button, EmptyState, Sheet, Skeleton, SwipeableCard } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { di } from '@/app/di'
import { useT } from '@/app/i18n/useT'
import type { Draft } from '@/domain/types'
import { draftPreview, draftTitle, relTime } from './helpers'

// 裸路由顶栏：返回 ‹ + 页标题（24/Bold）。返回至 /categories（草稿入口挂在类别页）。
function TopBar({ onBack, disabled }: { onBack: () => void; disabled: boolean }) {
  const t = useT()
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={onBack}
        disabled={disabled}
        aria-label={t('common.back')}
        className="flex size-11 cursor-pointer items-center justify-center rounded-btn text-t2 transition duration-base ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
      >
        <ArrowLeft size={22} strokeWidth={2} />
      </button>
      <h1 tabIndex={-1} data-screen-title className="text-[24px] font-bold leading-tight text-ink">{t('drafts.title')}</h1>
    </div>
  )
}

// Visible buttons provide the same actions as the swipe gesture, including for
// keyboard users. Deleting a draft is permanent and always opens confirmation.
function DraftRow({
  draft,
  onResume,
  onDelete,
  busy,
  resuming,
}: {
  draft: Draft
  onResume: (id: string) => void
  onDelete: (draft: Draft) => void
  busy: boolean
  resuming: boolean
}) {
  const t = useT()
  const title = draftTitle(draft)
  const preview = draftPreview(draft)

  return (
    <SwipeableCard
      className="shadow-card"
      rightActions={busy ? [] : [
        {
          key: 'delete',
          label: t('common.delete'),
          icon: <Trash2 size={16} />,
          color: 'bg-catFail',
          hapticStyle: 'warning',
          onAction: () => onDelete(draft),
        },
      ]}
    >
      <div className="px-3 pt-3 pb-1">
        <p className="line-clamp-1 text-[14px] font-medium text-ink">{title}</p>
        {preview && (
          <p className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-t2">{preview}</p>
        )}
        <p className="mt-1.5 text-[11px] text-t3">
          {t('drafts.partsCount', { n: draft.parts.length })} · {relTime(draft.updatedAt)}
        </p>
        <div className="mt-1 flex items-center justify-between gap-2">
          <button type="button" data-draft-resume onClick={() => onResume(draft.id)} disabled={busy} aria-label={t('drafts.resume')} className="min-h-11 flex-1 rounded-btn text-left text-[13px] font-medium text-pri focus-visible:ring-2 focus-visible:ring-pri/40 disabled:opacity-50">
            {resuming ? t('drafts.resuming') : t('drafts.resume')}
          </button>
          <button type="button" onClick={() => onDelete(draft)} disabled={busy} aria-label={t('drafts.deleteAria')} className="grid size-11 shrink-0 place-items-center rounded-btn text-catFail focus-visible:ring-2 focus-visible:ring-pri/40 disabled:opacity-50">
            <Trash2 size={17} aria-hidden="true" />
          </button>
        </div>
      </div>
    </SwipeableCard>
  )
}

export default function Drafts() {
  const revision = useUiStore(() => getOwnerRevision())
  return <DraftsContent key={revision} />
}

function DraftsContent() {
  const navigate = useNavigate()
  const t = useT()
  const drafts = useUiStore((s) => s.drafts)
  const hydrated = useUiStore((s) => s.hydrated)
  const [pending, setPending] = useState<{ kind: 'resume' | 'delete' | 'recover'; id: string } | null>(null)
  const pendingRef = useRef(false)
  const [confirmDraft, setConfirmDraft] = useState<Draft | null>(null)
  const [deleteError, setDeleteError] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [legacyCount, setLegacyCount] = useState(0)
  const [confirmLegacy, setConfirmLegacy] = useState(false)
  const active = useRef(true)
  const page = useRef<HTMLDivElement>(null)
  const focusAfterDelete = useRef<number | null>(null)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  useEffect(() => {
    if (getCurrentOwner() !== 'local') return
    let alive = true
    const revision = getOwnerRevision()
    void di.storage.countLegacyDrafts().then((count) => {
      if (alive && revision === getOwnerRevision()) setLegacyCount(count)
    }).catch(() => {})
    return () => { alive = false }
  }, [])

  const recoverLegacy = async () => {
    if (pendingRef.current) return
    pendingRef.current = true
    setPending({ kind: 'recover', id: '' })
    const revision = getOwnerRevision()
    const current = () => active.current && getOwnerRevision() === revision
    try {
      await di.storage.recoverLegacyDrafts()
      const restored = await di.storage.listDrafts()
      if (!current()) return
      useUiStore.setState({ drafts: restored })
      setLegacyCount(0)
      setMessage({ text: t('drafts.legacyRecovered'), error: false })
    } catch {
      if (current()) setMessage({ text: t('drafts.legacyFailed'), error: true })
    } finally {
      pendingRef.current = false
      if (current()) { setPending(null); setConfirmLegacy(false) }
    }
  }
  useEffect(() => {
    if (pending || focusAfterDelete.current === null) return
    const rows = page.current?.querySelectorAll<HTMLButtonElement>('[data-draft-resume]')
    const target = rows?.length ? rows[Math.min(rows.length - 1, focusAfterDelete.current)] : page.current?.querySelector<HTMLElement>('[data-screen-title]')
    target?.focus({ preventScroll: true })
    focusAfterDelete.current = null
  }, [drafts, pending, confirmDraft])

  const handleResume = async (id: string) => {
    if (pendingRef.current) return
    pendingRef.current = true
    setPending({ kind: 'resume', id })
    setMessage(null)
    const revision = getOwnerRevision()
    const current = () => active.current && getOwnerRevision() === revision
    try {
      const capture = useUiStore.getState().capture
      if (capture.recording || capture.saving || (capture.parts.length === 0 && (capture.title || capture.hasLocalInput))) {
        setMessage({ text: t('drafts.captureBusy'), error: true })
        return
      }
      if (capture.resumedDraftId === id && capture.parts.length > 0) {
        navigate('/capture')
        return
      }
      if (capture.parts.length > 0) {
        const saved = await useUiStore.getState().saveDraft()
        if (!current()) return
        if (!saved) throw new Error('Capture draft was not saved')
      }
      await useUiStore.getState().loadDraft(id)
      if (!current()) return
      if (useUiStore.getState().capture.resumedDraftId !== id) throw new Error('Requested draft was not loaded')
      navigate('/capture')
    } catch {
      if (current()) setMessage({ text: t('drafts.resumeFailed'), error: true })
    } finally {
      pendingRef.current = false
      if (current()) setPending(null)
    }
  }

  const handleDelete = async () => {
    if (!confirmDraft || pendingRef.current) return
    const latest = useUiStore.getState().drafts.find((draft) => draft.id === confirmDraft.id)
    if (!latest || JSON.stringify([latest.updatedAt, latest.title, latest.parts, latest.location]) !== JSON.stringify([confirmDraft.updatedAt, confirmDraft.title, confirmDraft.parts, confirmDraft.location])) {
      focusAfterDelete.current = Math.max(0, drafts.findIndex((draft) => draft.id === confirmDraft.id))
      setConfirmDraft(null)
      setMessage({ text: t('drafts.changed'), error: true })
      return
    }
    pendingRef.current = true
    setPending({ kind: 'delete', id: confirmDraft.id })
    setDeleteError(false)
    setMessage(null)
    const revision = getOwnerRevision()
    try {
      await useUiStore.getState().deleteDraft(confirmDraft.id)
      if (!active.current || getOwnerRevision() !== revision) return
      focusAfterDelete.current = Math.max(0, drafts.findIndex((draft) => draft.id === confirmDraft.id))
      setConfirmDraft(null)
      setMessage({ text: t('drafts.deleted'), error: false })
    } catch {
      if (active.current && getOwnerRevision() === revision) setDeleteError(true)
    } finally {
      pendingRef.current = false
      if (active.current && getOwnerRevision() === revision) setPending(null)
    }
  }
  const requestDelete = (draft: Draft) => {
    if (pendingRef.current) return
    setDeleteError(false)
    setConfirmDraft(draft)
  }

  const onBack = () => navigate('/categories')

  return (
    <div ref={page} className="px-4 pt-2 pb-6">
      <TopBar onBack={onBack} disabled={pending !== null} />
      {message && <p role={message.error ? 'alert' : 'status'} className={`mt-2 text-[12px] ${message.error ? 'text-catFail' : 'text-pri'}`}>{message.text}</p>}
      {legacyCount > 0 && <Button type="button" variant="secondary" className="mt-3 min-h-11" disabled={pending !== null} onClick={() => setConfirmLegacy(true)}>{t('drafts.legacyRestore', { count: legacyCount })}</Button>}
      {!hydrated && drafts.length === 0 ? (
        <div role="status" aria-label={t('common.loading')} className="mt-3 space-y-3"><Skeleton className="h-28 w-full" /><Skeleton className="h-28 w-full" /></div>
      ) : drafts.length === 0 ? (
        <EmptyState
          icon={<Bookmark size={40} strokeWidth={1.5} />}
          title={t('drafts.emptyTitle')}
          subtitle={t('drafts.emptySubtitle')}
          action={
            <Button size="sm" onClick={() => navigate('/capture')}>
              {t('drafts.newEntry')}
            </Button>
          }
        />
      ) : (
        <>
          <p className="mt-1 px-1 text-[12px] text-t3">
            {t('drafts.countHint', { count: drafts.length })}
          </p>
          <div className="mt-3 space-y-2">
            {drafts.map((d) => (
              <DraftRow
                key={d.id}
                draft={d}
                onResume={(id) => void handleResume(id)}
                onDelete={requestDelete}
                busy={pending !== null}
                resuming={pending?.kind === 'resume' && pending.id === d.id}
              />
            ))}
          </div>
        </>
      )}
      {confirmDraft && (
        <Sheet title={t('drafts.deleteAria')} dismissible={pending === null} onClose={() => setConfirmDraft(null)} footer={
          <>
            <Button type="button" variant="secondary" size="lg" className="flex-1" disabled={pending !== null} onClick={() => setConfirmDraft(null)}>{t('common.cancel')}</Button>
            <Button type="button" variant="primary" size="lg" className="flex-1 bg-catFail" disabled={pending !== null} onClick={() => void handleDelete()}>{pending ? t('drafts.deleting') : t('common.delete')}</Button>
          </>
        }>
          <p className="break-words text-[14px] font-medium text-ink">{draftTitle(confirmDraft)}</p>
          <p className="text-[13px] text-t2">{t('drafts.deleteConfirm')}</p>
          {deleteError && <p role="alert" className="text-[12px] text-catFail">{t('drafts.deleteFailed')}</p>}
        </Sheet>
      )}
      {confirmLegacy && <Sheet title={t('drafts.legacyTitle')} dismissible={pending === null} onClose={() => setConfirmLegacy(false)} footer={<>
        <Button type="button" variant="secondary" className="flex-1" disabled={pending !== null} onClick={() => setConfirmLegacy(false)}>{t('common.cancel')}</Button>
        <Button type="button" className="flex-1" disabled={pending !== null} onClick={() => void recoverLegacy()}>{t('drafts.legacyConfirm')}</Button>
      </>}><p className="text-[13px] text-t2">{t('drafts.legacyDescription')}</p></Sheet>}
    </div>
  )
}
