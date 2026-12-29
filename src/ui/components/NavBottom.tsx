import { NavLink } from 'react-router-dom'
import { Bell, LayoutGrid, ListTree, NotebookPen, Settings } from 'lucide-react'
import { motion } from 'framer-motion'
import { useT } from '@/app/i18n/useT'
import type { I18nKey } from '@/app/i18n'
import { cn } from './cn'

const TABS = [
  { to: '/', key: 'nav.home' as const, Icon: ListTree, end: true },
  { to: '/categories', key: 'nav.categories' as const, Icon: LayoutGrid, end: false },
  { to: '/summary', key: 'nav.summary' as const, Icon: NotebookPen, end: false },
  { to: '/reminders', key: 'nav.reminders' as const, Icon: Bell, end: false },
  { to: '/settings', key: 'nav.settings' as const, Icon: Settings, end: false },
]

export function NavBottom() {
  const t = useT()
  return (
    <nav
      className="absolute inset-x-0 bottom-0 z-20 border-t border-brd/65 bg-card/88 shadow-[0_-6px_20px_-8px_rgb(var(--aji-shadow)/0.07)] backdrop-blur-xl"
      style={{
        // D1: 底部系统导航栏（gesture/三键）安全区适配。
        // Android WebView 不支持 env(safe-area-inset-*)，--safe-bottom 由 MainActivity 原生注入；
        // 收紧导航栏高度为 58px，为正文留出更多阅读空间。
        height: 'calc(58px + var(--safe-bottom, 0px))',
        paddingBottom: 'var(--safe-bottom, 0px)',
      }}
    >
      <div className="grid h-[58px] grid-cols-5 items-center">
        {TABS.map(({ to, key, Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className="group flex flex-col items-center justify-center gap-[2px] rounded-btn py-1 outline-none focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card"
          >
            {({ isActive }) => (
              <>
                <span
                  className={cn(
                    'relative flex h-7 w-12 items-center justify-center rounded-full transition-colors duration-slow ease-out',
                    !isActive && 'group-active:bg-page',
                  )}
                >
                  {/* 共享指示器：layoutId 跨 tab 滑动（M3 active-indicator）。reduced-motion
                      由根部 MotionConfig reducedMotion="user" 自动降级为瞬切。 */}
                  {isActive && (
                    <motion.span
                      layoutId="nav-active-pill"
                      className="absolute inset-0 rounded-full bg-priS shadow-sm"
                      transition={{ type: 'spring', stiffness: 500, damping: 40 }}
                    />
                  )}
                  <Icon
                    size={19}
                    strokeWidth={isActive ? 2.15 : 1.85}
                    className={cn(
                      'relative transition-all duration-slow ease-out',
                      isActive ? 'scale-105 text-pri' : 'text-t3 group-active:text-t2',
                    )}
                  />
                </span>
                <span
                  className={cn(
                    'text-[10px] leading-tight transition-colors duration-base ease-out',
                    isActive ? 'font-semibold text-pri' : 'font-medium text-t3',
                  )}
                >
                  {t(key as I18nKey)}
                </span>
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  )
}
