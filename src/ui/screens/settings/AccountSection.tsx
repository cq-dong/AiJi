import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import {
  Camera, Check, ChevronRight, Cloud, Crown, Gauge, Image as ImageIcon, KeyRound,
  LogOut, Mail, PenLine, ShieldCheck, Ticket, UserRoundMinus,
} from 'lucide-react'
import { AnimatePresence } from 'framer-motion'
import { Button, Sheet, Toast, cn } from '@/ui/components'
import { useAccountStore } from '@/app/accountStore'
import { useUiStore } from '@/app/store'
import { useQuotaStore } from '@/app/quotaStore'
import { useT } from '@/app/i18n/useT'
import { localizeError } from '@/app/i18n/errorText'
import type { Settings } from '@/domain/types'
import { getOwnerRevision } from '@/app/currentOwner'
import { RowDivider, SettingsRow } from './group'
import { PlansSheet } from './PlansSheet'
import { QuotaSheet } from './QuotaSheet'

// Crop the center square before storing a small avatar. Never keep a full camera original.
async function compressAvatar(file: File) {
  const source = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = source
    await image.decode()
    const size = Math.min(image.naturalWidth, image.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const ctx = canvas.getContext('2d')
    if (!ctx || !size) throw new Error('Invalid image')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 256, 256)
    ctx.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size, size, 0, 0, 256, 256)
    return canvas.toDataURL('image/jpeg', 0.89)
  } finally {
    URL.revokeObjectURL(source)
  }
}

// KeySource 切换 sheet：网络账号可选「内置 Key（免费额度）」或「自己的 Key」。
// setKeySource 内部有 guest 守卫（guest 选 builtin 时 no-op），但本 sheet 仅在网络账号下能打开，
// 故此处直调即可。AnimatePresence 常驻 + open 条件渲染 → Sheet 退出动画完成后才卸载。
export function KeySourceSheet({
  open,
  onClose,
  current,
}: {
  open: boolean
  onClose: () => void
  current: 'byok' | 'builtin'
}) {
  const setKeySource = useUiStore((s) => s.setKeySource)
  const t = useT()
  const options: { value: 'byok' | 'builtin'; label: string }[] = [
    { value: 'builtin', label: t('settings.keySourceBuiltin') },
    { value: 'byok', label: t('settings.keySourceByok') },
  ]
  return (
    <AnimatePresence>
      {open && (
        <Sheet title={t('settings.keySource')} onClose={onClose}>
          <div className="space-y-2 py-2">
            {options.map((o) => {
              const active = o.value === current
              return (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => {
                    setKeySource(o.value)
                    // D2: 切到 builtin 后立即刷新额度——否则 quota 行显「加载中…」直到重载。
                    // hydrate 只在 boot 跑；session 内切换需显式 refresh。
                    if (o.value === 'builtin') {
                      void useQuotaStore.getState().refresh()
                    }
                    onClose()
                  }}
                  className={cn(
                    'flex w-full items-center justify-between rounded-btn border px-4 py-3 text-left text-[13px] transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                    active
                      ? 'border-pri bg-priS text-pri'
                      : 'border-brd bg-card text-ink',
                  )}
                >
                  <span>{o.label}</span>
                  {active && <Check size={16} strokeWidth={2} className="text-pri" />}
                </button>
              )
            })}
          </div>
        </Sheet>
      )}
    </AnimatePresence>
  )
}

function NicknameSheet({ initial, onClose }: { initial: string; onClose: () => void }) {
  const t = useT()
  const [value, setValue] = useState(initial)
  function save() {
    if (!value.trim()) return
    useAccountStore.getState().setNickname(value)
    onClose()
  }
  return (
    <Sheet title={t('settings.editNickname')} onClose={onClose}>
      <form className="profile-form" onSubmit={event => { event.preventDefault(); save() }}>
        <input autoFocus value={value} onChange={event => setValue(event.target.value)} autoComplete="nickname"
          aria-label={t('settings.nicknamePlaceholder')} placeholder={t('settings.nicknamePlaceholder')} />
        <div className="mt-4 flex gap-2">
          <Button type="button" variant="secondary" size="lg" className="flex-1" onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" size="lg" disabled={!value.trim()} className="flex-1">{t('common.save')}</Button>
        </div>
      </form>
    </Sheet>
  )
}

// 邮箱脱敏：仅显首字符 + ••••@域名。仅 network 账号有邮箱。
function maskEmail(email?: string): string {
  if (!email) return ''
  const [u, d] = email.split('@')
  return `${u.slice(0, 1)}••••@${d ?? ''}`
}

