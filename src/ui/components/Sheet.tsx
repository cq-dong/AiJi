import { useId, type ReactNode } from 'react'
import { motion, useDragControls, useMotionValue, animate, useReducedMotion, type PanInfo } from 'framer-motion'
import { X } from 'lucide-react'
import { useT } from '@/app/i18n/useT'
import { useBackDismiss } from './useBackDismiss'
import { useDialogFocus } from './useDialogFocus'

// 底部 sheet：编辑 AI 面板 / 手动编辑 parts 共用。fixed 覆盖整视口（含 statusbar，
// iOS sheet 惯例），backdrop 点击 = 关闭 + 毛玻璃虚化背景。内容超高可滚。
// framer-motion：进场 spring 上滑、面板可下拉关闭（过阈值/快速下甩触发）、回弹。
// 退出动画：root 是 motion.div（exit 淡出）+ 面板 exit 下滑——需调用方用
// AnimatePresence 包裹条件渲染（退出完才卸载）。保留可见 Close 按钮（NN/g bottom-sheet 红线）。
const DISMISS_Y = 90
const DISMISS_VELOCITY = 600

export function Sheet({
  title,
  onClose,
  children,
  footer,
  dismissible = true,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  dismissible?: boolean
}) {
  const t = useT()
  const reduce = useReducedMotion()
  const y = useMotionValue(0)
  const drag = useDragControls()
  const titleId = useId()

  // AnimatePresence owns the exit animation. Do not move the panel offscreen
  // before the parent accepts dismissal (a save can be in progress).
  const dismiss = () => {
    if (!dismissible) return false
    onClose()
  }

  // A1 ②：硬件返回键 = 收起 sheet（沿既有 dismiss 路径：下拉动画 + onClose 回调）。
  // 每个 Sheet 实例各注册一份——多开时栈顶=最后挂载的，天然 LIFO 序。
  // D1 收尾波：内联 latest-ref 模式抽成 useBackDismiss（行为零变化）。
  useBackDismiss(dismiss)
  const dialog = useDialogFocus(dismiss)

  const handleDragEnd = (_: unknown, info: PanInfo) => {
    if (dismissible && (info.offset.y > DISMISS_Y || info.velocity.y > DISMISS_VELOCITY)) dismiss()
    else animate(y, 0, reduce ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 42 })
  }

  return (
    <motion.div
      ref={dialog}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      // root exit 只做整体淡出（面板自身 exit 下滑同时进行）；
      // AnimatePresence 等所有 exit 完成后才卸载。initial={false} 防双重入场。
      initial={false}
      exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.22 } }}
    >
      <motion.button
        type="button"
        aria-label={t('common.close')}
        tabIndex={-1}
        onClick={dismiss}
        disabled={!dismissible}
        className="absolute inset-0 bg-black/45 backdrop-blur-[2px]"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: reduce ? 0 : 0.18 }}
      />
      <motion.div
        // A1 ①：面板底部 padding 从 pb-4 硬编码改为 max(16px, --safe-bottom, --safe-ime)——
        // 软键盘顶起时面板底部输入面（ReminderCreator / CategoryEditSheet / feedback 等含
        // 输入的 sheet）不被遮。--safe-ime 由 MainActivity 注入（键盘收起时报 0 天然回落），
        // web 端缺省 0 → 零行为变化。
        className="relative flex max-h-[88vh] flex-col rounded-t-[32px] border-t border-white/10 bg-card pt-2 shadow-sheet"
        style={{ y, paddingBottom: 'max(16px, var(--safe-bottom, 0px), var(--safe-ime, 0px))' }}
        initial={{ y: '100%' }}
        animate={{ y: 0 }}
        exit={{ y: '100%', transition: reduce ? { duration: 0 } : { type: 'tween', duration: 0.24, ease: [0.32, 0.72, 0, 1] } }}
        transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 380, damping: 38 }}
        drag={dismissible ? 'y' : false}
        dragListener={false}
        dragControls={drag}
        dragDirectionLock
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.5 }}
        dragMomentum={false}
        onDragEnd={handleDragEnd}
      >
        {/* An automatic drag listener stops the entrance spring on any tap,
            leaving form controls below the viewport. Drag only by the header. */}
        <div className="touch-none" onPointerDown={event => {
          if (!dismissible || y.isAnimating() || (event.target as HTMLElement).closest('button')) return
          drag.start(event)
        }}>
          <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-t3/40" />
          <div className="flex items-center justify-between px-4 pb-2">
            <h2 id={titleId} className="text-[17px] font-bold text-ink">{title}</h2>
            <button
              type="button"
              onClick={dismiss}
              disabled={!dismissible}
              aria-label={t('common.close')}
              className="-mr-1 flex size-11 items-center justify-center rounded-full bg-page text-t2 transition duration-base ease-out hover:bg-brd active:scale-[0.97] cursor-pointer focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
            >
              <X size={17} strokeWidth={2.2} />
            </button>
          </div>
        </div>
        <div className="flex flex-col gap-3 overflow-y-auto px-4 pb-2">{children}</div>
        {footer && <div className="flex items-center gap-2 px-4 pt-1">{footer}</div>}
      </motion.div>
    </motion.div>
  )
}
