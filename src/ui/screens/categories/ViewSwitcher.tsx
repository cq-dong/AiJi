import { cn } from '@/ui/components'
import { useT } from '@/app/i18n/useT'
import type { I18nKey } from '@/app/i18n'
import { LENS_KEYS, type LensKind } from './helpers'

// The 5 lenses of 类别地图. Default 'category'.（情绪不是导航轴，无 mood tab。）
export type CategoryView = LensKind

const VIEWS: { key: CategoryView; labelKey: I18nKey }[] = [
  { key: 'category', labelKey: LENS_KEYS.category },
  { key: 'time', labelKey: LENS_KEYS.time },
  { key: 'project', labelKey: LENS_KEYS.project },
  { key: 'person', labelKey: LENS_KEYS.person },
  { key: 'place', labelKey: LENS_KEYS.place },
]

interface ViewSwitcherProps {
  view: CategoryView
  onChange: (v: CategoryView) => void
}

// Segmented control — 5 equal tabs in one row (2-char labels fit 390px viewport).
export function ViewSwitcher({ view, onChange }: ViewSwitcherProps) {
  const t = useT()
  return (
    <div className="folio-tabs justify-between" role="group" aria-label={t('categories.title')}>
      {VIEWS.map((v) => (
        <button
          key={v.key}
          type="button"
          onClick={() => onChange(v.key)}
          aria-pressed={view === v.key}
          className={cn('folio-tab px-1.5 text-[12.5px]', view === v.key && 'is-active')}
        >
          {t(v.labelKey)}
        </button>
      ))}
    </div>
  )
}
