import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Check, CircleAlert, KeyRound } from 'lucide-react'
import { Button, Sheet } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import './modelSheets.css'

// 复用模型设置的面板尺寸和安全区计算。浏览器可能只缩小 visualViewport，
// 由 CSS 对可视视口遮挡量与原生 --safe-ime 取最大值，避免重复抬高底栏。
export function SettingsSheetFrame({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const frame = ref.current
    const viewport = window.visualViewport
    if (!frame || !viewport) return
    const resize = () => {
      const bottom = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)
      frame.style.setProperty('--model-top', `${viewport.offsetTop}px`)
      frame.style.setProperty('--model-bottom', `${bottom}px`)
    }
    resize()
    viewport.addEventListener('resize', resize)
    viewport.addEventListener('scroll', resize)
    window.addEventListener('resize', resize)
    return () => {
      viewport.removeEventListener('resize', resize)
      viewport.removeEventListener('scroll', resize)
      window.removeEventListener('resize', resize)
    }
  }, [])

  return (
    <div ref={ref} className="model-sheet contents [&_h2]:[font-family:var(--paper-type,serif)] [&_h2]:font-[550] [&_h2]:text-pri">
      {children}
    </div>
  )
}

export function SearchSheet({ onClose }: { onClose: () => void }) {
  const t = useT()
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const hasKey = useUiStore((s) => s.settings.searchKeyRef === 'search:key')
  const setSearchConfig = useUiStore((s) => s.setSearchConfig)
  const [key, setKey] = useState('')
  // 与模型设置相同，空串保存会清除已存的 Key，取消才会保留原值。
  const clearsKey = hasKey && !key.trim()

  // 软键盘和底部清除提示都会改变滚动区高度。
  useEffect(() => {
    const input = field.current
    const scroller = input?.closest('.overflow-y-auto')
    if (!input || !scroller || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (document.activeElement !== input) return
      const bounds = scroller.getBoundingClientRect()
      const rect = input.getBoundingClientRect()
      if (rect.bottom > bounds.bottom) scroller.scrollTop += rect.bottom - bounds.bottom + 8
      else if (rect.top < bounds.top) scroller.scrollTop -= bounds.top - rect.top + 8
    })
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [])

  return (
    <SettingsSheetFrame>
      <Sheet
        title={t('settings.searchTitle')}
        onClose={onClose}
        footer={
          <div className="grid w-full grid-cols-[2fr_3fr] gap-x-3 gap-y-2 border-t border-brd pt-3">
            {clearsKey && (
              <p id={`${id}-clear`} role="alert" className="col-span-2 flex gap-1.5 text-[13px] leading-5 text-amber-800 dark:text-amber-300">
                <CircleAlert aria-hidden size={15} className="mt-0.5 shrink-0" />
                {t('settings.model.clearOnSave')}
              </p>
            )}
            <Button type="button" variant="secondary" size="lg" className="px-2" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              size="lg"
              className="px-2"
              onClick={() => {
                setSearchConfig(key.trim())
                onClose()
              }}
            >
              {t('common.save')}
            </Button>
          </div>
        }
      >
        <p className="border-l-2 border-pri/40 pl-3 text-[14px] leading-relaxed text-t2">{t('settings.searchHelp')}</p>
        <div className="min-w-0 space-y-2 py-1 text-[13px] leading-5 text-t2 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <label htmlFor={id} className="text-[14px] font-semibold text-ink">{t('settings.searchKeyLabel')}</label>
            {hasKey && (
              <span className="inline-flex items-center gap-1 text-pri">
                <Check aria-hidden size={15} />{t('settings.keyConfigured')}
              </span>
            )}
          </div>
          <div className="relative">
            <KeyRound aria-hidden size={17} className="model-field-icon left-3" />
            <input
              ref={field}
              id={id}
              type="password"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-describedby={clearsKey ? `${id}-clear ${id}-help` : `${id}-help`}
              className="model-control"
              value={key}
              onPointerDownCapture={(e) => e.stopPropagation()}
              onChange={(e) => setKey(e.target.value)}
              placeholder={hasKey ? '••••••' : t('settings.searchKeyPlaceholder')}
            />
          </div>
          <p id={`${id}-help`}>{t('settings.searchKeyHelp')}</p>
        </div>
      </Sheet>
    </SettingsSheetFrame>
  )
}
