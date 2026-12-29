import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion, useAnimationControls, useReducedMotion } from 'framer-motion'
import { Eye, EyeOff } from 'lucide-react'
import { Button, Spinner, cn } from '@/ui/components'
import { PrintBrand } from '@/ui/screens/onboarding/PrintBrand'
import { useAccountStore } from '@/app/accountStore'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import { localizeError } from '@/app/i18n/errorText'
import { deviceOnboarded } from '@/app/onboardedFlag'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const field = 'h-[clamp(44px,6vh,48px)] w-full scroll-my-4 rounded-btn border border-brd bg-card px-3.5 text-base placeholder:text-[14px] placeholder:text-t2 transition-colors focus:border-pri focus:outline-none focus:ring-2 focus:ring-inset focus:ring-pri/15'

function EyeToggle({ visible, onToggle, label }: { visible: boolean; onToggle: () => void; label: string }) {
  const Icon = visible ? Eye : EyeOff
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={label}
      aria-pressed={visible}
      className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-btn text-t2 active:text-pri"
    >
      <Icon size={18} strokeWidth={1.7} aria-hidden />
    </button>
  )
}

// BareLayout 通过 main 的 padding 消化原生 IME，浏览器则可能只缩小 visualViewport。
// 观察可用内容高度，仅在输入框被遮挡时滚动，并尽量留出下一行操作的位置。
function useLoginViewport() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current
    const main = root?.closest('main')
    if (!root || !main) return

    const viewport = window.visualViewport
    const reveal = () => {
      const input = document.activeElement
      if (!(input instanceof HTMLInputElement) || !root.contains(input)) return
      const rect = main.getBoundingClientRect()
      const top = Math.max(rect.top, viewport?.offsetTop ?? 0)
      const bottom = Math.min(
        rect.bottom - parseFloat(getComputedStyle(main).paddingBottom),
        viewport ? viewport.offsetTop + viewport.height : window.innerHeight,
      )
      const fieldRect = input.getBoundingClientRect()
      if (fieldRect.bottom > bottom) {
        const space = Math.min(72, Math.max(0, bottom - top - fieldRect.height))
        main.scrollTop += fieldRect.bottom - bottom + space
      } else if (fieldRect.top < top) {
        main.scrollTop += fieldRect.top - top - 12
      }
    }
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reveal) : null
    observer?.observe(main)
    root.addEventListener('focusin', reveal)
    viewport?.addEventListener('resize', reveal)
    return () => {
      observer?.disconnect()
      root.removeEventListener('focusin', reveal)
      viewport?.removeEventListener('resize', reveal)
    }
  }, [])
  return ref
}

