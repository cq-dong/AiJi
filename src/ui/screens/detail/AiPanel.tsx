import { useState, type ReactNode } from 'react'
import type { Category, EntryAi, Facets, Tag } from '@/domain/types'
import { Button, Skeleton, Spinner } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import {
  ChevronDown,
  Sparkles,
  Image as ImageIcon,
  Pencil,
  RefreshCw,
  Trash2,
  Video as VideoIcon,
} from 'lucide-react'
import { categoryLabel, relativeTime, tagLabel } from './helpers'
import './detail.css'

export type AiState = 'ready' | 'processing' | 'failed' | 'waiting'

// footer 操作钮：图标+文字的 quiet ghost 风格（编辑/重处理），删除单独 catFail。
const actionCls =
  'detail-quiet-action'

// 多模态理解子卡：图片/视频内容与摘要分区展示（此前直接拼接在摘要段尾，结构含糊）。
// icon + 小标签 + 理解文本，bg-page 浅底与主卡区分层级。
function MediaBlock({ icon, label, text }: { icon: ReactNode; label: string; text: string }) {
  return (
    <div className="detail-media-note">
      <p className="detail-media-note__label">
        {icon}
        {label}
      </p>
      <p className="detail-media-note__text">{text}</p>
    </div>
  )
}

// 侧面 chips：全部 default 浅调——facet 值自带「情绪·/地点·」前缀，可自我描述；
// 不再按类型上色（旧版 event 用 fail 红，视觉上像报错）。
function FacetChips({ facets }: { facets: Facets }) {
  const t = useT()
  const chips: string[] = []
  if (facets.mood) chips.push(t('detail.facet.mood', { value: facets.mood }))
  if (facets.place) chips.push(t('detail.facet.place', { value: facets.place }))
  if (facets.project) chips.push(t('detail.facet.project', { value: facets.project }))
  if (facets.event) chips.push(t('detail.facet.event', { value: facets.event }))
  facets.person?.forEach((p) => chips.push(t('detail.facet.person', { value: p })))
  if (chips.length === 0) return null
  return (
    <div className="detail-tags">
      {chips.map((c) => (
        <span key={c}>{c}</span>
      ))}
    </div>
  )
}

// 阅读优先的分层结构：标题建议= headline、摘要=正文（ typography 承载层级，
// 不要表单式小标签）→ 多模态子卡 → 类别+#标签一行 → 侧面 → 发丝线 + 操作行。
function ReadyBody({
  ai,
  categories,
  tags,
  onReprocess,
  onEdit,
  onDelete,
}: {
  ai: EntryAi
  categories: Category[]
  tags: Tag[]
  onReprocess?: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const t = useT()
  const images = ai.mediaDescription?.images?.trim()
  const videos = ai.mediaDescription?.videos?.trim()
  return (
    <div className="flex flex-col">
      {ai.titleSuggestion && (
        <h3 className="detail-ai-title">{ai.titleSuggestion}</h3>
      )}
      {ai.summary && (
        <p className="detail-ai-summary">
          {ai.summary}
        </p>
      )}
      {(images || videos) && (
        <div className="detail-media-notes">
          {images && (
            <MediaBlock
              icon={<ImageIcon size={12} strokeWidth={2.2} className="text-pri" />}
              label={t('detail.mediaImages')}
              text={images}
            />
          )}
          {videos && (
            <MediaBlock
              icon={<VideoIcon size={12} strokeWidth={2.2} className="text-pri" />}
              label={t('detail.mediaVideos')}
              text={videos}
            />
          )}
        </div>
      )}

      <div className="detail-tags">
        <span className="detail-tags__category">
          {categoryLabel(ai.category, categories)}
        </span>
        {ai.tags.map((slug) => (
          <span key={slug}>#{tagLabel(slug, tags)}</span>
        ))}
      </div>
      <FacetChips facets={ai.facets} />

      <div className="detail-ai-actions">
        <button type="button" onClick={onEdit} className={`${actionCls} text-t2`}>
          <Pencil size={13} strokeWidth={2.2} />
          {t('common.edit')}
        </button>
        {onReprocess && <button type="button" onClick={onReprocess} className={`${actionCls} text-t2`}>
          <RefreshCw size={13} strokeWidth={2.2} />
          {t('detail.reprocess')}
        </button>}
        <button type="button" onClick={onDelete} className={`${actionCls} detail-quiet-action--danger`}>
          <Trash2 size={13} strokeWidth={2.2} />
          {t('common.delete')}
        </button>
      </div>
    </div>
  )
}

function ProcessingBody() {
  const t = useT()
  return (
    <div className="flex flex-col gap-3 text-[14px] leading-[1.8]">
      <div className="flex items-center gap-2">
        <Spinner size={14} />
        <p className="text-[14px] font-medium text-pri">{t('detail.aiProcessing')}</p>
      </div>
      <p className="text-[11px] text-t3">{t('detail.processingHint')}</p>
      <div className="flex flex-col gap-2" aria-hidden="true">
        <Skeleton className="h-3 w-3/4" rounded="rounded" />
        <Skeleton className="h-3 w-full" rounded="rounded" />
        <Skeleton className="h-3 w-1/2" rounded="rounded" />
      </div>
      <p className="text-[11px] text-t3">{t('detail.processingHint2')}</p>
    </div>
  )
}

function FailedBody({ error, onReprocess, onManualEdit }: { error?: string; onReprocess?: () => void; onManualEdit: () => void }) {
  const t = useT()
  // D25: 显示具体失败原因，让用户能判断是该配 BYOK key、补转写文本，还是单纯网络抖动重试。
  // .includes 检查的是原始 error 文本（适配器落库的原始码/消息），不本地化；仅输出 hint 本地化。
  const hint = (() => {
    if (!error) return t('detail.fail.network')
    // Older errors also contain "无文本", but a photo does not need a transcript.
    if (error.includes('IMAGE_INPUT_FAILED') || error.includes('VLM 不可用')) return t('detail.fail.image')
    if (error.includes('未配置') || error.includes('BYOK')) return t('detail.fail.noKey')
    if (error.includes('无文本') || error.includes('空') || error.includes('empty')) return t('detail.fail.emptyText')
    return t('detail.fail.reason', { error })
  })()
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[14px] font-bold text-catFail">{t('detail.failed')}</p>
      {(onReprocess || error) && <p className="break-words text-[13px] leading-[1.8] text-t2">{hint}</p>}
      <div className="flex items-center gap-2">
        {onReprocess && <Button type="button" variant="primary" className="bg-catFail" onClick={onReprocess}>
          {t('common.retry')}
        </Button>}
        <Button type="button" variant="secondary" onClick={onManualEdit}>
          {t('detail.manualEdit')}
        </Button>
      </div>
    </div>
  )
}