// 修改密码 sheet：旧密码 + 新密码 + 确认。成功后后端作废全部 session，跳登录重登。
// httpAuth.redeem/changePassword/deleteAccount 抛 Error(<中文 message>)，localizeError 原样透传。
function ChangePasswordSheet({ open, onClose, onSuccess }: { open: boolean; onClose: () => void; onSuccess: () => void }) {
  const changePassword = useAccountStore((s) => s.changePassword)
  const t = useT()
  const [oldPw, setOldPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputCls = 'h-11 w-full rounded-btn border border-brd bg-card px-3 text-[13px] text-ink placeholder:text-t3 transition duration-base ease-out focus:border-pri/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/15 focus-visible:ring-offset-2 focus-visible:ring-offset-card'
  async function onSubmit() {
    setError(null)
    if (newPw.length < 8) { setError(t('settings.errPasswordShort')); return }
    if (newPw !== confirm) { setError(t('settings.errPasswordMismatch')); return }
    setBusy(true)
    try { await changePassword(oldPw, newPw); onSuccess() } catch (e) { setError(localizeError(e)) } finally { setBusy(false) }
  }
  return (
    <AnimatePresence>{open && (
      <Sheet title={t('settings.changePassword')} onClose={onClose} dismissible={!busy}>
        <div className="profile-form space-y-3 py-1">
          <input type="password" autoComplete="current-password" value={oldPw} onChange={(e) => setOldPw(e.target.value)} placeholder={t('settings.oldPasswordLabel')} aria-label={t('settings.oldPasswordLabel')} className={inputCls} />
          <input type="password" autoComplete="new-password" value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder={t('settings.newPasswordLabel')} aria-label={t('settings.newPasswordLabel')} className={inputCls} />
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={t('settings.confirmPasswordLabel')} aria-label={t('settings.confirmPasswordLabel')} className={inputCls} />
          {error && <p role="alert" className="text-[13px] text-catFail">{error}</p>}
          <Button variant="primary" size="lg" className="w-full" disabled={busy} onClick={() => void onSubmit()}>{t('common.save')}</Button>
        </div>
      </Sheet>
    )}</AnimatePresence>
  )
}

// 注销账号 sheet：警示文案 + 密码确认。成功后 deleteAccount 已清库 + logout，跳登录。
function DeleteAccountSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const deleteAccount = useAccountStore((s) => s.deleteAccount)
  const navigate = useNavigate()
  const t = useT()
  const [pw, setPw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputCls = 'h-11 w-full rounded-btn border border-brd bg-card px-3 text-[13px] text-ink placeholder:text-t3 transition duration-base ease-out focus:border-pri/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/15 focus-visible:ring-offset-2 focus-visible:ring-offset-card'
  async function onSubmit() {
    setError(null)
    setBusy(true)
    try { await deleteAccount(pw); navigate('/login') } catch (e) { setError(localizeError(e)); setBusy(false) }
  }
  return (
    <AnimatePresence>{open && (
      <Sheet title={t('settings.deleteAccount')} onClose={onClose} dismissible={!busy}>
        <div className="profile-form space-y-3 py-1">
          <p className="text-[12px] leading-relaxed text-catFail">{t('settings.deleteAccountWarn')}</p>
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={t('settings.passwordLabel')} aria-label={t('settings.passwordLabel')} className={inputCls} />
          {error && <p role="alert" className="text-[13px] text-catFail">{error}</p>}
          <Button variant="primary" size="lg" className="w-full bg-catFail" disabled={busy || !pw} onClick={() => void onSubmit()}>{t('settings.deleteAccountConfirm')}</Button>
        </div>
      </Sheet>
    )}</AnimatePresence>
  )
}

// 兑换码 sheet：输码激活付费档（interim，绕开真实支付）。成功后刷额度 + toast。
function RedeemSheet({ open, onClose, onSuccess }: { open: boolean; onClose: () => void; onSuccess: () => void }) {
  const redeemCode = useAccountStore((s) => s.redeemCode)
  const t = useT()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputCls = 'h-11 w-full rounded-btn border border-brd bg-card px-3 text-[13px] text-ink placeholder:text-t3 transition duration-base ease-out focus:border-pri/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/15 focus-visible:ring-offset-2 focus-visible:ring-offset-card'
  async function onSubmit() {
    setError(null)
    if (!code.trim()) { setError(t('settings.redeemCode')); return }
    setBusy(true)
    try {
      await redeemCode(code.trim())
      await useQuotaStore.getState().refresh()
      onSuccess()
    } catch (e) { setError(localizeError(e)) } finally { setBusy(false) }
  }
  return (
    <AnimatePresence>{open && (
      <Sheet title={t('settings.redeemCode')} onClose={onClose} dismissible={!busy}>
        <div className="profile-form space-y-3 py-1">
          <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder={t('settings.redeemCodePlaceholder')} aria-label={t('settings.redeemCode')} className={inputCls} />
          {error && <p role="alert" className="text-[13px] text-catFail">{error}</p>}
          <Button variant="primary" size="lg" className="w-full" disabled={busy} onClick={() => void onSubmit()}>{t('common.save')}</Button>
        </div>
      </Sheet>
    )}</AnimatePresence>
  )
}

// 游客升级为网络账号：绑邮箱+密码，account.id 不变（单池）。
// bindNetwork 抛 'AUTH_<CODE>:<中文>'；成功后 onClose + toast。
// AnimatePresence 常驻 + open 条件渲染 → Sheet 退出动画完成后才卸载。
function BindNetworkSheet({
  open,
  onClose,
  onSuccess,
}: {
  open: boolean
  onClose: () => void
  onSuccess: () => void
}) {
  const bindNetwork = useAccountStore((s) => s.bindNetwork)
  const t = useT()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit() {
    setError(null)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError(t('settings.errEmailInvalid'))
      return
    }
    if (password.length < 8) {
      setError(t('settings.errPasswordShort'))
      return
    }
    if (password !== confirm) {
      setError(t('settings.errPasswordMismatch'))
      return
    }
    setBusy(true)
    try {
      await bindNetwork(email, password)
      onSuccess()
    } catch (e) {
      // AUTH_409/401/400/429 等错误码经 localizeError 映射到当前语言文案；未命中回落原文。
      setError(localizeError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <Sheet title={t('settings.upgradeToNetwork')} onClose={onClose} dismissible={!busy}>
          <div className="profile-form space-y-3 py-1">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t('settings.emailLabel')}
              aria-label={t('settings.emailLabel')}
              className="h-11 w-full rounded-btn border border-brd bg-card px-3 text-[13px] text-ink placeholder:text-t3 transition duration-base ease-out focus:border-pri/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/15 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('settings.passwordPlaceholder')}
              aria-label={t('settings.passwordLabel')}
              className="h-11 w-full rounded-btn border border-brd bg-card px-3 text-[13px] text-ink placeholder:text-t3 transition duration-base ease-out focus:border-pri/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/15 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            />
            <input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder={t('settings.confirmPasswordLabel')}
              aria-label={t('settings.confirmPasswordLabel')}
              className="h-11 w-full rounded-btn border border-brd bg-card px-3 text-[13px] text-ink placeholder:text-t3 transition duration-base ease-out focus:border-pri/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/15 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            />
            {error && <p role="alert" className="text-[13px] text-catFail">{error}</p>}
            <Button
              variant="primary"
              size="lg"
              className="w-full"
              disabled={busy}
              onClick={() => void onSubmit()}
            >
              {busy ? t('settings.upgrading') : t('settings.upgrade')}
            </Button>
          </div>
        </Sheet>
      )}
    </AnimatePresence>
  )
}

