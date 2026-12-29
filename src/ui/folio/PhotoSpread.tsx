import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, CloudDownload, ImageOff, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react'
import { acquireMediaUrl, useMediaRevision } from '@/app/mediaCache'
import { hasCloudPhoto, retryPhoto } from '@/app/photoAccess'
import { getOwnerRevision } from '@/app/currentOwner'
import { useT } from '@/app/i18n/useT'
import { useDialogFocus } from '@/ui/components/useDialogFocus'
import { useBackDismiss } from '@/ui/components/useBackDismiss'
import { columnWidths, type PhotoItem } from './layout'
import './folio.css'


type Mode = 'read' | 'compose' | 'timeline'
type Props = {
  items: PhotoItem[]
  allPhotos?: PhotoItem[]
  stacked?: boolean
  previews?: Record<string,string>
  selectedIndex?: number
  onSelect?: (item: PhotoItem) => void
  mode?: Mode
}
type Source = { url: string } | { error: 'missing' | 'decode' | 'cloud' }

function Photo({ item, preview, compact, onMeasure, onOpen, alt, selected, children }: {
  item: PhotoItem; preview?: string; compact?: boolean; onMeasure?: (ratio: number) => void
  onOpen?: () => void; alt: string; selected?: boolean; children?: React.ReactNode
}) {
  const t = useT()
  const { ref, caption } = item.part
  const revision = useMediaRevision(ref)
  const key = JSON.stringify([ref, revision, preview])
  const [state, set] = useState<{ key: string; source: Source }>()
  const [retrying, setRetrying] = useState(false)
  const [initialOwner] = useState(getOwnerRevision)
  const active = state?.key === key ? state.source : undefined
  const source = active ?? (preview && initialOwner === getOwnerRevision() ? { url: preview } : undefined)
  useEffect(() => {
    if (preview || getOwnerRevision() !== initialOwner) return
    let cancelled = false
    let release: (() => void) | undefined
    void (async () => {
      const lease = await acquireMediaUrl(ref).catch(() => null)
      if (cancelled) { lease?.release(); return }
      if (lease) {
        release = lease.release
        set({ key, source: { url: lease.url } })
      } else {
        const cloud = !compact && await hasCloudPhoto(ref).catch(() => false)
        if (!cancelled) set({ key, source: { error: cloud ? 'cloud' : 'missing' } })
      }
    })()
    return () => { cancelled = true; release?.() }
  }, [compact, initialOwner, key, preview, ref])

  if (initialOwner !== getOwnerRevision()) return null
  if (source && 'error' in source) {
    const Icon = source.error === 'cloud' ? CloudDownload : ImageOff
    const message = t(source.error === 'cloud' ? 'folio.cloud' : source.error === 'decode' ? 'folio.decode' : 'folio.missing')
    return <div className="folio-unavailable">
      {onOpen ? <button type="button" className="folio-missing-label" aria-label={alt} aria-pressed={selected} onClick={onOpen}>
        <Icon size={19} />{message}
      </button> : <span><Icon size={19} />{message}</span>}
      {!compact && <button type="button" disabled={retrying} onClick={() => {
        setRetrying(true)
        void retryPhoto(ref).catch(() => {}).finally(() => setRetrying(false))
      }}><RotateCw size={15} className={retrying ? 'animate-spin' : ''}/>{t('common.retry')}</button>}
    </div>
  }
  const image = source ? <img src={source.url} alt={caption || alt} decoding="async" draggable={false}
    loading={compact ? 'lazy' : 'eager'}
    onLoad={({currentTarget: img}) => {
      if (img.naturalHeight) onMeasure?.(img.naturalWidth / img.naturalHeight)
    }}
    onError={() => set({ key, source: {error: 'decode'} })} />
    : <span className="folio-loading" role="status" aria-label={t('folio.loading')} />
  if (onOpen) return <button type="button" aria-label={alt} aria-pressed={selected}
    className="folio-open" onClick={onOpen}>{image}{children}</button>
  return <>{image}{children}</>
}

