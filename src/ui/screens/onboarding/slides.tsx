// 每步以一张图文笔记演示相应功能。减少动态效果时保持最终状态。
import type { ReactNode } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import { Bell, Camera, Keyboard, Mic, Search, Sparkles } from 'lucide-react'
import { useT } from '@/app/i18n/useT'

function NoteLines() {
  return (
    <div className="space-y-2" aria-hidden>
      <div className="h-1.5 w-5/6 rounded-sm bg-brd" />
      <div className="h-1.5 w-3/5 rounded-sm bg-brd" />
    </div>
  )
}

function FloatIcon({ delay, children }: { delay: number; children: ReactNode }) {
  const reduce = useReducedMotion()
  return (
    <motion.span
      aria-hidden
      animate={reduce ? undefined : { y: [0, -4, 0] }}
      transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut', delay }}
    >
      {children}
    </motion.span>
  )
}

function CaptureIllustration() {
  const t = useT()
  const reduce = useReducedMotion()
  const bars = [10, 18, 26, 16, 30, 22, 12, 24, 16, 28, 14, 20]
  return (
    <>
      <div className="flex items-center gap-4 text-pri">
        <Mic size={22} aria-hidden />
        <div className="flex h-8 flex-1 items-center justify-between" aria-hidden>
          {bars.map((h, i) => (
            <motion.span
              key={i}
              className="w-[3px] rounded-full bg-pri"
              style={{ height: h }}
              animate={reduce ? undefined : { scaleY: [0.45, 1, 0.45] }}
              transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut', delay: i * 0.09 }}
            />
          ))}
        </div>
        <FloatIcon delay={0.3}><Camera size={19} /></FloatIcon>
        <FloatIcon delay={1.1}><Keyboard size={19} /></FloatIcon>
      </div>
      <p className="flex items-center gap-2 text-pri">
        <Sparkles size={15} aria-hidden />
        {t('onboarding.mock.transcribing')}
      </p>
      <NoteLines />
    </>
  )
}

function OrganizeIllustration() {
  const t = useT()
  const reduce = useReducedMotion()
  const pop = (i: number) => reduce ? {} : {
    initial: { opacity: 0, scale: 0.8, y: 6 },
    animate: { opacity: 1, scale: 1, y: 0 },
    transition: { delay: 0.35 + i * 0.16, duration: 0.3, ease: 'easeOut' as const },
  }
  return (
    <>
      <NoteLines />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-pri">
        <motion.span {...pop(0)}>{t('onboarding.mock.catIdea')}</motion.span>
        <motion.span {...pop(1)}>{t('onboarding.mock.catProject')}</motion.span>
        <motion.span {...pop(2)} className="text-t2">{t('onboarding.mock.tags')}</motion.span>
      </div>
      <motion.div {...pop(3)} className="flex items-center gap-2 border-t border-brd pt-3 text-pri">
        <Sparkles size={15} aria-hidden />
        {t('onboarding.mock.summary')}
        <span className="h-1.5 flex-1 rounded-sm bg-pri/20" aria-hidden />
      </motion.div>
    </>
  )
}

function RecallIllustration() {
  const t = useT()
  const reduce = useReducedMotion()
  return (
    <>
      <div className="flex items-center gap-2 border-b border-brd pb-3 text-t2">
        <Search size={16} className="text-pri" aria-hidden />
        {t('onboarding.mock.searchPh')}
        <motion.span
          aria-hidden
          className="h-4 w-[1.5px] bg-pri"
          animate={reduce ? undefined : { opacity: [1, 0, 1] }}
          transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
        />
      </div>
      <motion.div
        initial={reduce ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.3, duration: 0.3, ease: 'easeOut' }}
      >
        <NoteLines />
      </motion.div>
      <motion.div
        initial={reduce ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.5, duration: 0.3, ease: 'easeOut' }}
        className="flex items-center gap-2"
      >
        <motion.span
          aria-hidden
          className="text-pri"
          animate={reduce ? undefined : { rotate: [0, -12, 10, -6, 0] }}
          transition={{ duration: 1.6, repeat: Infinity, repeatDelay: 1.2, ease: 'easeInOut' }}
        >
          <Bell size={16} />
        </motion.span>
        <span className="flex-1 text-balance">{t('onboarding.mock.todo')}</span>
        <span className="text-[12px] text-pri">{t('onboarding.mock.reminderSet')}</span>
      </motion.div>
    </>
  )
}

const scenes = {
  capture: "bg-[url('/print/sail.webp')] bg-[position:center_94%]",
  organize: "bg-[url('/print/coast.webp')] bg-[position:78%_center] dark:brightness-75",
  recall: "bg-[url('/print/night.webp')] bg-[position:center_88%]",
}

export function FeatureSlide({ kind, title, desc }: {
  kind: keyof typeof scenes
  title: string
  desc: string
}) {
  return (
    <div className="mx-auto flex w-full max-w-[360px] flex-auto flex-col justify-center py-5">
      <div className="overflow-hidden rounded-card bg-card">
        <div aria-hidden className={`aspect-[5/2] bg-cover bg-no-repeat ${scenes[kind]}`} />
        <div className="flex min-h-[148px] flex-col justify-center gap-4 rounded-b-card border-x border-b border-brd p-5 text-[13px] font-medium">
          {kind === 'capture' && <CaptureIllustration />}
          {kind === 'organize' && <OrganizeIllustration />}
          {kind === 'recall' && <RecallIllustration />}
        </div>
      </div>
      <h2 className="font-print mt-[clamp(24px,4vh,40px)] text-balance text-[clamp(23px,7vw,28px)] leading-snug">{title}</h2>
      <p className="mt-3 text-pretty text-[15px] leading-relaxed text-t2">{desc}</p>
    </div>
  )
}
