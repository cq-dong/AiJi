import { DEFAULT_AI_MODEL, DEFAULT_AI_URL } from '@/domain/aiModel'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronLeft, Mic, ShieldCheck, Sparkles } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Button } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { importSampleData } from '@/adapters/dexieStorage'
import { useT } from '@/app/i18n/useT'
import { detectLang } from '@/app/currentLang'
import { deviceOnboarded } from '@/app/onboardedFlag'
import { FeatureSlide } from './slides'
import { PrintBrand } from './PrintBrand'

// Batch 9（2026-07-24）：营销轮播重做——原「欢迎+3 行特性」太单薄，用户看不懂 App 干嘛。
// 现 5 步：欢迎(定位+mini 特性) → 捕捉 → AI 整理 → 找回/提醒（各带产品 mock 插画）→
// 快速设置(BYOK+权限+示例数据合并)。步间方向感知滑切；「跳过」直达设置步（全部可选配置）。

const STEP_COUNT = 5
const STEP_SETUP = STEP_COUNT - 1

const stepVariants = {
  enter: (dir: number) => ({ opacity: 0, x: dir * 48 }),
  center: { opacity: 1, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: dir * -48 }),
}

// 中文在破折号后另起一行，避免「理」单字成行。英文按实际可用宽度换行。
function WelcomeSub({ text }: { text: string }) {
  const sep = '——'
  const idx = text.indexOf(sep)
  if (idx < 1) return <>{text}</>
  return (
    <>
      {text.slice(0, idx + sep.length)}
      <span className="block">{text.slice(idx + sep.length)}</span>
    </>
  )
}

