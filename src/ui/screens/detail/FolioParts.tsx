import { useLayoutEffect, useRef, useState, type TextareaHTMLAttributes } from 'react'
import { ArrowDown, ArrowUp, Check } from 'lucide-react'
import { useT } from '@/app/i18n/useT'
import type { EntryPart } from '@/domain/types'
import { PhotoSpread, photoRun, type PhotoItem } from '@/ui/folio'
import { AudioPlayer, AudioRecording, VideoThumb } from './PartView'
import type { MeetingActions } from './MeetingTranscript'
import { applyPartEdits, type PartsEditValue } from './editDrafts'
import type { useCitationHighlight } from './useCitationHighlight'

type Block = { index: number; photos: PhotoItem[] } | { index: number; part: EntryPart }

// Split only at a genuine boundary. In particular a legacy photo transcript
// belongs immediately after that photo, even when another photo follows.
function flow(parts: EntryPart[], keepTranscript?: (index: number) => boolean) {
  const blocks: Block[] = []
  const allPhotos: PhotoItem[] = []
  for (let i = 0; i < parts.length;) {
    const run = photoRun(parts, i)
    if (!run.length) {
      blocks.push({ index: i, part: parts[i] })
      i++
      continue
    }
    allPhotos.push(...run)
    let start = 0
    run.forEach(({ part }, at) => {
      if (part.transcript || keepTranscript?.(run[at].index) || at === run.length - 1) {
        blocks.push({ index: run[start].index, photos: run.slice(start, at + 1) })
        start = at + 1
      }
    })
    i += run.length
  }
  return { blocks, allPhotos }
}

export function RecordView({ parts, highlight, stacked, meeting }: {
  parts: EntryPart[]
  highlight: ReturnType<typeof useCitationHighlight>
  stacked: boolean
  meeting?: MeetingActions
}) {
  const { blocks, allPhotos } = flow(parts)
  const text = (value: string, index: number) => highlight?.renderText(value, index) ?? value
  return (
    <div className="detail-reading">
      {blocks.map((block) => {
        const { index } = block
        if ('photos' in block) {
          const last = block.photos[block.photos.length - 1]
          return (
            <div key={index} className="detail-photos">
              <PhotoSpread items={block.photos} allPhotos={allPhotos} stacked={stacked} mode="read" />
              {last.part.transcript && <p className="detail-transcript">{text(last.part.transcript, last.index)}</p>}
            </div>
          )
        }
        const { part } = block
        if (part.type === 'text') return <p className="detail-reading__text" key={index}>{text(part.content, index)}</p>
        return (
          <div key={index} data-media-ref={part.ref} className={part.type === 'audio' ? 'detail-voice' : 'detail-reading__media'}>
            {part.type === 'audio' ? (
              <AudioRecording part={part} actions={meeting} highlight={highlight?.meeting(index)}>
                {!part.meeting?.turns?.length && part.transcript && <p className="detail-transcript">{text(part.transcript, index)}</p>}
              </AudioRecording>
            ) : <>
              <VideoThumb mediaRef={part.ref} durationSec={part.durationSec} photo={false} />
              {part.transcript && <p className="detail-transcript">{text(part.transcript, index)}</p>}
            </>}
          </div>
        )
      })}
    </div>
  )
}