type Cover = NonNullable<Settings['profileCover']>
const coverOptions = ['auto', 'sail', 'coast', 'night', 'bloom'] as const
const coverLabels = {
  auto: 'settings.autoCover', sail: 'quote.sail', coast: 'settings.coast', night: 'quote.night', bloom: 'quote.bloom',
} as const

function CoverChooser({ onClose, current }: { onClose: () => void; current: Cover }) {
  const t = useT()
  const setSettings = useUiStore(s => s.setSettings)
  const [selection, setSelection] = useState(current)
  return (
    <Sheet title={t('settings.cover')} onClose={onClose} footer={
      <Button className="w-full" size="lg" onClick={() => { setSettings({ profileCover: selection }); onClose() }}>
        {t('common.save')}
      </Button>
    }>
      <div className="cover-grid">
        {coverOptions.map(cover => (
          <button key={cover} type="button" aria-pressed={cover === selection} onClick={() => setSelection(cover)}>
            <span className="profile-landscape" data-cover={cover} />
            <span>{t(coverLabels[cover])}{selection === cover && <Check size={16} aria-hidden />}</span>
          </button>
        ))}
      </div>
      <p className="pref-caption">{t('settings.coverHint')}</p>
    </Sheet>
  )
}

type Panel = 'profile' | 'nickname' | 'cover' | 'source' | 'quota' | 'plans' | 'bind' | 'password' | 'delete' | 'redeem' | 'logout'