export default function Login() {
  const navigate = useNavigate()
  const t = useT()
  const viewportRef = useLoginViewport()
  const [nickname, setNickname] = useState('')
  const [mode, setMode] = useState<'register' | 'login'>('register')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  // 密码可见性（密码框/确认框各自独立切换）
  const [showPw, setShowPw] = useState(false)
  const [showConfirmPw, setShowConfirmPw] = useState(false)
  // Batch 7（调研 #13）：提交失败整卡抖动（macOS 登录窗同律）——controls 驱动不重挂载、不丢焦点。
  const shake = useAnimationControls()
  const reduce = useReducedMotion()

  // 两种语言都在最后一个逗号后折行，短句留在灯塔左侧的天空。
  const subtitle = t('login.subtitle')
  const split = Math.max(subtitle.lastIndexOf('，'), subtitle.lastIndexOf(',')) + 1

  const onGuestStart = () => {
    useAccountStore.getState().registerGuest(nickname)
    // 新流程下 onboarding 已在 login 前完成（设备级 flag 已设）→ 直接进 home。
    // flag 未设时回落 /onboarding（安全降级，旧设备首次直接进 login 的情形）。
    navigate(deviceOnboarded.get() ? '/' : '/onboarding')
  }

  const fail = (msg: string) => {
    setError(msg)
    if (!reduce) void shake.start({ x: [0, -9, 9, -6, 6, -3, 3, 0], transition: { duration: 0.4, ease: 'easeInOut' } })
  }

  async function onNetworkSubmit() {
    setError(null)
    if (!EMAIL_RE.test(email)) { fail(t('login.errorEmail')); return }
    if (password.length < 8) { fail(t('login.errorPasswordShort')); return }
    if (mode === 'register' && password !== confirmPassword) { fail(t('login.errorPasswordMismatch')); return }
    setLoading(true)
    try {
      if (mode === 'register') await useAccountStore.getState().register(email, password)
      else await useAccountStore.getState().login(email, password)
      const onboarded = useUiStore.getState().settings.onboarded || deviceOnboarded.get()
      navigate(onboarded ? '/' : '/onboarding')
    } catch (e) {
      // startsWith('AUTH_409') 是控制流分支（翻到登录 tab），用原 e.message；
      // 其余展示层走 localizeError（AUTH_* 已有中英映射，未知码回落原文）。
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.startsWith('AUTH_409')) { fail(t('login.errorAuth409Hint')); setMode('login') }
      else fail(localizeError(e))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div ref={viewportRef} className="mx-auto flex min-h-full max-w-[480px] flex-col px-4 pb-4 pt-2 text-ink">
      <section className="overflow-hidden rounded-card bg-card">
        {/* 日间保留右侧灯塔，深色取夜景下方灯火。 */}
        <header className="flex aspect-[8/3] min-h-[112px] w-full flex-col gap-1.5 bg-[url('/print/coast.webp')] bg-cover bg-[position:48%_center] px-[6%] pt-[4.5%] dark:bg-[url('/print/night.webp')] dark:bg-[position:center_85%]">
          <PrintBrand glyph={t('login.brandGlyph')} compact />
          <p className="max-w-[63%] text-[clamp(12px,3.35vw,15px)] leading-normal">
            {subtitle.slice(0, split)}
            <span className="block">{subtitle.slice(split)}</span>
          </p>
        </header>
        <div className="rounded-b-card border-x border-b border-brd p-[clamp(14px,4.5vw,20px)]">
          <h2 className="font-print text-[22px] leading-snug">{t('login.guestTitle')}</h2>
          <p className="mt-1 text-balance text-[13px] leading-relaxed text-t2">{t('login.guestHint')}</p>
          <input
            type="text"
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            placeholder={t('login.nicknamePlaceholder')}
            aria-label={t('login.aria.nickname')}
            className={cn(field, 'mt-3 bg-page')}
          />
          <Button
            variant="primary"
            size="lg"
            className="mt-3 h-[clamp(44px,6vh,48px)] w-full text-[16px] font-semibold !shadow-none focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-pri"
            onClick={onGuestStart}
          >
            {t('login.guestCta')}
          </Button>
        </div>
      </section>

      {/* 网络账号保持展开，提交失败时仅抖动该区域。 */}
      <motion.div className="mt-3" animate={shake}>
        <div className="mb-3 grid grid-cols-2 border-b border-brd">
          {(['register', 'login'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              aria-pressed={mode === tab}
              onClick={() => { setMode(tab); setError(null) }}
              className="-mb-px h-11 border-b-2 border-transparent text-[15px] text-t2 aria-pressed:border-pri aria-pressed:font-semibold aria-pressed:text-pri"
            >
              {tab === 'register' ? t('login.tabRegister') : t('login.tabLogin')}
            </button>
          ))}
        </div>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t('login.emailPlaceholder')}
          aria-label={t('login.aria.email')}
          aria-invalid={!!error}
          className={field}
        />
        <div className="relative mt-2">
          <input
            type={showPw ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('login.passwordPlaceholder')}
            aria-label={t('login.aria.password')}
            aria-invalid={!!error}
            className={cn(field, 'pr-12')}
          />
          <EyeToggle visible={showPw} onToggle={() => setShowPw(v => !v)} label={showPw ? t('login.aria.hidePassword') : t('login.aria.showPassword')} />
        </div>
        <AnimatePresence initial={false}>
          {mode === 'register' && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: reduce ? 0 : 0.2, ease: 'easeOut' }}
              className="overflow-hidden"
            >
              <div className="relative mt-2">
                <input
                  type={showConfirmPw ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t('login.confirmPasswordPlaceholder')}
                  aria-label={t('login.aria.confirmPassword')}
                  className={cn(field, 'pr-12')}
                />
                <EyeToggle visible={showConfirmPw} onToggle={() => setShowConfirmPw(v => !v)} label={showConfirmPw ? t('login.aria.hidePassword') : t('login.aria.showPassword')} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {error && (
            <motion.p
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.12 } }}
              transition={{ duration: reduce ? 0 : 0.18, ease: 'easeOut' }}
              className="mt-2 text-[13px] text-catFail dark:text-red-300"
              role="alert"
            >
              {error}
            </motion.p>
          )}
        </AnimatePresence>
        <Button
          variant="secondary"
          size="lg"
          className="mt-3 h-[clamp(44px,6vh,48px)] w-full border-pri/40 text-[15px] font-semibold text-pri shadow-none"
          onClick={onNetworkSubmit}
          disabled={loading}
        >
          {loading ? <Spinner size={16} /> : mode === 'register' ? t('login.tabRegister') : t('login.tabLogin')}
        </Button>
      </motion.div>

      <footer className="mt-auto pt-5 text-t2">
        <p className="text-balance text-center text-[12px]">{t('login.footerNote')}</p>
        <p className="mt-3 text-balance text-center text-[11px] leading-4">{t('login.disclaimer')}</p>
      </footer>
    </div>
  )
}