export function GrowingField(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const field = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const node = field.current
    if (!node) return
    const fit = () => {
      node.style.height = 'auto'
      node.style.height = node.scrollHeight + 'px'
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    let width = node.clientWidth
    const observer = new ResizeObserver(() => {
      if (width === node.clientWidth) return
      width = node.clientWidth
      fit()
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [props.value])
  return <textarea rows={1} {...props} ref={field} />
}

export function EditableParts({ parts, draft, change, conflict, disabled }: {
  parts: EntryPart[]
  draft: PartsEditValue
  change: (next: PartsEditValue) => void
  conflict: boolean
  disabled: boolean
}) {
  const t = useT()
  const [selected, select] = useState<number>()
  const tools = useRef<HTMLDivElement>(null)
  const order = draft.order ?? draft.parts.map((_, i) => i)
  const position = selected === undefined ? -1 : order.indexOf(selected)
  useLayoutEffect(() => {
    tools.current?.scrollIntoView?.({ block: 'nearest' })
  }, [selected, position])

  const update = (id: number, field: 'caption' | 'text', value: string) => {
    change({ ...draft, parts: draft.parts.map((item, i) => i === id ? { ...item, [field]: value } : item) })
  }
  const move = (delta: number) => {
    const next = [...order]
    const [from] = next.splice(position, 1)
    next.splice(position + delta, 0, from)
    change({ ...draft, order: next })
  }
  const field = (id: number, caption = false) => {
    const item = draft.parts[id]
    const label = caption ? t('detail.folio.caption') : item.type === 'text' ? t('detail.partType.text') : t('detail.transcript')
    return (
      <GrowingField
        className={caption ? 'detail-field detail-caption' : 'detail-field'}
        aria-label={label + ' ' + (order.indexOf(id) + 1)}
        placeholder={caption ? t('detail.folio.addCaption') : item.type === 'text' ? t('detail.folio.body') : t('detail.noTranscript')}
        disabled={disabled}
        readOnly={conflict}
        value={caption ? item.caption ?? '' : item.text}
        onFocus={() => { if (!caption) select(undefined) }}
        onChange={(e) => update(id, caption ? 'caption' : 'text', e.target.value)}
      />
    )
  }

  // A recovered draft can outlive its media. Allow copying every unsaved
  // field without pairing the text with a different file from the new entry.
  if (conflict) return (
    <div className="detail-reading">
      {order.map((id) => (
        <div key={id}>
          {field(id)}
          {draft.parts[id].caption !== undefined && field(id, true)}
        </div>
      ))}
    </div>
  )

  // A legacy photo transcript is its own field. Keep the boundary anchored
  // to the original even if the editor temporarily clears its entire value.
  const preview = applyPartEdits(parts, draft)
  const { blocks, allPhotos } = flow(preview, (index) => {
    const original = parts[order[index]]
    return original.type === 'video' && !!original.transcript
  })
  return (
    <div className="detail-reading">
      {blocks.map((block) => {
        const id = order[block.index]
        if ('photos' in block) {
          const active = block.photos.some((photo) => photo.index === position)
          const last = block.photos[block.photos.length - 1]
          const original = parts[order[last.index]]
          return (
            <div key={id} className="detail-photos">
              <PhotoSpread
                items={block.photos}
                allPhotos={allPhotos}
                mode="compose"
                selectedIndex={position}
                onSelect={({ index }) => { if (!disabled) select(order[index]) }}
              />
              {active && selected !== undefined ? (
                <div ref={tools} className="detail-photo-tools">
                  <button type="button" className="detail-icon-button" aria-label={t('detail.folio.earlier')} disabled={disabled || position === 0} onClick={() => move(-1)}><ArrowUp size={18} /></button>
                  <button type="button" className="detail-icon-button" aria-label={t('detail.folio.later')} disabled={disabled || position === order.length - 1} onClick={() => move(1)}><ArrowDown size={18} /></button>
                  {field(selected, true)}
                  <button type="button" className="detail-icon-button" aria-label={t('detail.folio.done')} disabled={disabled} onClick={() => select(undefined)}><Check size={18} /></button>
                </div>
              ) : block.photos[0].index === allPhotos[0].index && selected === undefined && (
                <p className="detail-editor__hint">{t('detail.folio.pick')}</p>
              )}
              {original.type === 'video' && (original.transcript || last.part.transcript) && field(order[last.index])}
            </div>
          )
        }
        const { part } = block
        if (part.type === 'text') return <div key={id}>{field(id)}</div>
        return (
          <div key={id} className={part.type === 'audio' ? 'detail-voice' : 'detail-reading__media'}>
            {part.type === 'audio'
              ? <AudioPlayer mediaRef={part.ref} durationSec={part.durationSec} bookmarks={part.bookmarks} />
              : <VideoThumb mediaRef={part.ref} durationSec={part.durationSec} photo={false} />}
            <p className="detail-editor__hint">
              {t('detail.transcript')}
              {parts[id].type === 'audio' && parts[id].meeting && (
                <span className="block text-t2">
                  {t(parts[id].meeting.turns?.length ? 'detail.meeting.editWarning' : 'detail.meeting.editPending')}
                </span>
              )}
            </p>
            {field(id)}
          </div>
        )
      })}
    </div>
  )
}