export function AccountSection() {
  const navigate = useNavigate()
  const t = useT()
  const account = useAccountStore(s => s.account)
  const expired = useAccountStore(s => s.sessionExpired)
  const stale = useAccountStore(s => s.sessionStale)
  const quota = useQuotaStore(s => s.quota)
  const source = useUiStore(s => s.settings.keySource ?? 'byok')
  const cover = useUiStore(s => s.settings.profileCover ?? 'auto')
  const notes = useUiStore(s => s.entries.length)
  const drafts = useUiStore(s => s.drafts.length)
  const trash = useUiStore(s => s.trashed.length)
  // Browser Back first dismisses the account panel. The native shell owns its own
  // back-handler stack. Keep drafts, credentials and form contents out of history.
  const location = useLocation()
  const [nativePanel, setNativePanel] = useState<Panel | null>(null)
  const native = Capacitor.isNativePlatform()
  const panel: Panel | null = native ? nativePanel : location.state?.profilePanel ?? null
  const setPanel = (next: Panel | null) => {
    if (native) setNativePanel(next)
    else if (next) {
      navigate(location.pathname + location.search, { replace: !!panel, state: { profilePanel: next } })
    } else if (panel) navigate(-1)
  }
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  useEffect(() => () => { request.current++ }, [])
  if (!account) return null

  const guest = account.type === 'guest'
  const name = account.nickname.trim() || t('settings.avatarFallback')
  const plan = account.plan === 'paid'
    ? t(account.paidPlanId === 'yearly' ? 'settings.planYearly' : 'settings.planMonthly')
    : t('settings.planFree')
  const description = guest ? t('settings.local') : maskEmail(account.email) || plan
  const stats = [
    { name: t('settings.records'), count: notes, to: '/' },
    { name: t('drafts.title'), count: drafts, to: '/drafts' },
    { name: t('trash.title'), count: trash, to: '/trash' },
  ]
  const close = () => setPanel(null)
  const manage = () => setPanel('profile')
  const notify = (message: string) => { close(); setToast({ message, ok: true }) }

  async function pickAvatar(input: HTMLInputElement) {
    const photo = input.files?.[0]
    input.value = ''
    if (!photo) return
    const token = ++request.current
    const revision = getOwnerRevision()
    try {
      const data = await compressAvatar(photo)
      if (request.current === token && getOwnerRevision() === revision) useAccountStore.getState().setAvatar(data)
    } catch {
      if (request.current === token) setToast({ message: t('settings.changePhotoError'), ok: false })
    }
  }

  const avatar = (
    <button type="button" className="portrait-button" aria-label={t('settings.changeAvatar')} onClick={() => file.current?.click()}>
      {account.avatar ? <img alt="" src={account.avatar} /> : <span className="portrait-letter">{Array.from(name)[0]}</span>}
      <span className="portrait-camera"><Camera size={13} aria-hidden /></span>
    </button>
  )

  return (
    <>
      <section aria-label={t('settings.title')} className="profile-book">
        <h1 className="sr-only">{t('settings.title')}</h1>
        <div className="profile-landscape" data-cover={cover}>
          <button type="button" className="cover-trigger" onClick={() => setPanel('cover')} aria-label={t('settings.cover')}>
            <ImageIcon size={17} aria-hidden />
          </button>
        </div>
        <div className="profile-identity">
          {avatar}
          <button className="profile-name" type="button" onClick={() => setPanel('nickname')} aria-label={t('settings.editNickname')}>
            <span><strong>{name}</strong><PenLine size={14} aria-hidden /></span>
            <small>{description}</small>
          </button>
          <button type="button" className="profile-manage" onClick={manage}>
            {t('settings.account')}<ChevronRight size={15} aria-hidden />
          </button>
        </div>
        <div className="profile-shelf">
          {stats.map(stat => (
            <button key={stat.to} type="button" onClick={() => navigate(stat.to)}>
              <strong>{stat.count}</strong><span>{stat.name}</span>
            </button>
          ))}
        </div>
      </section>
      <input ref={file} type="file" accept="image/*" onChange={event => void pickAvatar(event.currentTarget)} hidden />
      {!guest && (expired || stale) && (
        <button className="profile-warning" type="button" onClick={() => navigate('/login')}>
          {t(expired ? 'settings.sessionExpiredRelogin' : 'settings.sessionStaleHint')}<ChevronRight size={16} />
        </button>
      )}

      {panel === 'profile' && (
        <Sheet title={t('settings.account')} onClose={close}>
          <div className="account-summary">
            {avatar}
            <button type="button" className="profile-name" onClick={() => setPanel('nickname')}>
              <span><strong>{name}</strong><PenLine size={15} aria-hidden /></span>
              <small>{guest ? description : plan}</small>
            </button>
          </div>
          <div className="account-controls">
            <SettingsRow icon={<ImageIcon />} label={t('settings.cover')} value={t(coverLabels[cover])} onClick={() => setPanel('cover')} />
            {guest ? (
              <SettingsRow icon={<Cloud />} label={t('settings.upgradeToNetwork')} help={t('settings.onlineNeeded')} onClick={() => setPanel('bind')} />
            ) : (
              <>
                <SettingsRow icon={<Mail />} label={description} help={t('settings.registeredAt', { date: account.createdAt.slice(0, 10) })} />
                <SettingsRow icon={<KeyRound />} label={t('settings.source')}
                  value={t(source === 'builtin' ? 'settings.builtIn' : 'settings.userKeys')} onClick={() => setPanel('source')} />
                {source === 'builtin' && (
                  <SettingsRow icon={<Gauge />} label={t('settings.quotaDetails')}
                    help={expired ? t('settings.sessionExpiredRelogin') : quota ? t('settings.quotaSummary', {
                      llmUsed: quota.llmUsed, llmLimit: quota.llmLimit < 0 ? '∞' : quota.llmLimit,
                      sttUsedSec: quota.sttUsedSec, sttLimitSec: quota.sttLimitSec < 0 ? '∞' : quota.sttLimitSec,
                    }) : t('settings.noQuota')}
                    onClick={() => expired ? navigate('/login') : setPanel('quota')} />
                )}
                <SettingsRow icon={<Crown />} label={t('settings.plans')}
                  value={plan} help={account.plan === 'paid' && account.paidExpiresAt
                    ? t('settings.currentPlanUntil', { plan, date: account.paidExpiresAt.slice(0, 10) }) : undefined}
                  onClick={() => setPanel('plans')} />
                <SettingsRow icon={<Ticket />} label={t('settings.redeemCode')} onClick={() => setPanel('redeem')} />
                <SettingsRow icon={<ShieldCheck />} label={t('settings.changePassword')} onClick={() => setPanel('password')} />
              </>
            )}
            <RowDivider />
            <SettingsRow icon={<LogOut />} label={t('settings.logout')} onClick={() => setPanel('logout')} />
            {!guest && <SettingsRow danger icon={<UserRoundMinus />} label={t('settings.deleteAccount')} onClick={() => setPanel('delete')} />}
          </div>
        </Sheet>
      )}
      {panel === 'logout' && (
        <Sheet title={t('settings.signOutPrompt')} onClose={manage} footer={
          <>
            <Button variant="secondary" size="lg" className="flex-1" onClick={manage}>{t('common.cancel')}</Button>
            <Button size="lg" className="flex-1" onClick={() => { useAccountStore.getState().logout(); navigate('/login', { replace: true }) }}>
              {t('settings.logout')}
            </Button>
          </>
        }>
          <p className="text-[14px] text-t2">{t('settings.signOutDetail')}</p>
        </Sheet>
      )}
      {panel === 'nickname' && <NicknameSheet initial={name} onClose={close} />}
      {panel === 'cover' && <CoverChooser current={cover} onClose={close} />}
      {panel === 'source' && !guest && <KeySourceSheet open onClose={manage} current={source} />}
      {panel === 'quota' && !guest && <QuotaSheet open onClose={manage} />}
      {panel === 'plans' && !guest && <PlansSheet open onClose={manage} />}
      {panel === 'bind' && guest && (
        <BindNetworkSheet open onClose={manage} onSuccess={() => notify(t('settings.upgradedToNetwork'))} />
      )}
      {panel === 'password' && !guest && (
        <ChangePasswordSheet open onClose={manage} onSuccess={() => {
          navigate('/login', { replace: true })
        }} />
      )}
      {panel === 'delete' && !guest && <DeleteAccountSheet open onClose={manage} />}
      {panel === 'redeem' && !guest && (
        <RedeemSheet open onClose={manage} onSuccess={() => {
          const result = useAccountStore.getState().account
          const planName = t(result?.paidPlanId === 'yearly' ? 'settings.planYearly' : 'settings.planMonthly')
          notify(t('settings.redeemSuccess', { plan: planName, date: result?.paidExpiresAt?.slice(0, 10) ?? '' }))
        }} />
      )}
      {toast && <Toast {...toast} onDismiss={() => setToast(null)} />}
    </>
  )
}
