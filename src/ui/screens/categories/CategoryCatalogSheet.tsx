import { useEffect, useState } from 'react'
import { Check, Plus, X } from 'lucide-react'
import type { Category } from '@/domain/types'
import {
  CORE_PRESET_CATEGORIES,
  EXTENDED_PRESET_CATEGORIES,
  createCategoryFromPreset,
  presetLabel,
  slugifyCategoryName,
  type PresetCategory,
} from '@/domain/categoryCatalog'
import { getCurrentLang } from '@/app/currentLang'
import { useT } from '@/app/i18n/useT'
import { Button, cn, useBackDismiss } from '@/ui/components'

interface CategoryCatalogSheetProps {
  existing: Category[]
  onClose: () => void
  onAdd: (category: Category) => void
}

export function CategoryCatalogSheet({ existing, onClose, onAdd }: CategoryCatalogSheetProps) {
  useBackDismiss(onClose)
  const t = useT()
  const lang = getCurrentLang()
  const [customName, setCustomName] = useState('')
  const [entered, setEntered] = useState(false)

  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(frame)
  }, [])

  const existingSlugs = new Set(existing.map((c) => c.slug))
  const existingLabels = new Set(existing.map((c) => c.label.trim().toLowerCase()))
  const trimmed = customName.trim()
  const duplicateCustom = !!trimmed && existingLabels.has(trimmed.toLowerCase())

  function handleEnablePreset(preset: PresetCategory) {
    if (existingSlugs.has(preset.slug)) return
    onAdd(createCategoryFromPreset(preset, lang, new Date().toISOString()))
  }

  function handleCreateCustom(event: React.FormEvent) {
    event.preventDefault()
    if (!trimmed || duplicateCustom) return
    let slug = slugifyCategoryName(trimmed)
    let suffix = 2
    while (existingSlugs.has(slug)) {
      slug = `${slugifyCategoryName(trimmed)}-${suffix++}`
    }
    onAdd({
      slug,
      label: trimmed,
      aliases: [],
      usageCount: 0,
      accent: 'catIdea',
      createdAt: new Date().toISOString(),
    })
    setCustomName('')
  }

  const renderGrid = (presets: readonly PresetCategory[]) => (
    <div className="mt-2 grid grid-cols-2 gap-2">
      {presets.map((preset) => {
        const active = existingSlugs.has(preset.slug)
        const title = presetLabel(preset, lang)
        const cue = lang === 'en' ? preset.cueEn : preset.cueZh
        return (
          <button
            key={preset.slug}
            type="button"
            disabled={active}
            onClick={() => handleEnablePreset(preset)}
            className={cn(
              'flex flex-col items-start rounded-card border px-3 py-2.5 text-left transition duration-base ease-out focus-visible:ring-2 focus-visible:ring-pri/40',
              active
                ? 'border-pri/25 bg-priS/45 text-t2'
                : 'border-brd/80 bg-card text-ink hover:border-pri/40 active:scale-[0.98]',
            )}
          >
            <span className="flex w-full items-center justify-between gap-1 text-[13px] font-semibold leading-tight">
              <span className="truncate">{title}</span>
              {active ? (
                <Check size={14} className="shrink-0 text-pri" />
              ) : (
                <Plus size={14} className="shrink-0 text-t3" />
              )}
            </span>
            <span className="mt-1 line-clamp-2 text-[11px] leading-snug text-t3">{cue}</span>
          </button>
        )
      })}
    </div>
  )

  return (
    <div className="fixed inset-0 z-[100] flex flex-col justify-end">
      <button
        type="button"
        aria-label={t('common.close')}
        onClick={onClose}
        className={cn(
          'absolute inset-0 bg-ink/45 backdrop-blur-[2px] transition-opacity duration-200',
          entered ? 'opacity-100' : 'opacity-0',
        )}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('categories.catalog.title')}
        className={cn(
          'relative flex max-h-[82dvh] flex-col rounded-t-card border-t border-white/10 bg-page px-4 pt-3 pb-6 shadow-sheet transition-transform duration-200',
          entered ? 'translate-y-0' : 'translate-y-full',
        )}
      >
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-brd" />
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-[17px] font-bold text-ink">{t('categories.catalog.title')}</h2>
            <p className="mt-0.5 text-[12px] text-t3">{t('categories.catalog.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="grid size-11 place-items-center rounded-btn text-t3 transition active:scale-95"
          >
            <X size={18} strokeWidth={2} />
          </button>
        </div>

        <form onSubmit={handleCreateCustom} className="mt-3 flex gap-2">
          <input
            type="text"
            value={customName}
            onChange={(event) => setCustomName(event.target.value)}
            placeholder={t('categories.catalog.customPlaceholder')}
            maxLength={30}
            className="h-11 min-w-0 flex-1 rounded-btn border border-brd/80 bg-card px-3 text-[14px] text-ink placeholder:text-t3 focus:border-pri/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-pri/20"
          />
          <Button type="submit" size="sm" disabled={!trimmed || duplicateCustom} className="h-11 px-4">
            {t('categories.catalog.create')}
          </Button>
        </form>
        {duplicateCustom && (
          <p className="mt-1 text-[11px] text-catFail">{t('categories.catalog.duplicate')}</p>
        )}

        <div className="mt-4 flex-1 overflow-y-auto pr-0.5 pb-2">
          <p className="text-[11px] font-semibold tracking-wide text-t3">
            {t('categories.catalog.coreHeading')}
          </p>
          {renderGrid(CORE_PRESET_CATEGORIES)}
          <p className="mt-4 text-[11px] font-semibold tracking-wide text-t3">
            {t('categories.catalog.extendedHeading')}
          </p>
          {renderGrid(EXTENDED_PRESET_CATEGORIES)}
        </div>
      </div>
    </div>
  )
}
