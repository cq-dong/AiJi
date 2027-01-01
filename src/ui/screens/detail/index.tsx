import { useEffect, useId, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { AnimatePresence } from 'framer-motion'
import { Button, EmptyState, ReminderCreator, Sheet, Skeleton, Toast, useBackDismiss } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { isPendingMeeting } from '@/domain/meeting'
import { focusedEntries, visibleNote } from '@/app/focusChat'
import { di } from '@/app/di'
import { t } from '@/app/i18n'
import { useT } from '@/app/i18n/useT'
import { enrichLocation } from '@/adapters/geocoding'
import { clearEntryPlayback } from '@/adapters/playbackProgress'
import { exportEntryZip, shareEntry, canShareEntry } from '@/adapters/zipExport'
import { canShareFiles, type SaveResult } from '@/adapters/fileShare'
import type { EntryAi, EntryPart, EntryStatus, Reminder } from '@/domain/types'
import { isPhotoPart } from '@/domain/mediaRef'
import { detailPath } from '@/domain/mediaEvidence'
import { LibraryActions } from './LibraryActions'
import { RelatedSection } from './RelatedSection'
import { EditableParts, GrowingField, RecordView } from './FolioParts'
import { AudioRecording, VideoThumb, LocationBadge } from './PartView'
import { PlaybackEntry } from './usePlaybackProgress'
import type { MeetingActions } from './MeetingTranscript'
import { AiPanel, type AiState } from './AiPanel'
import { QuoteCard } from '@/ui/quoteCard'
import { useEditorViewport } from './useEditorViewport'
import { useDetailDialog } from './useDetailDialog'
import { readCitation, useCitationHighlight, type Citation } from './useCitationHighlight'
import { applyPartEdits, latestEditDraft, partEditValues, readEditDraft, useEditRecovery, type EditScope, type PartsEditValue } from './editDrafts'
import { categoryLabel, formatTitle, formatDateTime, formatDuration, partTypeLabel, tagLabel } from './helpers'
import { ArrowLeft, Columns2, Download, List, Lock, MessageCircle, MoreHorizontal, Pencil, Rows2, Share2, SquareArrowOutUpRight, Trash2, Unlock, X } from 'lucide-react'
import './detail.css'

// Parts predate stable ids. Content signatures keep an inline editor attached to
// its part when an earlier row is removed, including after an unchanged reload.
function partSignature(part: EntryPart): string {
  return part.type === 'text'
    ? JSON.stringify([part.type, part.content, part.mediaType])
    : JSON.stringify([part.type, part.ref, part.durationSec, part.transcript, part.mime, part.mediaType,
        // Keep the previous fingerprint for entries without a caption so
        // existing session drafts can still be resumed after an upgrade.
        ...(part.type === 'video' && part.caption !== undefined ? [part.caption] : [])])
}

class PartChangedError extends Error {}

function editableAiSignature(ai: EntryAi): string {
  return JSON.stringify([ai.titleSuggestion, ai.summary, ai.category, ai.tags])
}

function editablePartsSignature(parts: EntryPart[], title?: string): string {
  return JSON.stringify([title ?? '', parts.map(partSignature)])
}

// Background status/location writes can bump updatedAt during reload. Use a
// fingerprint of the editable fields and part identities, without storing refs
// or a duplicate copy of the original content in sessionStorage.
function partsRecoveryVersion(parts: EntryPart[], title?: string): string {
  const signature = editablePartsSignature(parts, title)
  let left = 0x811c9dc5
  let right = 0x9e3779b9
  for (let i = 0; i < signature.length; i++) {
    const code = signature.charCodeAt(i)
    left = Math.imul(left ^ code, 0x01000193)
    right = Math.imul(right ^ code, 0x85ebca6b)
  }
  return `content:${signature.length}:${left >>> 0}:${right >>> 0}`
}

function RecoveryNotice({ recovered, error }: { recovered: boolean; error: 'read' | 'write' | null }) {
  const t = useT()
  return <>
    {recovered && <p role="status" className="text-[12px] text-pri">{t('detail.editDraftRecovered')}</p>}
    {error && <p role="alert" className="text-[12px] text-catFail">{t(error === 'read' ? 'detail.editDraftReadFailed' : 'detail.editDraftStorageFailed')}</p>}
  </>
}

function statusToAiState(s: EntryStatus): AiState {
  if (s === 'offline-pending') return 'waiting'
  if (s === 'processing') return 'processing'
  if (s === 'failed') return 'failed'
  if (s === 'ready' || s === 'idle') return 'ready'
  return 'processing'
}

function TopBar({ title, onBack, onAsk, onMore, onEdit, stacked, onStack, highlight, source, onRead, busy }: {
  title: string
  onBack: () => void
  onAsk?: () => void
  onMore?: () => void
  onEdit?: () => void
  stacked?: boolean
  onStack?: () => void
  highlight?: ReturnType<typeof useCitationHighlight>
  source?: boolean
  onRead?: () => void
  busy?: boolean
}) {
  const t = useT()
  return (
    <header className="detail-toolbar">
      <div className="detail-toolbar__row">
        <button type="button" onClick={onBack} aria-label={t('common.back')} className={onAsk && onStack ? 'detail-back detail-back--compact' : 'detail-back'}>
          <ArrowLeft size={20} /> <span>{title}</span>
        </button>
        {onAsk && (
          <button type="button" onClick={onAsk} className="detail-read detail-ask">
            <MessageCircle size={16} aria-hidden="true" />{t('detail.askThis')}
          </button>
        )}
        {source && <button type="button" onClick={onRead} disabled={busy} aria-label={t('detail.viewRecord')} className="detail-read">{t('detail.folio.read')}</button>}
        {onStack && (
          <button type="button" onClick={onStack} aria-label={t(stacked ? 'detail.folio.pair' : 'detail.folio.stack')} className="detail-icon-button">
            {stacked ? <Columns2 size={20} /> : <Rows2 size={20} />}
          </button>
        )}
        {onEdit && (
          <button type="button" disabled={busy} onClick={onEdit} aria-label={t('detail.manualEdit')} className="detail-icon-button">
            <Pencil size={19} />
          </button>
        )}
        {onMore && (
          <button type="button" disabled={busy} onClick={onMore} aria-label={t('detail.aria.more')} className="detail-icon-button">
            <MoreHorizontal size={21} />
          </button>
        )}
      </div>
      {highlight && (
        <div className="detail-reference">
          {highlight.missing
            ? <span role="status">{t('detail.folio.missing')}</span>
            : highlight.group && <span>{t(highlight.group === 'images' ? 'detail.folio.images' : 'detail.folio.videos')}</span>}
          <button type="button" className="detail-clear-highlight" onClick={highlight.clear}>
            {t(highlight.missing ? 'common.close' : 'detail.clearHighlight')}
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}
    </header>
  )
}

// 原态视图的单片段卡：文本可 inline 编辑（确认→更新 content，取消→还原），所有片段可删除。
function SourcePartView({
  part,
  meeting,
  iso,
  onRemove,
  onEditText,
  busy,
  onEditingChange,
  scope,
  version,
  editValue,
  index,
  onBeginEdit,
  onWarning,
}: {
  part: EntryPart
  meeting: MeetingActions
  iso: string
  onRemove: () => Promise<void>
  onEditText: (content: string) => Promise<void>
  busy: boolean
  onEditingChange: (editing: boolean) => void
  scope: EditScope
  version: string
  editValue: PartsEditValue
  index: number
  onBeginEdit: () => boolean
  onWarning: (message: string) => void
}) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(part.type === 'text' ? part.content : '')
  const recovery = useEditRecovery(scope, 'source', version, editValue)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)
  const editButton = useRef<HTMLButtonElement>(null)
  const restoreEditFocus = useRef(false)
  useEffect(() => {
    if (!editing && restoreEditFocus.current) {
      restoreEditFocus.current = false
      editButton.current?.focus()
    }
  }, [editing])
  const handleSave = async () => {
    const text = draft.trim()
    if (!text || pending.current || busy) return
    pending.current = true
    setSaving(true)
    setError(null)
    const savedToken = recovery.checkpoint()
    try {
      await onEditText(text)
      if (!recovery.clearSaved(savedToken)) onWarning(t('detail.editDraftCleanupFailed'))
      restoreEditFocus.current = true
      setEditing(false)
      onEditingChange(false)
    } catch (cause) {
      setError(cause instanceof PartChangedError ? t('detail.partChanged') : t('detail.saveFailed'))
    } finally {
      pending.current = false
      setSaving(false)
    }
  }
  const handleRemove = async () => {
    if (pending.current || busy) return
    pending.current = true
    setRemoving(true)
    setError(null)
    try {
      await onRemove()
    } catch {
      setError(t('detail.deletePartFailed'))
    } finally {
      pending.current = false
      setRemoving(false)
    }
  }
  const helper = `${formatDateTime(iso)} · ${partTypeLabel(part)}${
    part.type !== 'text' && !(part.type === 'video' && isPhotoPart(part)) ? ' ' + formatDuration(part.durationSec) : ''
  }`
  return (
    <article className="detail-source-part">
      <div className="detail-source-part__header">
        <p className="detail-source-part__meta">{helper}</p>
        <div className="detail-source-part__actions">
          {!editing && part.type === 'text' && (
            <button
              type="button"
              ref={editButton}
              data-edit-part
              disabled={busy}
              onClick={() => { if (!onBeginEdit()) return; recovery.begin(version); setDraft(part.content); setError(null); setEditing(true); onEditingChange(true) }}
              aria-label={t('detail.aria.editText')}
              className="detail-icon-button disabled:opacity-40"
            >
              <Pencil size={15} strokeWidth={1.8} />
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleRemove()}
            disabled={busy || saving || removing || editing}
            aria-label={t('detail.aria.deletePart')}
            className="detail-icon-button disabled:opacity-40"
          >
            <Trash2 size={15} strokeWidth={1.8} />
          </button>
        </div>
      </div>
      {part.type === 'text' && (
        editing ? (
          <div className="flex flex-col gap-2">
            <GrowingField
              value={draft}
              aria-label={t('detail.aria.editText')}
              disabled={saving}
              onChange={(e) => {
                const text = e.target.value
                setDraft(text)
                recovery.change({ ...editValue, parts: editValue.parts.map((value, at) => at === index ? { ...value, text } : value) })
              }}
              autoFocus
              className="detail-field"
            />
            <RecoveryNotice recovered={false} error={recovery.storageError} />
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="primary"
                onClick={() => void handleSave()}
                disabled={busy || saving || !draft.trim()}
              >
                {t('common.confirm')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-t3"
                disabled={saving}
                onClick={() => {
                  if (!recovery.discard()) { setError(t('detail.editDraftDiscardFailed')); return }
                  setDraft(part.content)
                  setError(null)
                  restoreEditFocus.current = true
                  setEditing(false)
                  onEditingChange(false)
                }}
              >
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <p className="detail-source-part__text">{part.content}</p>
        )
      )}
      {part.type === 'audio' && (
        <AudioRecording part={part} actions={meeting} original>
          {part.transcript && (
            <p className="detail-source-part__text">{part.transcript}</p>
          )}
        </AudioRecording>
      )}
      {part.type === 'video' && (
        <>
          <VideoThumb mediaRef={part.ref} durationSec={part.durationSec} photo={isPhotoPart(part)} />
          {isPhotoPart(part) && part.caption && <p className="detail-caption">{part.caption}</p>}
          {part.transcript && (
            <p className="detail-transcript">{part.transcript}</p>
          )}
        </>
      )}
      {error && <p role="alert" className="detail-source-part__error">{error}</p>}
    </article>
  )
}

// 旧 TodoConfirm + ReminderConfirm 两卡已合并成共享 ReminderCreator（修"23:59 异常/两按钮无差别/重弹"）。
// 渲染条件见下方：errand||event||reminderSuggestion 且 !todoDismissed 且 该条目无 Reminder。

// AI 面板编辑：改 title / summary / category / tags → updateEntryAi(entryId, patch)。
function AiEditSheet({
  ai,
  scope,
  onSave,
  onClose,
  onWarning,
}: {
  ai: EntryAi
  scope: EditScope
  onSave: (patch: Partial<EntryAi>) => Promise<void> | void
  onClose: () => void
  onWarning: (message: string) => void
}) {
  const t = useT()
  const categories = useUiStore((s) => s.categories)
  const tags = useUiStore((s) => s.tags)
  // 标签按 label 编辑（逗号分隔），保存时映射回 slug：已知 label→slug，未知 label slugify。
  const version = `${ai.version}:${ai.createdAt}`
  const recovery = useEditRecovery(scope, 'ai', version, { title: ai.titleSuggestion ?? '', summary: ai.summary ?? '', category: ai.category, tagsText: ai.tags.map((slug) => tagLabel(slug, tags)).join('，') })
  const { title, summary, category, tagsText } = recovery.value
  const [saving, setSaving] = useState(false)
  const savePending = useRef(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [baseline] = useState(() => editableAiSignature(ai))
  const conflict = editableAiSignature(ai) !== baseline || recovery.baseVersion !== version
  const fieldId = useId()

  const handleSave = async () => {
    if (savePending.current) return
    if (conflict) {
      setSaveError(t('detail.editConflict'))
      return
    }
    savePending.current = true
    setSaving(true)
    setSaveError(null)
    const savedToken = recovery.checkpoint()
    try {
      const slugs = tagsText
        .split(/[，,]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((label) => {
          const found = tags.find((tag) => tag.label === label)
          return found?.slug ?? label.toLowerCase().replace(/\s+/g, '-')
        })
      await onSave({
        titleSuggestion: title.trim() || undefined,
        summary: summary.trim() || undefined,
        category,
        tags: slugs,
      })
      if (!recovery.clearSaved(savedToken)) onWarning(t('detail.editDraftCleanupFailed'))
      onClose()
    } catch {
      setSaveError(t('detail.saveFailed'))
    } finally {
      savePending.current = false
      setSaving(false)
    }
  }
  const handleDiscard = () => {
    if (!recovery.discard()) { setSaveError(t('detail.editDraftDiscardFailed')); return }
    onClose()
  }

  const inputCls = 'w-full rounded-btn border border-brd bg-card px-3 py-2 text-[13px] text-ink outline-none focus:border-pri focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card'

  return (
    <Sheet
      title={t('detail.editAiTitle')}
      onClose={onClose}
      dismissible={!saving}
      footer={
        <>
          <Button type="button" variant="secondary" className="flex-1" onClick={handleDiscard} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="primary" className="flex-1" onClick={handleSave} disabled={saving}>
            {saving ? t('detail.saving') : t('common.save')}
          </Button>
        </>
      }
    >
      <RecoveryNotice recovered={recovery.recovered} error={recovery.storageError} />
      <p className="text-[11px] text-t3">{t('detail.editDraftNotice')}</p>
      {conflict && <p role="alert" className="text-[12px] text-catFail">{t('detail.editConflict')}</p>}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-title`} className="text-[11px] text-t2">{t('detail.aiSuggestedTitle')}</label>
        <input id={`${fieldId}-title`} type="text" value={title} disabled={saving} onChange={(e) => recovery.change({ ...recovery.value, title: e.target.value })} className={inputCls} placeholder={t('detail.noTitle')} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-summary`} className="text-[11px] text-t2">{t('detail.summary')}</label>
        <textarea id={`${fieldId}-summary`} value={summary} disabled={saving} onChange={(e) => recovery.change({ ...recovery.value, summary: e.target.value })} rows={3} className={inputCls} placeholder={t('detail.noSummary')} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-category`} className="text-[11px] text-t2">{t('detail.category')}</label>
        <select id={`${fieldId}-category`} value={category} disabled={saving} onChange={(e) => recovery.change({ ...recovery.value, category: e.target.value })} className={inputCls}>
          <option value="">{t('detail.uncategorized')}</option>
          {categories.map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-tags`} className="text-[11px] text-t2">{t('detail.tags')}</label>
        <input id={`${fieldId}-tags`} type="text" value={tagsText} disabled={saving} onChange={(e) => recovery.change({ ...recovery.value, tagsText: e.target.value })} className={inputCls} placeholder={t('detail.tagsPlaceholder')} />
      </div>
      {saveError && <p role="alert" className="text-[12px] text-catFail">{saveError}</p>}
    </Sheet>
  )
}

// Edit the original title, text, photo layout and transcripts together.
function PartsEditor({
  title,
  parts,
  scope,
  version,
  recoveryKind,
  onSave,
  onClose,
  onWarning,
}: {
  title?: string
  parts: EntryPart[]
  scope: EditScope
  version: string
  recoveryKind: 'parts' | 'source'
  onSave: (parts: EntryPart[], title?: string) => Promise<void> | void
  onClose: () => void
  onWarning: (message: string) => void
}) {
  const t = useT()
  const recovery = useEditRecovery(scope, recoveryKind, version, { title: title ?? '', parts: partEditValues(parts) })
  const { title: draftTitle, parts: draft } = recovery.value
  const [saveError, setSaveError] = useState<string | null>(null)
  const [baseline] = useState(() => editablePartsSignature(parts, title))
  const conflict = editablePartsSignature(parts, title) !== baseline || version !== recovery.baseVersion
    || parts.length !== draft.length || parts.some((part, index) => part.type !== draft[index]?.type)
  const [saving, setSaving] = useState(false)
  const savePending = useRef(false)

  const close = () => {
    if (savePending.current) return false
    onClose()
  }
  useBackDismiss(close)
  const dialog = useDetailDialog(close)
  const viewport = useEditorViewport()

  const handleSave = async () => {
    if (savePending.current) return
    if (conflict) {
      setSaveError(t('detail.editConflict'))
      return
    }
    savePending.current = true
    setSaving(true)
    setSaveError(null)
    const savedToken = recovery.checkpoint()
    try {
      const next = applyPartEdits(parts, recovery.value)
      await onSave(next, draftTitle.trim() || undefined)
      if (!recovery.clearSaved(savedToken)) onWarning(t('detail.editDraftCleanupFailed'))
      onClose()
    } catch {
      setSaveError(t('detail.saveFailed'))
    } finally {
      savePending.current = false
      setSaving(false)
    }
  }
  const handleDiscard = () => {
    if (!recovery.discard()) { setSaveError(t('detail.editDraftDiscardFailed')); return }
    onClose()
  }

  return (
    <div ref={dialog} tabIndex={-1} className="folio-page detail-editor" role="dialog" aria-modal="true" aria-label={t('detail.manualEdit')}>
      <header className="detail-editor__bar">
        <button type="button" className="detail-icon-button" aria-label={t('common.close')} onClick={close} disabled={saving}><X size={20} /></button>
        <button type="button" className="detail-editor__cancel" onClick={handleDiscard} disabled={saving}>{t('common.cancel')}</button>
        <button type="button" className="detail-editor__save" onClick={handleSave} disabled={saving || conflict}>
          {saving ? t('detail.saving') : t('common.save')}
        </button>
      </header>
      <div className="detail-editor__message">
        <RecoveryNotice recovered={recovery.recovered} error={recovery.storageError} />
        {conflict && <p role="alert" className="text-catFail">{t('detail.editConflict')}</p>}
        {saveError && <p role="alert" className="text-catFail">{saveError}</p>}
      </div>
      <div ref={viewport} className="detail-editor__scroll">
        <input
          className="detail-field detail-original__title font-print"
          type="text"
          aria-label={t('detail.title')}
          placeholder={t('detail.folio.title')}
          value={draftTitle}
          disabled={saving}
          maxLength={60}
          onChange={(e) => recovery.change({ ...recovery.value, title: e.target.value })}
        />
        <EditableParts parts={parts} draft={recovery.value} change={recovery.change} conflict={conflict} disabled={saving} />
        <p className="detail-editor__hint">{t('detail.editDraftNotice')}</p>
      </div>
    </div>
  )
}

function ConfirmDeleteDialog({
  onConfirm,
  onClose,
  isPrivate = false,
}: {
  onConfirm: () => Promise<void> | void
  onClose: () => void
  isPrivate?: boolean
}) {
  const t = useT()
  const [deleting, setDeleting] = useState(false)
  const deletePending = useRef(false)
  const [deleteError, setDeleteError] = useState(false)
  const close = () => {
    if (deletePending.current) return false
    onClose()
  }
  useBackDismiss(close)
  const dialog = useDetailDialog(close)
  const handleDelete = async () => {
    if (deletePending.current) return
    deletePending.current = true
    setDeleting(true)
    setDeleteError(false)
    try {
      await onConfirm()
    } catch {
      setDeleteError(true)
    } finally {
      deletePending.current = false
      setDeleting(false)
    }
  }
  const title = t(isPrivate ? 'private.deleteConfirmTitle' : 'detail.moveToTrash')
  const desc = t(isPrivate ? 'private.deleteConfirmHint' : 'detail.trashConfirmDesc')
  const confirmLabel = t(isPrivate ? 'private.deleteConfirmAction' : 'detail.moveToTrash')
  return (
    <div ref={dialog} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center p-6" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label={t('common.cancel')} tabIndex={-1} onClick={close} disabled={deleting} className="absolute inset-0 bg-black/45 backdrop-blur-[2px] animate-fade-in" />
      <div className="relative flex w-full max-w-[300px] flex-col gap-3 rounded-card border border-brd/60 bg-card p-5 animate-scale-in shadow-pop">
        <h3 className="text-[15px] font-bold text-ink">{title}</h3>
        <p className="text-[12px] leading-relaxed text-t2">{desc}</p>
        {deleteError && <p role="alert" className="text-[12px] text-catFail">{t('detail.deleteFailed')}</p>}
        <div className="flex items-center gap-2 pt-1">
          <Button type="button" variant="secondary" className="flex-1" onClick={close} disabled={deleting} data-dialog-initial-focus>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="primary" className="flex-1 bg-catFail" onClick={handleDelete} disabled={deleting}>
            {deleting ? t('detail.deleting') : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}

// D10: SaveResult → 反馈文案（与 settings/categories 同语义）。非组件函数，用模块 t()。
function formatSaveFeedback(result: SaveResult): string {
  if (!result.ok) return result.error ? t('detail.exportFailReason', { error: result.error }) : t('detail.exportFail')
  if (result.method === 'share') return t('detail.shared')
  if (result.method === 'filesystem') {
    const p = result.path ?? ''
    const tail = p ? p.replace(/^file:\/\//, '').replace(/^content:\/\//, '') : ''
    return tail ? t('detail.savedTo', { path: tail }) : t('detail.savedToDefault')
  }
  if (result.method === 'download') return t('detail.downloadedToBrowser')
  return t('detail.exported')
}

// D10: 导出确认 sheet（底部 sheet 风格，与 settings/categories 对齐）。
// z-[55] 盖在 MoreSheet(z-50) 之上；MoreSheet 作为兄弟渲染，confirm 以 fixed 脱离 Sheet 容器。
function ExportConfirmSheet({
  filename,
  mediaCount,
  onClose,
  onConfirm,
}: {
  filename: string
  mediaCount: number
  onClose: () => void
  onConfirm: () => void
}) {
  const t = useT()
  const isNative = Capacitor.isNativePlatform()
  const dialog = useDetailDialog(onClose)
  useBackDismiss(onClose)
  const locationHint = canShareFiles()
    ? t('detail.locShare')
    : isNative
      ? t('detail.locDocs')
      : t('detail.locBrowser')
  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className="fixed inset-0 z-[55] flex items-end justify-center bg-black/45 backdrop-blur-[2px] animate-fade-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('detail.aria.exportConfirm')}
    >
      <div
        className="w-full max-w-[420px] rounded-screen border-t border-white/10 bg-page p-5 shadow-sheet animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <p className="text-[17px] font-bold text-ink">{t('detail.exportConfirm')}</p>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="flex size-11 items-center justify-center text-t3 transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            <X size={18} strokeWidth={2} />
          </button>
        </div>
        <div className="detail-export-list">
          <div className="detail-export-row">
            <span className="text-[13px] text-t2">{t('detail.exportScope')}</span>
            <span className="text-[13px] font-semibold text-ink">{t('detail.thisEntry')}</span>
          </div>
          <div className="detail-export-row">
            <span className="text-[13px] text-t2">{t('detail.mediaCount')}</span>
            <span className="text-[13px] font-semibold tabular-nums text-ink">{t('detail.mediaCountValue', { count: mediaCount })}</span>
          </div>
          <div className="detail-export-row">
            <span className="text-[13px] text-t2">{t('detail.fileName')}</span>
            <span className="text-[12px] font-medium text-ink">{filename}</span>
          </div>
          <div className="detail-export-row">
            <span className="text-[13px] text-t2">{t('detail.saveLocation')}</span>
            <span className="text-[12px] font-medium text-t2">{locationHint}</span>
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          <Button variant="secondary" size="sm" className="h-[38px] flex-1 rounded-btn" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" size="sm" className="h-[38px] flex-1 rounded-btn" onClick={onConfirm}>
            {t('detail.confirmExport')}
          </Button>
        </div>
      </div>
    </div>
  )
}

// D4: 已设提醒卡片——展示 label + dueAt，带「编辑」入口唤起 ReminderCreator 编辑模式。
// 视觉与 ReminderCreator 同源（bg-priS 圆角卡），让创建→编辑卡之间切换不跳样式。
function ExistingReminderCard({
  reminder,
  onEdit,
}: {
  reminder: Reminder
  onEdit: () => void
}) {
  const t = useT()
  return (
    <div className="detail-reminder">
      <div className="detail-reminder__header">
        <p className="detail-reminder__title">{t('detail.reminderSet')}</p>
        <button
          type="button"
          onClick={onEdit}
          aria-label={t('detail.aria.editReminder')}
          className="detail-reminder-edit"
        >
          <Pencil size={12} strokeWidth={1.8} />
          {t('common.edit')}
        </button>
      </div>
      <p className="detail-reminder__label">{reminder.label}</p>
      <p className="detail-reminder__time">{formatDateTime(reminder.dueAt)}</p>
    </div>
  )
}

// 更多 sheet：导出（下载单条 .zip，D10 加确认+反馈）+ 分享（Web Share 或剪贴板降级）。
function MoreSheet({
  entryId,
  mediaCount,
  isPrivate,
  onClose,
  onExportResult,
  onSource,
  onQuote,
  onTogglePrivate,
  onDelete,
}: {
  entryId: string
  mediaCount: number
  isPrivate?: boolean
  onSource?: () => void
  onQuote: () => void
  onTogglePrivate: () => void
  onDelete: () => void
  onClose: () => void
  onExportResult: (msg: string, ok: boolean) => void
}) {
  const t = useT()
  const [confirmExport, setConfirmExport] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [shareFeedback, setShareFeedback] = useState<string | null>(null)

  const handleExport = async () => {
    setConfirmExport(false)
    setExporting(true)
    try {
      const result = await exportEntryZip(entryId)
      // 用户取消分享面板（method=none, error='CANCELLED'）——静默，不弹 toast。
      // 注：'CANCELLED' 是适配器返回的协议 sentinel（非显示文案），不本地化，匹配保持稳定。
      if (!result.ok && result.method === 'none' && result.error === 'CANCELLED') return
      onExportResult(formatSaveFeedback(result), result.ok)
    } catch (e) {
      onExportResult(t('detail.exportFailReason', { error: e instanceof Error ? e.message : String(e) }), false)
    } finally {
      setExporting(false)
      onClose()
    }
  }

  const handleShare = async () => {
    try {
      const result = await shareEntry(entryId)
      if (result.method === 'share') setShareFeedback(t('detail.shared'))
      else if (result.method === 'clipboard') setShareFeedback(t('detail.copiedToClipboard'))
      else setShareFeedback(t('detail.shareFail'))
    } catch {
      setShareFeedback(t('detail.shareFail'))
    }
  }

  const shareLabel = canShareEntry() ? t('detail.shareWith') : t('common.share')

  return (
    <>
      <Sheet title={t('detail.moreActions')} onClose={onClose} dismissible={!exporting}>
        <div className="detail-more">
          {onSource && (
            <button type="button" aria-label={t('detail.viewSource')} onClick={onSource} disabled={exporting}>
              <List size={18} />{t('detail.folio.source')}
            </button>
          )}
          <button type="button" onClick={onQuote} disabled={exporting}>
            <SquareArrowOutUpRight size={18} />{t('quote.open')}
          </button>
          <button type="button" onClick={handleShare} disabled={exporting}>
            <Share2 size={18} />{shareLabel}
          </button>
          {shareFeedback && <p role="status" className="text-[12px] text-t3">{shareFeedback}</p>}
          <button type="button" onClick={onTogglePrivate} disabled={exporting}>
            {isPrivate ? <Unlock size={18} /> : <Lock size={18} />}
            {t(isPrivate ? 'private.moveOut' : 'private.moveTo')}
          </button>
          <button type="button" onClick={() => setConfirmExport(true)} disabled={exporting}>
            <Download size={18} />{t(exporting ? 'detail.exporting' : 'detail.export')}
          </button>
          <button type="button" className="text-catFail" onClick={onDelete} disabled={exporting}>
            <Trash2 size={18} />{t('common.delete')}
          </button>
        </div>
      </Sheet>
      {confirmExport && (
        <ExportConfirmSheet
          filename={`aiji-entry-${entryId}.zip`}
          mediaCount={mediaCount}
          onClose={() => setConfirmExport(false)}
          onConfirm={() => void handleExport()}
        />
      )}
    </>
  )
}

// PRD trust pack t1（2026-10-05）：AI 上送行（隐私标识，PRD F5/§6 JTBD）。
// 仅渲染已记录事实（modelUsed），不推断、不新增数据模型；含音视频 part 时追加 媒体处理说明。
// 命名导出供 settings/__tests__/detailUploadLine.test.tsx 两态渲染断言。
export function AiUploadLine({ model, hasMedia }: { model: string; hasMedia: boolean }) {
  const t = useT()
  return (
    <p className="mt-3 text-[11px] leading-[1.7] text-t3">
      {t('detail.uploadLine', { model })}
      {hasMedia ? t('detail.uploadMediaSuffix') : ''}
    </p>
  )
}

export default function Detail() {
  const { id } = useParams()
  const { key = 'default', state, search } = useLocation()
  // Account transitions clear the UI store synchronously. Subscribe to its
  // owner revision so same-id records cannot inherit another account's editors.
  const ownerRevision = useUiStore(() => getOwnerRevision())
  // Bind a citation to the navigation that brought it here, outside the
  // owner-keyed editor tree. Switching accounts must not reapply stale state.
  const [visit, setVisit] = useState({ key, ownerRevision })
  if (key !== visit.key) setVisit({ key, ownerRevision })
  const citation = visit.ownerRevision === ownerRevision
    ? readCitation(key, search, state?.highlight)
    : undefined
  return <DetailContent key={`${ownerRevision}:${id}`} id={id} citation={citation}
    fromRelated={state?.fromRelated} fromLibrary={state?.fromLibrary === true} />
}

// A deep link can hydrate the entry before its analysis. This hook belongs
// to the owner/entry keyed tree and only reads while the store has no AI.
function useStoredAi(id?: string) {
  const [result, setResult] = useState<{ ai?: EntryAi; error?: boolean }>()
  if (!id && result) setResult(undefined)
  useEffect(() => {
    if (!id || result) return
    let cancelled = false
    const revision = getOwnerRevision()
    void (async () => {
      try {
        const ai = await di.storage.getEntryAi(id)
        if (!cancelled && getOwnerRevision() === revision) setResult({ ai })
      } catch {
        if (!cancelled && getOwnerRevision() === revision) setResult({ error: true })
      }
    })()
    return () => { cancelled = true }
  }, [id, result])
  return { ...result, loading: !!id && !result, retry: () => setResult(undefined) }
}

function DetailContent({ id, citation, fromRelated, fromLibrary }: {
  id: string | undefined
  citation?: Citation
  fromRelated?: boolean
  fromLibrary: boolean
}) {
  const navigate = useNavigate()
  const t = useT()
  const [editScope] = useState<EditScope>(() => ({ ownerId: getCurrentOwner(), entryId: id ?? '' }))
  const [playbackEntry] = useState(() => {
    const revision = getOwnerRevision()
    return {
      ...editScope,
      canRemember: (ref: string) => {
        if (revision !== getOwnerRevision() || editScope.ownerId !== getCurrentOwner()) return false
        const store = useUiStore.getState()
        if (store.privateEntries?.some(e => e.id === id)) return false
        return store.entries.some(e => e.id === id && visibleNote(e)
          && e.parts.some(p => p.type === 'audio' && p.ref === ref))
      },
    }
  })
  const [initialRecovery] = useState(() => id ? latestEditDraft(editScope) : { error: false, kind: undefined })
  const [recoveryReadFailed, setRecoveryReadFailed] = useState(initialRecovery.error)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const [reprocessing, setReprocessing] = useState(false)
  const [reprocessError, setReprocessError] = useState(false)
  const reprocessRequest = useRef<object | null>(null)
  const partMutation = useRef(false)
  const [partsSaving, setPartsSaving] = useState(false)
  const [sourceEdit, setSourceEdit] = useState<{ parts: EntryPart[]; key: string } | null>(null)
  const sourceGrid = useRef<HTMLDivElement>(null)
  const sourceFocusIndex = useRef<number | null>(null)
  useEffect(() => {
    if (!sourceEdit && sourceFocusIndex.current !== null) {
      const buttons = sourceGrid.current?.querySelectorAll<HTMLButtonElement>('[data-edit-part]')
      if (buttons?.length) buttons[Math.min(sourceFocusIndex.current, buttons.length - 1)]?.focus({ preventScroll: true })
      sourceFocusIndex.current = null
    }
  }, [sourceEdit])
  // 编辑/删除 sheet 本地开关。编辑 AI 面板走 updateEntryAi，手动编辑 parts 走 updateEntry。
  const [editingAi, setEditingAi] = useState(initialRecovery.kind === 'ai')
  const [editingParts, setEditingParts] = useState(initialRecovery.kind === 'parts' || initialRecovery.kind === 'source')
  const [partsEditKind, setPartsEditKind] = useState<'parts' | 'source'>(initialRecovery.kind === 'source' ? 'source' : 'parts')
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [setupVaultForMove, setSetupVaultForMove] = useState(false)
  const [movingPrivate, setMovingPrivate] = useState(false)
  const movePending = useRef(false)
  const [newVaultPass, setNewVaultPass] = useState('')
  const [confirmVaultPass, setConfirmVaultPass] = useState('')
  const [vaultError, setVaultError] = useState<string | null>(null)
  const [lockedPrivateEntryId, setLockedPrivateEntryId] = useState<string | null>(null)
  // 详情视图：record=片段自然合并的阅读流（默认）；source=片段式原态，可编辑/删除单片段。
  const [viewMode, setViewMode] = useState<'record' | 'source'>('record')
  const [stacked, setStacked] = useState(false)
  const article = useRef<HTMLElement>(null)
  const categories = useUiStore((s) => s.categories)
  // D4: 已设提醒编辑模式——点「编辑」把对应 Reminder 喂给 ReminderCreator(existing)。
  const [editingReminder, setEditingReminder] = useState<Reminder | undefined>(undefined)
  // D10: 导出反馈 toast（MoreSheet 完成后回调，toast 寿命长于 sheet）。
  const [exportToast, setExportToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const showStorageWarning = (message: string) => setExportToast({ msg: message, ok: false })
  const openPartsEditor = () => {
    // The editor mounts its own players. Don't leave a hidden one playing.
    article.current?.querySelectorAll<HTMLMediaElement>('audio, video').forEach((player) => {
      if (!player.paused) player.pause()
    })
    setRecoveryReadFailed(false)
    setPartsEditKind('parts')
    setEditingParts(true)
  }
  const openAiEditor = () => { setRecoveryReadFailed(false); setEditingAi(true) }

  const entries = useUiStore((s) => s.entries)
  const privateEntries = useUiStore((s) => s.privateEntries)
  const privateUnlocked = useUiStore((s) => s.privateUnlocked)
  const privateHasPasscode = useUiStore((s) => s.privateHasPasscode)
  const hydrated = useUiStore((s) => s.hydrated)
  const online = useUiStore((s) => s.online)
  const aiByEntry = useUiStore((s) => s.aiByEntry)
  const reminders = useUiStore((s) => s.reminders)
  const publicFound = id ? entries.find((e) => e.id === id && visibleNote(e)) : undefined
  const privateFound = id && privateUnlocked
    ? privateEntries.find((e) => e.id === id && !e.deletedAt && (e.ownerId === undefined || e.ownerId === editScope.ownerId))
    : undefined
  const found = publicFound ?? privateFound
  const isPrivateEntry = !!privateFound?.privateAt
  const rememberPlayback = !!publicFound && !privateFound
  useEffect(() => {
    if (hydrated && id && !rememberPlayback && editScope.ownerId === getCurrentOwner()) clearEntryPlayback(editScope)
  }, [hydrated, id, rememberPlayback, editScope])
  const lockedPrivateProbe = !!id && !found && !privateUnlocked && lockedPrivateEntryId === id

  useEffect(() => {
    if (!id || !hydrated || found || privateUnlocked) return
    let cancelled = false
    void di.storage.getEntry?.(id).then((item) => {
      if (!cancelled) setLockedPrivateEntryId(item?.privateAt && !item.deletedAt ? id : null)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [id, hydrated, found, privateUnlocked])
  const highlight = useCitationHighlight(
    viewMode === 'record' && !editingParts && !editingAi ? found?.parts : undefined,
    citation,
    article,
  )
  const foundId = found?.id
  const foundLocation = found?.location
  const aiFromStore = id ? aiByEntry[id] : undefined

  const { ai: storedAi, loading: aiLoading, error: aiLoadError, retry: retryAiRead } = useStoredAi(aiFromStore ? undefined : foundId)

  // A timestamp also changes for address enrichment and manual edits. Only the
  // request's own settlement may unlock another AI call.
  useEffect(() => () => { reprocessRequest.current = null }, [])

  // D13: 兜底回填地点地址。processEntry 已对新建条目回填，但导入的旧数据或
  // processEntry 失败（catch 块不调 enrichLocation）的条目可能仍无 address。
  // detail 挂载时对无 address 的 location 做 lazy enrich + updateEntry。address 回填后
  // 依赖变化重跑，但此时 loc.address 已存在直接 return，不死循环。
  useEffect(() => {
    const entryId = foundId
    const loc = foundLocation
    if (!entryId || !loc || loc.address) return
    let cancelled = false
    const ownerRevision = getOwnerRevision()
    void (async () => {
      try {
        const geoKey = (await di.secrets.get('geocoding:key')) ?? undefined
        if (cancelled || getOwnerRevision() !== ownerRevision) return
        const enriched = await enrichLocation(loc, { key: geoKey })
        if (cancelled || getOwnerRevision() !== ownerRevision || !enriched.address) return
        await useUiStore.getState().updateEntry(entryId, { location: enriched })
      } catch {
        // Address enrichment is optional. Keep the saved coordinates available.
      }
    })()
    return () => { cancelled = true }
  }, [foundId, foundLocation])

  const revision = getOwnerRevision()
  const currentVisit = () => active.current && getOwnerRevision() === revision

  const handleReprocess = async () => {
    if (!id || reprocessRequest.current || revision !== getOwnerRevision()) return
    // A public recording can move into the vault before React replaces
    // its retry controls. Check live visibility before starting any upload.
    const store = useUiStore.getState()
    if (hasAudio && !store.entries.some(e => e.id === id && visibleNote(e))) return
    if (pendingMeeting && store.online === false) return
    const request = {}
    const ownerRevision = getOwnerRevision()
    reprocessRequest.current = request
    setReprocessing(true)
    setReprocessError(false)
    try {
      await store.processEntry(id)
    } catch {
      if (reprocessRequest.current === request && getOwnerRevision() === ownerRevision) setReprocessError(true)
    } finally {
      if (reprocessRequest.current === request) {
        reprocessRequest.current = null
        setReprocessing(false)
      }
    }
  }

  const handleSaveAi = (patch: Partial<EntryAi>) =>
    id ? useUiStore.getState().updateEntryAi(id, patch) : Promise.resolve()

  const handleSaveParts = (parts: EntryPart[], title?: string) =>
    id ? useUiStore.getState().updateEntry(id, { parts, title }) : Promise.resolve()

  // Library and review keep their own query and selection in the history entry.
  // Otherwise trash pushes home, while moves replace the now-private detail.
  const finishPublicRemoval = (replaceWith?: '/' | '/private') => {
    if (getOwnerRevision() !== revision) return
    clearEntryPlayback(editScope)
    if (!active.current) return
    if (fromLibrary) navigate(-1)
    else if (replaceWith) navigate(replaceWith, { replace: true })
    else navigate('/')
  }

  const handleConfirmDelete = async () => {
    if (!id || !currentVisit()) return
    if (isPrivateEntry) {
      await useUiStore.getState().deletePrivateEntry(id)
      if (currentVisit()) navigate('/private')
    } else {
      await useUiStore.getState().trashEntry(id)
      finishPublicRemoval()
    }
  }

  const moveIntoVault = async (passcode?: string) => {
    if (!id || movePending.current || !currentVisit()) return
    movePending.current = true
    setMovingPrivate(true)
    let settingUp = passcode !== undefined
    try {
      if (passcode !== undefined) {
        await useUiStore.getState().setupPrivatePasscode(passcode)
        if (!currentVisit()) return
        settingUp = false
        setSetupVaultForMove(false)
        setNewVaultPass('')
        setConfirmVaultPass('')
      }
      const ok = await useUiStore.getState().moveToPrivate(id)
      if (ok) finishPublicRemoval(passcode === undefined ? '/' : '/private')
      else if (currentVisit()) showStorageWarning(t('detail.privateMoveFailed'))
    } catch {
      if (!currentVisit()) return
      if (settingUp) setVaultError(t('detail.privateSetupFailed'))
      else showStorageWarning(t('detail.privateMoveFailed'))
    } finally {
      movePending.current = false
      setMovingPrivate(false)
    }
  }

  const handleTogglePrivate = async () => {
    if (!id || !currentVisit()) return
    setMoreOpen(false)
    if (isPrivateEntry) {
      const ok = await useUiStore.getState().moveFromPrivate(id)
      if (ok && currentVisit()) {
        setExportToast({ msg: t('private.movedOut'), ok: true })
      }
      return
    }
    if (!privateHasPasscode) {
      setNewVaultPass('')
      setConfirmVaultPass('')
      setVaultError(null)
      setSetupVaultForMove(true)
      return
    }
    await moveIntoVault()
  }

  const handleSetupVaultAndMove = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!id) return
    setVaultError(null)
    if (newVaultPass.trim().length < 4) {
      setVaultError(t('private.errShort'))
      return
    }
    if (newVaultPass.trim() !== confirmVaultPass.trim()) {
      setVaultError(t('private.errMismatch'))
      return
    }
    await moveIntoVault(newVaultPass)
  }

  const handleBack = () => {
    if (fromLibrary) return navigate(-1)
    if (!found) return navigate('/')
    if (isPrivateEntry) return navigate('/private')
    return window.history.length <= 1 ? navigate('/') : navigate(-1)
  }

  if (!found) {
    if (!hydrated) {
      return (
        <div className="folio-page detail-page">
          <TopBar title={t('detail.entryDetail')} onBack={handleBack} />
          <div role="status" aria-label={t('common.loading')} className="space-y-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        </div>
      )
    }
    return (
      <div className="folio-page detail-page">
        <TopBar title={t('detail.entryDetail')} onBack={handleBack} />
        <EmptyState
          title={t(lockedPrivateProbe ? 'private.lockedDetailTitle' : 'detail.notFoundTitle')}
          subtitle={t(lockedPrivateProbe ? 'private.lockedDetailSubtitle' : 'detail.notFoundSubtitle')}
          action={
            <Button type="button" variant="secondary" onClick={lockedPrivateProbe ? () => navigate('/private') : handleBack}>
              {t(lockedPrivateProbe ? 'private.goUnlock' : fromLibrary ? 'common.back' : 'detail.backToHome')}
            </Button>
          }
        />
      </div>
    )
  }

  const entry = found
  const ai = aiFromStore ?? storedAi
  // D4: 属于本条目的提醒（创建模式在无提醒时弹；已设提醒走 ExistingReminderCard + 编辑）。
  const entryReminders = reminders.filter((r) => r.entryId === entry.id)
  // D10: 导出确认 sheet 展示用——本条目包含的媒体片段数。
  const mediaCount = entry.parts.filter((p) => p.type === 'audio' || p.type === 'video').length
  // A sync refresh may replace the currently edited part. Preserve this edit
  // session's text until save/cancel, then validate its target against live data.
  const displayedParts = sourceEdit?.parts ?? entry.parts
  // 原态视图：单片段删除 / 文本片段编辑 → updateEntry(id, { parts })。
  const changePartAt = async (idx: number, expected: EntryPart, content?: string) => {
    if (!id || partMutation.current) throw new PartChangedError()
    // Read current state at confirmation time: geocoding, another part mutation
    // or synchronization may have replaced the render's entry snapshot.
    const store = useUiStore.getState()
    const current = store.entries.find((candidate) => candidate.id === id) ?? store.privateEntries.find((candidate) => candidate.id === id)
    const signature = partSignature(expected)
    const occurrence = displayedParts.slice(0, idx).filter((part) => partSignature(part) === signature).length
    const targetIndex = current?.parts.map((part, index) => ({ part, index }))
      .filter(({ part }) => partSignature(part) === signature)[occurrence]?.index
    if (!current || targetIndex === undefined) {
      throw new PartChangedError()
    }
    partMutation.current = true
    setPartsSaving(true)
    try {
      const next = content === undefined
        ? current.parts.filter((_, i) => i !== targetIndex)
        : current.parts.map((part, i) => i === targetIndex && part.type === 'text' ? { ...part, content } : part)
      await useUiStore.getState().updateEntry(id, { parts: next })
    } finally {
      partMutation.current = false
      setPartsSaving(false)
    }
  }
  const signatureCounts = new Map<string, number>()
  const sourceParts = (viewMode === 'source' ? displayedParts : []).map((part, index) => {
    const signature = partSignature(part)
    const occurrence = signatureCounts.get(signature) ?? 0
    signatureCounts.set(signature, occurrence + 1)
    return { part, index, key: `${signature}:${occurrence}` }
  })
  const baseState: AiState = statusToAiState(entry.status)
  // Keep retry locked for the whole request and avoid flashing an empty
  // analysis while a deep-linked entry is still loading from Dexie.
  const state: AiState = reprocessing
    ? 'processing'
    : baseState === 'ready' && !ai && aiLoading
      ? 'processing'
      : baseState

  const canStack = viewMode === 'record' && entry.parts.filter((p) => p.type === 'video' && isPhotoPart(p)).length > 1
  const canAsk = viewMode === 'record' && !!publicFound && !isPrivateEntry
  const hasAudio = entry.parts.some(part => part.type === 'audio')
  const privateRecording = hasAudio && isPrivateEntry
  const pendingMeeting = entry.parts.some(isPendingMeeting)
  const ask = (...otherIds: string[]) => {
    if (revision !== getOwnerRevision()) return
    if (useUiStore.getState().startFocusChat([entry.id, ...otherIds]) === true) navigate('/chat')
  }
  const meeting: MeetingActions = {
    status: reprocessing ? 'processing' : entry.status,
    privateRecording,
    online,
    onRetry: privateRecording || sourceEdit || partsSaving ? undefined : handleReprocess,
    onMinutes: canAsk ? () => ask() : undefined,
    onRename: sourceEdit || partsSaving ? undefined : async (ref, speaker, name) => {
      if (revision !== getOwnerRevision()) throw new PartChangedError()
      await useUiStore.getState().renameMeetingSpeaker(entry.id, ref, speaker, name)
    },
    onCorrect: sourceEdit || partsSaving ? undefined : async (ref, index, expected, speaker, text) => {
      if (revision !== getOwnerRevision()) throw new PartChangedError()
      await useUiStore.getState().correctMeetingTurn(entry.id, ref, index, expected, speaker, text)
    },
  }
  const openRelated = (otherId: string) => {
    if (revision !== getOwnerRevision() || !focusedEntries([entry.id, otherId], useUiStore.getState().entries)) return
    // BareLayout keeps the same scroll container when moving between notes.
    const main = article.current?.closest('main')
    if (main) main.scrollTop = 0
    navigate(detailPath(otherId), { state: { fromRelated: true } })
  }
  const sourceVersion = viewMode === 'source' ? partsRecoveryVersion(displayedParts, entry.title) : ''
  const sourceValues = { title: entry.title ?? '', parts: viewMode === 'source' ? partEditValues(displayedParts) : [] }
  const busy = movingPrivate || partsSaving || sourceEdit !== null
  const backTitle = isPrivateEntry && !fromLibrary ? 'private.title'
    : fromLibrary || citation || fromRelated ? 'common.back' : 'nav.home'
  return (
    <div className="folio-page detail-page">
      <TopBar
        title={t(backTitle)}
        onBack={handleBack}
        onAsk={canAsk ? () => ask() : undefined}
        onEdit={openPartsEditor}
        onMore={() => setMoreOpen(true)}
        stacked={stacked}
        onStack={canStack ? () => setStacked((value) => !value) : undefined}
        source={viewMode === 'source'}
        onRead={() => setViewMode('record')}
        busy={busy}
        highlight={highlight}
      />
      {sharing && <QuoteCard entry={entry} onClose={() => setSharing(false)} />}
      <article className="detail-original" ref={article}>
        <div className="detail-byline">
          <div className="detail-eyebrow">
            {ai?.category && <><span>{categoryLabel(ai.category, categories)}</span><i aria-hidden="true" /></>}
            <time dateTime={entry.createdAt}>{formatTitle(entry.createdAt)}</time>
          </div>
          {publicFound && !isPrivateEntry && (
            <LibraryActions entry={publicFound} disabled={busy} onError={showStorageWarning} />
          )}
        </div>
        {entry.title && <h1 className="detail-original__title font-print">{entry.title}</h1>}
        <PlaybackEntry.Provider key={String(rememberPlayback)} value={rememberPlayback ? playbackEntry : undefined}>
        {viewMode === 'record' ? (
          <RecordView parts={entry.parts} highlight={highlight} stacked={stacked} meeting={meeting} />
        ) : (
          <div ref={sourceGrid} className="detail-source-list">
            {sourceParts.map(({ part, index, key }) => (
              <SourcePartView
                key={key}
                part={part}
                meeting={meeting}
                iso={entry.createdAt}
                scope={editScope}
                version={sourceVersion}
                editValue={sourceValues}
                index={index}
                onWarning={showStorageWarning}
                onBeginEdit={() => {
                  if (readEditDraft(editScope, 'source').draft) {
                    setPartsEditKind('source')
                    setEditingParts(true)
                    return false
                  }
                  return true
                }}
                busy={partsSaving || (sourceEdit !== null && sourceEdit.key !== key)}
                onEditingChange={(editing) => {
                  if (editing) setSourceEdit({ parts: displayedParts, key })
                  else {
                    sourceFocusIndex.current = displayedParts.slice(0, index).filter((candidate) => candidate.type === 'text').length
                    setSourceEdit(null)
                  }
                }}
                onRemove={() => changePartAt(index, part)}
                onEditText={(content) => changePartAt(index, part, content)}
              />
            ))}
          </div>
        )}
        </PlaybackEntry.Provider>
      </article>

      {/* The generic processing panel assumes transcription is complete.
          Offer paid retries only beside the meeting's upload notice. */}
      {!(pendingMeeting && (state === 'processing' || state === 'waiting' || entry.status === 'idle')) && <AiPanel
        state={state}
        ai={ai}
        processError={entry.processError}
        deferredReason={entry.deferredReason}
        onReprocess={privateRecording || pendingMeeting ? undefined : handleReprocess}
        onEdit={openAiEditor}
        onManualEdit={openPartsEditor}
        onDelete={() => setConfirmingDelete(true)}
      >
        {state === 'ready' && ai && <AiUploadLine model={ai.modelUsed} hasMedia={mediaCount > 0} />}
        {!entry.location && <LocationBadge />}
      </AiPanel>}
      {reprocessError && <p role="alert" className="text-[12px] text-catFail">{t('detail.reprocessFailed')}</p>}
      {recoveryReadFailed && <p role="alert" className="text-[12px] text-catFail">{t('detail.editDraftReadFailed')}</p>}
      {aiLoadError && (
        <div className="mt-4 flex items-center justify-between gap-3 border-y border-brd py-2">
          <p role="alert" className="text-[12px] text-catFail">{t('detail.aiLoadFailed')}</p>
          <Button type="button" size="sm" variant="secondary" onClick={retryAiRead}>
            {t('common.retry')}
          </Button>
        </div>
      )}

      {state === 'ready' && ai && (ai.category === 'errand' || !!ai.facets.event || !!ai.reminderSuggestion) && !ai.todoDismissed && entryReminders.length === 0 && (
        <ReminderCreator
          entryId={entry.id}
          title={ai.titleSuggestion ?? ''}
          suggestion={ai.reminderSuggestion}
          onDone={() => {}}
        />
      )}

      {/* D4: 已设提醒卡片——展示 label/dueAt + 编辑入口；点编辑把该 Reminder 传给 ReminderCreator 编辑模式。 */}
      {entryReminders.map((r) =>
        editingReminder?.id === r.id ? (
          <ReminderCreator
            key={r.id}
            entryId={entry.id}
            title={ai?.titleSuggestion ?? ''}
            existing={r}
            onDone={() => setEditingReminder(undefined)}
          />
        ) : (
          <ExistingReminderCard key={r.id} reminder={r} onEdit={() => setEditingReminder(r)} />
        ),
      )}

      {entry.location && <LocationBadge location={entry.location} />}
      {canAsk && <RelatedSection entry={entry} storedAi={storedAi} onOpen={openRelated} onAsk={ask} />}

      {/* The editor must release focus immediately after a save; an exiting
          copy would observe the saved content as a foreign version change. */}
      {editingAi && ai && (
        <AiEditSheet ai={ai} scope={editScope} onWarning={showStorageWarning} onSave={handleSaveAi} onClose={() => setEditingAi(false)} />
      )}
      {editingParts && (
        <PartsEditor title={entry.title} parts={entry.parts} scope={editScope} version={partsRecoveryVersion(entry.parts, entry.title)} recoveryKind={partsEditKind} onWarning={showStorageWarning} onSave={handleSaveParts} onClose={() => setEditingParts(false)} />
      )}
      {confirmingDelete && (
        <ConfirmDeleteDialog isPrivate={isPrivateEntry} onConfirm={handleConfirmDelete} onClose={() => setConfirmingDelete(false)} />
      )}
      {moreOpen && id && (
        <MoreSheet
          entryId={id}
          mediaCount={mediaCount}
          isPrivate={isPrivateEntry}
          onSource={viewMode === 'record' ? () => { setMoreOpen(false); setViewMode('source') } : undefined}
          onQuote={() => { setMoreOpen(false); setSharing(true) }}
          onTogglePrivate={() => { void handleTogglePrivate() }}
          onDelete={() => { setMoreOpen(false); setConfirmingDelete(true) }}
          onClose={() => setMoreOpen(false)}
          onExportResult={(msg, ok) => setExportToast({ msg, ok })}
        />
      )}
      {setupVaultForMove && (
        <Sheet title={t('private.setupTitle')} dismissible={!movingPrivate} onClose={() => setSetupVaultForMove(false)}>
          <p className="text-[13px] leading-relaxed text-t2">{t('private.setupBeforeMove')}</p>
          <form onSubmit={handleSetupVaultAndMove} className="mt-3 space-y-3 pb-2">
            <input
              type="password"
              disabled={movingPrivate}
              value={newVaultPass}
              onChange={(event) => setNewVaultPass(event.target.value)}
              placeholder={t('private.passcodePlaceholder')}
              aria-label={t('private.passcodeLabel')}
              autoFocus
              className="h-12 w-full rounded-btn border border-brd bg-card px-3.5 text-[15px] text-ink placeholder:text-t3 focus:border-pri focus:outline-none"
            />
            <input
              type="password"
              disabled={movingPrivate}
              value={confirmVaultPass}
              onChange={(event) => setConfirmVaultPass(event.target.value)}
              placeholder={t('private.confirmPlaceholder')}
              aria-label={t('private.confirmPlaceholder')}
              className="h-12 w-full rounded-btn border border-brd bg-card px-3.5 text-[15px] text-ink placeholder:text-t3 focus:border-pri focus:outline-none"
            />
            {vaultError && <p role="alert" className="text-[12px] text-catFail">{vaultError}</p>}
            <Button type="submit" size="lg" className="w-full" disabled={movingPrivate || !newVaultPass || !confirmVaultPass}>
              {t(movingPrivate ? 'detail.saving' : 'private.moveTo')}
            </Button>
          </form>
        </Sheet>
      )}
      <AnimatePresence>
        {exportToast && (
          <Toast
            message={exportToast.msg}
            ok={exportToast.ok}
            onDismiss={() => setExportToast(null)}
          />
        )}
      </AnimatePresence>
    </div>
  )
}
