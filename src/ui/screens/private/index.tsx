import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LockKeyholeOpen,
  ShieldCheck,
  Trash2,
  Unlock,
} from 'lucide-react'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import type { Entry } from '@/domain/types'
import { Button, EmptyState, Sheet, Toast } from '@/ui/components'
import { PhotoSpread, photoRun, type PhotoItem } from '@/ui/folio'
import { firstText, timeLabel } from '@/ui/screens/home/helpers'

function entryPhotos(entry: Entry): PhotoItem[] {
  const photos: PhotoItem[] = []
  for (let i = 0; i < entry.parts.length;) {
    const run = photoRun(entry.parts, i)
    photos.push(...run)
    i += run.length || 1
  }
  return photos
}

function formatEntryDate(iso: string): string {
  const date = new Date(iso)
  return `${date.getMonth() + 1}/${date.getDate()} ${timeLabel(iso).padStart(5, '0')}`
}

function PasscodeInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  autoFocus,
}: {
  value: string
  onChange: (next: string) => void
  placeholder: string
  ariaLabel: string
  autoFocus?: boolean
}) {
  const t = useT()
  const [shown, setShown] = useState(false)
  return (
    <div className="relative">
      <input
        type={shown ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        autoComplete="off"
        className="h-12 w-full rounded-btn border border-brd bg-card pl-3.5 pr-12 text-[15px] text-ink placeholder:text-t3 focus:border-pri focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/20"
      />
      <button
        type="button"
        onClick={() => setShown((prev) => !prev)}
        aria-label={t(shown ? 'private.hidePasscode' : 'private.showPasscode')}
        className="absolute inset-y-0 right-0 grid w-11 place-items-center text-t3"
      >
        {shown ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  )
}

export default function PrivateSpace() {
  const navigate = useNavigate()
  const t = useT()
  const privateHasPasscode = useUiStore((s) => s.privateHasPasscode)
  const privateUnlocked = useUiStore((s) => s.privateUnlocked)
  const privateEntries = useUiStore((s) => s.privateEntries)
  const aiByEntry = useUiStore((s) => s.aiByEntry)
  const setupPrivatePasscode = useUiStore((s) => s.setupPrivatePasscode)
  const unlockPrivate = useUiStore((s) => s.unlockPrivate)
  const changePrivatePasscode = useUiStore((s) => s.changePrivatePasscode)
  const lockPrivate = useUiStore((s) => s.lockPrivate)
  const moveFromPrivate = useUiStore((s) => s.moveFromPrivate)
  const deletePrivateEntry = useUiStore((s) => s.deletePrivateEntry)

  const [passcode, setPasscode] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [changingPasscode, setChangingPasscode] = useState(false)
  const [oldPasscode, setOldPasscode] = useState('')
  const [newPasscode, setNewPasscode] = useState('')
  const [confirmNewPasscode, setConfirmNewPasscode] = useState('')
  const [changeError, setChangeError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Entry | null>(null)

  async function handleSetup(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    if (passcode.trim().length < 4) {
      setError(t('private.errShort'))
      return
    }
    if (passcode.trim() !== confirm.trim()) {
      setError(t('private.errMismatch'))
      return
    }
    setBusy(true)
    try {
      await setupPrivatePasscode(passcode)
      setPasscode('')
      setConfirm('')
    } catch {
      setError(t('private.errWrong'))
    } finally {
      setBusy(false)
    }
  }

  async function handleUnlock(event: React.FormEvent) {
    event.preventDefault()
    setError(null)
    setBusy(true)
    try {
      const ok = await unlockPrivate(passcode)
      if (!ok) {
        setError(t('private.errWrong'))
        return
      }
      setPasscode('')
    } finally {
      setBusy(false)
    }
  }

  async function handleChangePasscode(event: React.FormEvent) {
    event.preventDefault()
    setChangeError(null)
    if (newPasscode.trim().length < 4) {
      setChangeError(t('private.errShort'))
      return
    }
    if (newPasscode.trim() !== confirmNewPasscode.trim()) {
      setChangeError(t('private.errMismatch'))
      return
    }
    setBusy(true)
    try {
      const ok = await changePrivatePasscode(oldPasscode, newPasscode)
      if (!ok) {
        setChangeError(t('private.errWrong'))
        return
      }
      setOldPasscode('')
      setNewPasscode('')
      setConfirmNewPasscode('')
      setChangingPasscode(false)
      setToast(t('private.passcodeChanged'))
    } finally {
      setBusy(false)
    }
  }

  async function handleMoveOut(entry: Entry) {
    const ok = await moveFromPrivate(entry.id)
    if (ok) setToast(t('private.movedOut'))
  }

  async function handleConfirmDelete() {
    if (!pendingDelete) return
    const target = pendingDelete
    setPendingDelete(null)
    await deletePrivateEntry(target.id)
  }

  return (
    <div className="folio-page flex min-h-full flex-col">
      <header className="sticky top-0 z-10 flex h-14 items-center gap-2 border-b border-brd/70 bg-[var(--folio-paper)]/95 px-3 backdrop-blur">
        <button
          type="button"
          onClick={() => navigate(-1)}
          aria-label={t('common.back')}
          className="grid size-11 place-items-center rounded-full text-ink transition active:scale-95"
        >
          <ArrowLeft size={20} strokeWidth={2} />
        </button>
        <h1 className="font-print flex-1 text-[20px] leading-none text-ink">{t('private.title')}</h1>
        {privateUnlocked && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => { setChangeError(null); setChangingPasscode(true) }}
              aria-label={t('private.changePasscode')}
              title={t('private.changePasscode')}
              className="grid size-10 place-items-center rounded-full text-t2 transition hover:bg-priS hover:text-pri active:scale-95"
            >
              <KeyRound size={18} strokeWidth={1.9} />
            </button>
            <button
              type="button"
              onClick={lockPrivate}
              className="inline-flex h-9 items-center gap-1 rounded-full border border-brd bg-card px-3 text-[12px] font-medium text-ink transition hover:border-pri/40 hover:text-pri active:scale-95"
            >
              <Lock size={14} strokeWidth={2} />
              {t('private.lockAction')}
            </button>
          </div>
        )}
      </header>

      {!privateHasPasscode ? (
        <main className="mx-auto flex w-full max-w-[380px] flex-1 flex-col justify-center px-5 py-8">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-priS text-pri">
            <ShieldCheck size={26} strokeWidth={1.9} />
          </div>
          <h2 className="font-print mt-4 text-center text-[22px] text-ink">{t('private.setupTitle')}</h2>
          <p className="mt-2 text-center text-[13px] leading-relaxed text-t2">{t('private.setupSubtitle')}</p>
          <form onSubmit={handleSetup} className="mt-6 space-y-3">
            <PasscodeInput
              value={passcode}
              onChange={setPasscode}
              placeholder={t('private.passcodePlaceholder')}
              ariaLabel={t('private.passcodeLabel')}
              autoFocus
            />
            <PasscodeInput
              value={confirm}
              onChange={setConfirm}
              placeholder={t('private.confirmPlaceholder')}
              ariaLabel={t('private.confirmPlaceholder')}
            />
            {error && <p role="alert" className="text-[12px] text-catFail">{error}</p>}
            <Button type="submit" size="lg" className="w-full" disabled={busy || !passcode || !confirm}>
              {t('private.setupAction')}
            </Button>
          </form>
        </main>
      ) : !privateUnlocked ? (
        <main className="mx-auto flex w-full max-w-[380px] flex-1 flex-col justify-center px-5 py-8">
          <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-priS text-pri">
            <Lock size={25} strokeWidth={1.9} />
          </div>
          <h2 className="font-print mt-4 text-center text-[22px] text-ink">{t('private.unlockTitle')}</h2>
          <p className="mt-2 text-center text-[13px] leading-relaxed text-t2">{t('private.unlockSubtitle')}</p>
          <form onSubmit={handleUnlock} className="mt-6 space-y-3">
            <PasscodeInput
              value={passcode}
              onChange={setPasscode}
              placeholder={t('private.passcodePlaceholder')}
              ariaLabel={t('private.passcodeLabel')}
              autoFocus
            />
            {error && <p role="alert" className="text-[12px] text-catFail">{error}</p>}
            <Button type="submit" size="lg" className="w-full" disabled={busy || !passcode}>
              {t('private.unlockAction')}
            </Button>
          </form>
        </main>
      ) : privateEntries.length === 0 ? (
        <main className="flex flex-1 flex-col justify-center px-5 py-10">
          <EmptyState
            icon={
              <div className="grid size-16 place-items-center rounded-full bg-priS text-pri">
                <LockKeyholeOpen size={28} strokeWidth={1.9} />
              </div>
            }
            title={t('private.emptyTitle')}
            subtitle={t('private.emptySubtitle')}
          />
        </main>
      ) : (
        <main className="flex-1 px-4 pt-4 pb-8">
          <p className="mb-3 text-[12px] text-t3">{t('private.hintCount', { count: privateEntries.length })}</p>
          <div className="space-y-3">
            {privateEntries.map((entry) => {
              const ai = aiByEntry[entry.id]
              const title = entry.title?.trim() || ai?.titleSuggestion?.trim()
              const preview = firstText(entry.parts).trim()
              const photos = entryPhotos(entry)
              return (
                <article
                  key={entry.id}
                  className="rounded-card border border-brd/80 bg-card p-4 shadow-sm"
                >
                  <button
                    type="button"
                    onClick={() => navigate(`/detail/${entry.id}`)}
                    className="block w-full text-left"
                  >
                    <div className="flex items-center justify-between gap-2 text-[12px] text-t3">
                      <span className="inline-flex items-center gap-1 text-pri">
                        <Lock size={12} />
                        {t('private.title')}
                      </span>
                      <time dateTime={entry.createdAt} className="tabular-nums">{formatEntryDate(entry.createdAt)}</time>
                    </div>
                    {title && <h3 className="font-print mt-1.5 text-[18px] leading-snug text-ink">{title}</h3>}
                    {preview && <p className="mt-1.5 line-clamp-3 text-[14px] leading-relaxed text-t2">{preview}</p>}
                    {photos.length > 0 && (
                      <div className="mt-2.5">
                        <PhotoSpread mode="timeline" items={photos} />
                      </div>
                    )}
                  </button>
                  <div className="mt-3 flex items-center justify-end gap-2 border-t border-brd/60 pt-2.5">
                    <button
                      type="button"
                      onClick={() => void handleMoveOut(entry)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-btn px-3 text-[12px] font-medium text-pri transition hover:bg-priS active:scale-95"
                    >
                      <Unlock size={14} />
                      {t('private.moveOut')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(entry)}
                      className="inline-flex h-9 items-center gap-1 rounded-btn px-3 text-[12px] font-medium text-catFail transition hover:bg-catFail/10 active:scale-95"
                    >
                      <Trash2 size={14} />
                      {t('common.delete')}
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        </main>
      )}

      {changingPasscode && (
        <Sheet title={t('private.changePasscode')} onClose={() => setChangingPasscode(false)}>
          <form onSubmit={handleChangePasscode} className="space-y-3 pb-2">
            <PasscodeInput
              value={oldPasscode}
              onChange={setOldPasscode}
              placeholder={t('private.oldPasscode')}
              ariaLabel={t('private.oldPasscode')}
              autoFocus
            />
            <PasscodeInput
              value={newPasscode}
              onChange={setNewPasscode}
              placeholder={t('private.newPasscode')}
              ariaLabel={t('private.newPasscode')}
            />
            <PasscodeInput
              value={confirmNewPasscode}
              onChange={setConfirmNewPasscode}
              placeholder={t('private.confirmNewPasscode')}
              ariaLabel={t('private.confirmNewPasscode')}
            />
            {changeError && <p role="alert" className="text-[12px] text-catFail">{changeError}</p>}
            <Button type="submit" size="lg" className="w-full" disabled={busy || !oldPasscode || !newPasscode || !confirmNewPasscode}>
              {t('common.save')}
            </Button>
          </form>
        </Sheet>
      )}

      {pendingDelete && (
        <Sheet title={t('private.deleteConfirmTitle')} onClose={() => setPendingDelete(null)}>
          <p className="text-[13px] leading-relaxed text-t2">{t('private.deleteConfirmHint')}</p>
          <div className="mt-4 flex gap-2">
            <Button variant="secondary" size="lg" className="flex-1" onClick={() => setPendingDelete(null)}>
              {t('common.cancel')}
            </Button>
            <button
              type="button"
              onClick={() => void handleConfirmDelete()}
              className="inline-flex h-12 flex-1 items-center justify-center rounded-btn bg-catFail text-[14px] font-semibold text-card active:scale-[0.98]"
            >
              {t('private.deleteConfirmAction')}
            </button>
          </div>
        </Sheet>
      )}

      {toast && <Toast message={toast} ok onDismiss={() => setToast(null)} />}
    </div>
  )
}