export function AiPanel({
  state,
  ai,
  processError,
  deferredReason,
  onReprocess,
  onEdit,
  onManualEdit,
  onDelete,
  children,
}: {
  children?: ReactNode
  state: AiState
  ai?: EntryAi
  processError?: string
  deferredReason?: 'offline' | 'quota'
  onReprocess?: () => void
  onEdit: () => void
  onManualEdit: () => void
  onDelete: () => void
}) {
  // 读侧从 store 取类别/标签（含涌现），不再依赖 seed 静态数组。
  const categories = useUiStore((s) => s.categories)
  const tags = useUiStore((s) => s.tags)
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const ready = state === 'ready' && ai
  return (
    <section className="detail-ai-section" aria-labelledby="detail-ai-heading">
      <h2 id="detail-ai-heading">
        <button
          type="button"
          className="detail-ai-toggle"
          aria-label={t('detail.folio.ai')}
          aria-controls="detail-ai-content"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <Sparkles size={16} />
          {t('detail.folio.ai')}
          <span className="detail-ai-preview">
            {ready && !expanded && ai.tags.slice(0, 2).map((slug) => <span key={slug}>#{tagLabel(slug, tags)}</span>)}
            {state === 'waiting' && !expanded && t('detail.savedWaiting')}
            {state === 'processing' && !expanded && t('detail.aiProcessing')}
            {state === 'failed' && !expanded && <span className="text-catFail">{t('detail.failed')}</span>}
          </span>
          <ChevronDown size={16} />
        </button>
      </h2>
      <div id="detail-ai-content" hidden={!expanded}>
        {expanded && ready && (
          <>
            <p className="detail-ai-section__meta">{ai.modelUsed} · {relativeTime(ai.createdAt)}</p>
            <ReadyBody ai={ai} categories={categories} tags={tags} onReprocess={onReprocess} onEdit={onEdit} onDelete={onDelete} />
          </>
        )}
        {state === 'ready' && !ai && <p className="text-[12px] text-t3">{t('detail.noAiResult')}</p>}
        {expanded && state === 'waiting' && <div className="flex flex-col gap-3">
          <p className="text-sm leading-relaxed text-t2">{t(deferredReason === 'quota' ? 'detail.waitQuota' : 'detail.waitOnline')}</p>
          {onReprocess && <Button type="button" variant="secondary" onClick={onReprocess}>{t('detail.reprocess')}</Button>}
        </div>}
        {expanded && state === 'processing' && <ProcessingBody />}
        {state === 'failed' && <FailedBody error={processError} onReprocess={onReprocess} onManualEdit={onManualEdit} />}
        {expanded && children}
      </div>
    </section>
  )
}
