import type { RefObject } from 'react'
import { useT } from '@/app/i18n/useT'
import type { EntryPart } from '@/domain/types'
import { PhotoSpread, photoRun, type PhotoItem } from '@/ui/folio'
import { AutoGrowTextarea, MediaPart } from './widgets'

export function PartsFlow({ parts, allPhotos, previews, stacked, selectedIndex, onSelect, onText, onRemove, composerRef }: {
  parts: EntryPart[]
  allPhotos: PhotoItem[]
  previews: Record<string, string>
  stacked: boolean
  selectedIndex?: number
  onSelect: (index: number) => void
  onText: (index: number, value: string) => void
  onRemove: (index: number) => void
  composerRef: RefObject<HTMLTextAreaElement | null>
}) {
  const t = useT()
  const rows = []
  // The last field doubles as the composer. When empty it is virtual until
  // its first input, which keeps the same DOM node and IME connection.
  const last = parts.at(-1)?.type === 'text' ? parts.length - 1 : parts.length
  for (let index = 0; index <= last;) {
    const i = index
    const part = parts[i]
    if (!part || part.type === 'text') {
      rows.push(
        <div key={'text-' + i} className={'capture-text-part capture-text-edit' + (i === last ? ' capture-composer' : '')}>
          <AutoGrowTextarea value={part?.content ?? ''} onChange={value => onText(i, value)}
            index={i} textareaRef={i === last ? composerRef : undefined}
            ariaLabel={t('capture.aria.entryContent')}
            placeholder={t(!parts.length ? 'capture.emptyTitle' : 'capture.textPlaceholder')} />
        </div>,
      )
      index++
      continue
    }
    const photos = photoRun(parts, i)
    if (photos.length) {
      rows.push(
        <div className="capture-spread" key={'spread-' + i}>
          <PhotoSpread items={photos} allPhotos={allPhotos} mode="compose" stacked={stacked}
            previews={previews} selectedIndex={selectedIndex} onSelect={item => onSelect(item.index)} />
        </div>,
      )
      index += photos.length
      continue
    }
    rows.push(
      <MediaPart key={part.ref + ':' + i} part={part}
        preview={previews[part.ref]} onRemove={() => onRemove(i)} />,
    )
    index++
  }
  return rows
}