function Viewer({ photos, start, close }: { photos: PhotoItem[]; start: number; close: () => void }) {
  const t = useT()
  const dialog = useDialogFocus(close)
  useBackDismiss(close)
  const [at, setAt] = useState(start)
  const [zoom, setZoom] = useState(1)
  const initial = useRef<{ x: number; y: number; distance?: number; scale: number } | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const item = photos[at]
  const change = (delta: number) => {
    if (at + delta < 0 || at + delta >= photos.length) return
    setZoom(1)
    setAt(at + delta)
  }
  useEffect(() => {
    const before = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = before }
  }, [])
  function toggle() {
    const el = stage.current
    const scale = zoom > 1 ? 1 : 2
    setZoom(scale)
    if (el && scale > 1) requestAnimationFrame(() => {
      el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2
      el.scrollTop = (el.scrollHeight - el.clientHeight) / 2
    })
  }
  if (!item) return null
  const distance = (list: React.TouchList) => Math.hypot(list[0].clientX-list[1].clientX, list[0].clientY-list[1].clientY)
  return createPortal(<div ref={dialog} className="folio-viewer" role="dialog" aria-modal="true" aria-label={t('folio.photos')}
    onKeyDown={e => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault()
        change(e.key === 'ArrowRight' ? 1 : -1)
      }
    }}>
    <header>
      <button type="button" onClick={close} aria-label={t('folio.close')}><X size={22}/></button>
      <span aria-live="polite">{at + 1} / {photos.length}</span>
      <button type="button" onClick={toggle} aria-label={t(zoom > 1 ? 'folio.fit' : 'folio.zoomIn')}>
        {zoom > 1 ? <ZoomOut size={21}/> : <ZoomIn size={21}/>}
      </button>
    </header>
    <div className="folio-stage" ref={stage} style={{touchAction: zoom > 1 ? 'pan-x pan-y' : 'none'}}
      onDoubleClick={toggle}
      onTouchStart={e => {
        initial.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, scale: zoom,
          distance: e.touches.length === 2 ? distance(e.touches) : undefined }
      }}
      onTouchMove={e => {
        const start = initial.current
        if (!start?.distance || e.touches.length !== 2) return
        setZoom(Math.max(1, Math.min(4, start.scale * distance(e.touches) / start.distance)))
      }}
      onTouchEnd={e => {
        const start = initial.current
        initial.current = null
        if (!start || start.distance || zoom !== 1) return
        const dx = e.changedTouches[0].clientX - start.x
        if (Math.abs(dx) > Math.max(48, Math.abs(e.changedTouches[0].clientY - start.y) * 1.5)) change(dx > 0 ? -1 : 1)
      }}>
      <div className={'folio-enlarge' + (zoom > 1 ? ' is-zoomed' : '')} style={{width: zoom * 100 + '%', minHeight: zoom * 100 + '%'}}>
        <Photo key={item.index} item={item} alt={t('folio.alt',{n: at + 1})}/>
      </div>
    </div>
    <footer>
      <button type="button" disabled={!at} aria-label={t('folio.previous')} onClick={() => change(-1)}><ArrowLeft size={21}/></button>
      <p>{item.part.caption}</p>
      <button type="button" disabled={at === photos.length-1} aria-label={t('folio.next')} onClick={() => change(1)}><ArrowRight size={21}/></button>
    </footer>
  </div>,document.body)
}

export function PhotoSpread({ items, mode = 'read', stacked, previews, onSelect, selectedIndex, allPhotos = items }: Props) {
  const t = useT()
  const [opened, open] = useState<number | null>(null)
  const [ratios, measure] = useState<Record<string,number>>({})
  const compact = mode === 'timeline'
  const visible = compact ? items.slice(0, 2) : items
  const aspects = visible.map(({part}) => ratios[part.ref] ?? (part.width && part.height ? part.width / part.height : 0.8))
  const widths = compact ? visible.map(() => 1 / visible.length) : columnWidths(aspects, stacked)
  const position = (item: PhotoItem) => allPhotos.findIndex(p => p.index === item.index && p.part.ref === item.part.ref)
  if (!items.length) return null
  return <div className={'folio-spread folio-' + mode} data-count={visible.length}>
    {visible.map((item, i) => {
      const { part, index } = item
      const width = widths[i]
      const selected = index === selectedIndex
      const n = Math.max(i, position(item)) + 1
      return <figure key={part.ref + ':' + index}
        data-media-ref={part.ref} data-paired={width < 1 || undefined} data-selected={selected || undefined}
        className={'folio-figure' + (mode === 'compose' ? ' capture-media-part' : '')}
        style={{ width: width === 1 ? '100%' : 'calc(' + width*100 + '% - ' + width*6 + 'px)' }}>
        <div className="folio-frame" style={compact ? undefined : { aspectRatio: Math.max(0.5, aspects[i]) }}>
          <Photo item={item} preview={previews?.[part.ref]} compact={compact}
            onMeasure={compact ? undefined : ratio => {
              if (ratio > 0 && Number.isFinite(ratio)) measure(s => s[part.ref] === ratio ? s : {...s, [part.ref]:ratio})
            }}
            onOpen={compact ? undefined : () => onSelect ? onSelect(item) : open(position(item))}
            selected={mode === 'compose' ? selected : undefined}
            alt={t(mode === 'compose' ? 'folio.pick' : compact ? 'folio.alt' : 'folio.view', {n})}>
            {compact && i === 1 && items.length > 2 && <span className="folio-more">+{items.length-2}</span>}
          </Photo>
        </div>
        {!compact && part.caption?.trim() && <figcaption>{part.caption}</figcaption>}
      </figure>
    })}
    {opened !== null && allPhotos[opened] && <Viewer photos={allPhotos} start={opened} close={() => open(null)}/>}
  </div>
}
