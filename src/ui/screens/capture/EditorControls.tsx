import {
  ArrowDown, ArrowUp, Bookmark, Camera, Check, Columns2, Image, KeyboardOff, LoaderCircle,
  MapPin, Mic, Plus, Rows2, Trash2, Type, Undo2, UsersRound, X,
} from 'lucide-react'
import { getCurrentLang } from '@/app/currentLang'
import { useT } from '@/app/i18n/useT'
import type { GeoPoint, VideoPart } from '@/domain/types'
import { AutoGrowTextarea } from './widgets'

export function CaptureHeader({ saving, disabled, onClose, onSaveDraft, onSave }: {
  saving: boolean
  disabled: boolean
  onClose: () => void
  onSaveDraft: () => void
  onSave: () => void
}) {
  const t = useT()
  return <header className="capture-header">
    <button type="button" className="capture-header__close" onClick={onClose} disabled={saving}>
      {t('common.cancel')}
    </button>
    <span>{t('capture.editing')}</span>
    <div className="capture-save-bar">
      <button type="button" className="capture-save-draft" disabled={disabled}
        onClick={onSaveDraft} title={t('capture.saveDraft')}>
        <Bookmark size={19} />
        <span className="sr-only">{t('capture.saveDraft')}</span>
      </button>
      <button type="button" className="capture-save-primary" disabled={disabled} onClick={onSave}>
        {saving ? <><LoaderCircle size={17} className="animate-spin" /><span className="sr-only">{t('capture.saving')}</span></> : t('common.done')}
      </button>
    </div>
  </header>
}

export function CaptureMeta({ count, date, location, showDraft, onDismiss, onClear, canClear }: {
  count: number
  date: Date
  location?: GeoPoint
  showDraft: boolean
  onDismiss: () => void
  onClear: () => void
  canClear: boolean
}) {
  const t = useT()
  const locale = getCurrentLang() === 'zh' ? 'zh-CN' : 'en-US'
  const countLabel = count === 1 ? t('capture.onePart') : t('capture.partsCount', { count })
  const day = date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return <div className="capture-meta">
    {showDraft ? (
      <button type="button" className="capture-draft-banner" aria-label={t('capture.aria.dismissHint')} onClick={onDismiss}>
        {t('capture.draftHint')}<X size={13} />
      </button>
    ) : <span className="capture-parts-count">{count ? countLabel : t('capture.newEntry')}</span>}
    <i aria-hidden />
    <time dateTime={date.toISOString()}>{day} · {time}</time>
    {location && <span className="capture-location">
      <MapPin size={13} />
      <span>{location.address ?? location.label ?? `${location.lat.toFixed(3)}, ${location.lng.toFixed(3)}`}</span>
    </span>}
    {canClear && <button type="button" className="capture-save-clear" onClick={onClear}>{t('capture.clear')}</button>}
  </div>
}

function Tool({ label, icon, onClick, disabled, iconOnly = false, className = '', pressed }: {
  label: string
  icon: React.ReactNode
  onClick: () => void
  disabled?: boolean
  iconOnly?: boolean
  className?: string
  pressed?: boolean
}) {
  return <button type="button" className={'capture-tool ' + className} onClick={onClick}
    title={label} aria-label={label} disabled={disabled} aria-pressed={pressed}>
    {icon}<span className={iconOnly ? 'sr-only' : 'capture-tool__label'}>{label}</span>
  </button>
}

export function CaptureToolbar({ onText, onVoice, onMeeting, onCamera, onGallery, onUndo, onToggle, onRemoveText, onHide,
  disabled, writing, canUndo, canStack, stacked }: {
  onText: () => void
  onVoice: () => void
  onMeeting?: () => void
  onCamera: () => void
  onGallery: () => void
  onUndo: () => void
  onToggle: () => void
  onRemoveText?: () => void
  onHide: () => void
  disabled: boolean
  writing: boolean
  canUndo: boolean
  canStack: boolean
  stacked: boolean
}) {
  const t = useT()
  if (writing) {
    return <div className="capture-toolbar capture-toolbar--writing">
      <Tool label={t('capture.tool.voice')} icon={<Mic />} onClick={onVoice} disabled={disabled}
        iconOnly className="capture-tool--voice-mini" />
      <Tool label={t('capture.insertText')} icon={<Plus />} onClick={onText} disabled={disabled} iconOnly />
      <Tool label={t('capture.tool.gallery')} icon={<Image />} onClick={onGallery} disabled={disabled} iconOnly />
      {onRemoveText && <Tool label={t('capture.aria.removeText')} icon={<Trash2 />} onClick={onRemoveText} iconOnly disabled={disabled} />}
      <Tool label={t('capture.undo')} icon={<Undo2 />} onClick={onUndo} disabled={disabled || !canUndo} iconOnly />
      <Tool label={t('capture.hideKeyboard')} icon={<KeyboardOff />} onClick={onHide} iconOnly className="capture-tool--dismiss" />
    </div>
  }
  return <div className="capture-toolbar capture-toolbar--dock">
    <Tool label={t('capture.tool.voice')} icon={<Mic />} onClick={onVoice} disabled={disabled}
      className="capture-tool--voice-primary" />
    {onMeeting && <button type="button" className="capture-tool capture-tool--meeting" aria-haspopup="dialog"
      aria-label={t('capture.meeting.title')} title={t('capture.meeting.title')} onClick={onMeeting} disabled={disabled}>
      <UsersRound aria-hidden />
      <span>{t('capture.meeting.tool')}</span>
    </button>}
    <div className="capture-toolbar__group">
      <Tool label={t('capture.insertText')} icon={<Plus />} onClick={onText} disabled={disabled} iconOnly />
      <Tool label={t('capture.tool.camera')} icon={<Camera />} onClick={onCamera} disabled={disabled} iconOnly />
      <Tool label={t('capture.tool.gallery')} icon={<Image />} onClick={onGallery} disabled={disabled} iconOnly />
      {canStack && <Tool label={t(stacked ? 'capture.pair' : 'capture.stack')} icon={stacked ? <Columns2 /> : <Rows2 />}
        onClick={onToggle} disabled={disabled} pressed={stacked} iconOnly />}
      <Tool label={t('capture.undo')} icon={<Undo2 />} onClick={onUndo} disabled={disabled || !canUndo} iconOnly />
    </div>
  </div>
}

export function PhotoToolbar({ photo, first, last, onMove, onRemove, onCaption, onChange, onDone, captioning }: {
  photo: VideoPart
  first: boolean
  last: boolean
  onMove: (delta: number) => void
  onRemove: () => void
  onCaption: () => void
  onChange: (value: string) => void
  onDone: () => void
  captioning: boolean
}) {
  const t = useT()
  return <div className="capture-toolbar capture-photo-tools">
    {captioning ? <div className="capture-caption">
      <AutoGrowTextarea value={photo.caption ?? ''} onChange={onChange} autoFocus name="captureCaption"
        placeholder={t('capture.captionHint')} ariaLabel={t('capture.caption')} />
    </div> : <>
      <Tool label={t('capture.moveEarlier')} icon={<ArrowUp />} onClick={() => onMove(-1)} disabled={first} />
      <Tool label={t('capture.moveLater')} icon={<ArrowDown />} onClick={() => onMove(1)} disabled={last} />
      <Tool label={t('capture.caption')} icon={<Type />} onClick={onCaption} />
      <Tool label={t('common.delete')} icon={<Trash2 />} className="capture-remove-photo" onClick={onRemove} />
    </>}
    <Tool label={t('capture.endSelection')} icon={<Check />} onClick={onDone} iconOnly />
  </div>
}