export default function Onboarding() {
  const navigate = useNavigate()
  const reduce = useReducedMotion()
  const t = useT()
  const lang = useUiStore((s) => s.settings.language) ?? detectLang()
  const [step, setStep] = useState(0)
  const [dir, setDir] = useState(1)
  const [apiKey, setApiKey] = useState('')
  const [permGranted, setPermGranted] = useState(false)
  const [permDenied, setPermDenied] = useState(false)
  // D9: 首启引导是否导入示例数据。导入后 rehydrate 让首页直接加载。
  const [sampleImported, setSampleImported] = useState(false)
  const [importing, setImporting] = useState(false)

  // 首启语言选择：点击即写 settings.language，store 同步 currentLang + useT 重渲。
  const setLang = (next: 'zh' | 'en') => useUiStore.getState().setSettings({ language: next })

  // 欢迎页 mini 特性（icon + 短语，随语言切换）。
  const MINI_FEATURES = [
    { icon: Mic, label: t('onboarding.feature.multimodal') },
    { icon: Sparkles, label: t('onboarding.feature.autocategorize') },
    { icon: ShieldCheck, label: t('onboarding.feature.localfirst') },
  ]

  const goTo = (next: number) => {
    if (next === step || next < 0 || next >= STEP_COUNT) return
    setDir(next > step ? 1 : -1)
    setStep(next)
  }

  // 请求麦克风+摄像头授权。只需拿到授权标记，不持有 stream：成功后立即释放 tracks。
  const requestPermission = async () => {
    setPermDenied(false)
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermGranted(false)
      setPermDenied(true)
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
      stream.getTracks().forEach((track) => track.stop())
      setPermGranted(true)
    } catch {
      setPermGranted(false)
      setPermDenied(true)
    }
  }

  // D9: 导入示例数据（12 条原型记录）。写入 Dexie 后标记已导入，onStart 时 rehydrate。
  const handleImportSample = async () => {
    if (sampleImported || importing) return
    setImporting(true)
    try {
      await importSampleData()
      setSampleImported(true)
    } catch (e) {
      console.error('[onboarding] importSampleData failed', e)
    } finally {
      setImporting(false)
    }
  }

  const onStart = async () => {
    // A2: 标记已 onboarding —— 之后再开不再重定向到这里（router OnboardingGate 据此放行）。
    // 双写：settings.onboarded（per-owner）+ 设备级 deviceOnboarded（防游客/新账号 rehydrate
    // 重置 per-owner 标志后重复弹引导）。
    useUiStore.getState().setSettings({ onboarded: true })
    deviceOnboarded.set()
    const key = apiKey.trim()
    if (key) {
      useUiStore.getState().setLlmConfig(
        DEFAULT_AI_URL,
        DEFAULT_AI_MODEL,
        key,
      )
    }
    // D9: 若导入了示例数据，rehydrate 让首页加载刚写入的条目。
    if (sampleImported) {
      await useUiStore.getState().rehydrate()
    }
    navigate('/')
  }

  const isLast = step === STEP_SETUP

  return (
    <div className="mx-auto flex min-h-full max-w-[480px] flex-col overflow-x-clip px-4 pb-3 text-ink">
      <div className="flex min-h-11 items-center justify-between pb-1 text-[14px] text-t2">
        {step === 0 ? (
          <div role="group" className="-ml-2 flex items-center">
            <button
              type="button"
              onClick={() => setLang('zh')}
              aria-pressed={lang === 'zh'}
              className="h-11 min-w-11 px-2 aria-pressed:font-semibold aria-pressed:text-pri"
            >
              {t('onboarding.lang.zh')}
            </button>
            <span aria-hidden className="h-3 w-px bg-t3/40" />
            <button
              type="button"
              onClick={() => setLang('en')}
              aria-pressed={lang === 'en'}
              className="h-11 px-3 aria-pressed:font-semibold aria-pressed:text-pri"
            >
              {t('onboarding.lang.en')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => goTo(step - 1)}
            className="-ml-1 flex h-11 items-center gap-1 pr-3 active:text-pri"
          >
            <ChevronLeft size={18} aria-hidden />
            {t('onboarding.step.back')}
          </button>
        )}
        {!isLast && (
          <button
            type="button"
            onClick={() => goTo(STEP_SETUP)}
            className="-mr-2 h-11 min-w-11 px-2 active:text-pri"
          >
            {t('onboarding.step.skip')}
          </button>
        )}
      </div>

      <div className="flex flex-auto flex-col">
        <AnimatePresence mode="wait" custom={dir} initial={false}>
          <motion.div
            key={step}
            custom={dir}
            variants={stepVariants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={{ duration: reduce ? 0 : 0.24, ease: 'easeOut' }}
            className="flex flex-auto flex-col"
          >
            {step === 0 && (
              <>
                {/* 书名排在天空留白区，下方为海平线和帆船留出画幅。 */}
                <div className="my-auto flex max-h-[min(124vw,540px)] flex-auto flex-col justify-center rounded-card bg-card bg-[url('/print/sail.webp')] bg-cover bg-bottom bg-no-repeat px-[7%] pb-[41%] pt-4 dark:bg-[url('/print/night.webp')] dark:bg-[position:center_35%]">
                  <PrintBrand glyph={t('onboarding.brandMark')} />
                  <p className="font-print mt-[clamp(16px,3vh,32px)] text-balance text-[clamp(20px,6.15vw,28px)] leading-snug">
                    {t('onboarding.tagline')}
                  </p>
                  <p className="mt-2 text-balance text-[clamp(13px,3.6vw,16px)] leading-relaxed text-t2">
                    <WelcomeSub text={t('onboarding.welcomeSub')} />
                  </p>
                </div>
                <ul className={`grid gap-1 pt-[clamp(14px,2.8vh,28px)] text-center text-[clamp(12px,3.4vw,14px)] font-medium ${
                  lang === 'zh' ? 'grid-cols-[0.88fr_1fr_1.12fr]' : 'grid-cols-[1fr_1.2fr_0.85fr]'
                }`}>
                  {MINI_FEATURES.map((f) => (
                    <li key={f.label} className="flex flex-col items-center gap-2 text-balance">
                      <f.icon size={23} strokeWidth={1.7} className="text-pri" aria-hidden />
                      {f.label}
                    </li>
                  ))}
                </ul>
              </>
            )}

            {step === 1 && (
              <FeatureSlide
                kind="capture"
                title={t('onboarding.slide.capture.title')}
                desc={t('onboarding.slide.capture.desc')}
              />
            )}
            {step === 2 && (
              <FeatureSlide
                kind="organize"
                title={t('onboarding.slide.organize.title')}
                desc={t('onboarding.slide.organize.desc')}
              />
            )}
            {step === 3 && (
              <FeatureSlide
                kind="recall"
                title={t('onboarding.slide.recall.title')}
                desc={t('onboarding.slide.recall.desc')}
              />
            )}

            {step === STEP_SETUP && (
              <div className="py-4">
                <label htmlFor="onboarding-key" className="font-print text-[22px]">
                  {t('onboarding.byok.label')}
                </label>
                <input
                  id="onboarding-key"
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={t('onboarding.byok.placeholder')}
                  className="mt-3 h-12 w-full scroll-my-4 rounded-btn border border-brd bg-card px-3 text-base placeholder:text-[13px] placeholder:text-t2 focus:border-pri focus:outline-none focus:ring-2 focus:ring-pri/15"
                />
                <p className="mb-6 mt-2 text-[13px] leading-relaxed text-t2">{t('onboarding.byok.hint')}</p>

                <div className="flex items-center justify-between gap-3 border-y border-brd py-5">
                  <div>
                    <p className="text-[15px] font-medium">{t('onboarding.permission.title')}</p>
                    <p className="mt-1 text-[13px] text-t2">{t('onboarding.permission.desc')}</p>
                    {permDenied && (
                      <p className="mt-1 text-[12px] leading-relaxed text-catFail" role="alert">
                        {t('onboarding.permission.denied')}
                      </p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant={permGranted ? 'ghost' : 'secondary'}
                    className="h-auto min-h-11 max-w-[42%] shrink-0 px-3 py-2 text-[13px] text-pri shadow-none"
                    onClick={requestPermission}
                  >
                    {permGranted ? t('onboarding.permission.granted') : t('onboarding.permission.request')}
                  </Button>
                </div>

                <div className="flex items-center justify-between gap-3 border-b border-brd py-5">
                  <div>
                    <p className="text-[15px] font-medium">{t('onboarding.sample.title')}</p>
                    <p className="mt-1 text-[13px] text-t2">{t('onboarding.sample.desc')}</p>
                  </div>
                  <Button
                    size="sm"
                    variant={sampleImported ? 'ghost' : 'secondary'}
                    className="h-auto min-h-11 min-w-[78px] shrink-0 px-3 py-2 text-[13px] text-pri shadow-none"
                    disabled={importing}
                    onClick={() => void handleImportSample()}
                  >
                    {importing
                      ? t('onboarding.sample.importing')
                      : sampleImported
                        ? t('onboarding.sample.imported')
                        : t('onboarding.sample.import')}
                  </Button>
                </div>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="flex items-center justify-center">
        {Array.from({ length: STEP_COUNT }, (_, i) => (
          <button
            key={i}
            type="button"
            onClick={() => goTo(i)}
            aria-label={t('onboarding.aria.stepDot', { n: i + 1 })}
            aria-current={i === step ? 'step' : undefined}
            className="grid h-[clamp(36px,5.3vh,44px)] w-7 place-items-center"
          >
            <span className={`h-1.5 rounded-full transition-all duration-base ${
              i === step ? 'w-5 bg-pri' : 'w-1.5 bg-t3/40'
            }`} />
          </button>
        ))}
      </div>
      <Button
        variant="primary"
        size="lg"
        className="h-12 w-full shrink-0 text-[16px] font-semibold !shadow-none focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-pri"
        onClick={() => (isLast ? void onStart() : goTo(step + 1))}
      >
        {isLast ? t('onboarding.start') : t('onboarding.step.next')}
      </Button>
      {step === 0 && (
        <p className="mt-2 text-balance text-center text-[11px] leading-4 text-t2">
          {t('onboarding.disclaimer')}
        </p>
      )}
    </div>
  )
}
