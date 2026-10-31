import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, Archive, Brain, CalendarRange, Check, ChevronDown, ChevronRight, Cloud, Download, Eye, FileDown, FileInput, FileUp, Film, Globe, Info, KeyRound, Languages, MapPin, MessageSquare, Mic, Palette, RefreshCw, Share2, Sparkles, Timer, X } from 'lucide-react'
import { Capacitor } from '@capacitor/core'
import { AnimatePresence } from 'framer-motion'
import { Button, Spinner, Toast, cn, useBackDismiss } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import { t } from '@/app/i18n'
import { getCurrentLang } from '@/app/currentLang'
import { di } from '@/app/di'
import { maybeStartSync, stopSync, syncNow } from '@/app/syncEngine'
import { useSyncStore } from '@/app/syncStore'
import { useAccountStore } from '@/app/accountStore'
import { exportZip } from '@/adapters/zipExport'
import { readBackup, restoreBackup, type ParsedBackup } from '@/adapters/zipImport'
import { canShareFiles, saveBlob, type SaveResult } from '@/adapters/fileShare'
import { importSampleData } from '@/adapters/dexieStorage'
import { BUILTIN_VLM_URL, BUILTIN_VLM_MODEL, BUILTIN_STT_URL_STREAM, BUILTIN_STT_URL_WHISPER, BUILTIN_STT_MODEL_STREAM, BUILTIN_STT_MODEL_WHISPER } from '@/adapters/builtinDefaults'
import { Toggle } from './Toggle'
import { AccountSection } from './AccountSection'
import { SearchSheet } from './SearchSheet'
import { MemorySheet } from './MemorySheet'
import { DataOutSheet } from './DataOutSheet'
import { RowDivider, RowIcon, SettingsGroup, SettingsRow } from './group'
import type { UpdateInfo, DownloadProgress } from '@/ports'
import type { EntryPart, Settings as SettingsType } from '@/domain/types'

type Theme = 'light' | 'dark' | 'system'

// releaseNotes Markdown 渲染按需加载（react-markdown+remark-gfm ~30kB gzip 不进本 chunk）：
// 仅 AboutSheet 检查更新返回 releaseNotes 时拉取；加载中退回纯文本 pre，数值/内容不变。
const ReleaseNotes = lazy(() => import('./ReleaseNotes'))

const inputCls =
  'w-full rounded-btn border border-brd bg-card px-3 py-2 text-[13px] text-ink outline-none focus:border-pri'

// 自定义下拉（替代原生 <select>——iOS 上原生 select 弹系统轮盘选择器，与卡片设计严重不搭）。
function SelectDropdown({
  value,
  options,
  onChange,
  placeholder = t('settings.selectPlaceholder'),
}: {
  value: string
  options: { value: string; label: string }[]
  onChange: (v: string) => void
  placeholder?: string
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  type DropStyle = { top?: number; bottom?: number; left?: number; width?: number; maxHeight?: number }
  const [dropStyle, setDropStyle] = useState<DropStyle>({})

  useEffect(() => {
    if (!open || !buttonRef.current) return
    const rect = buttonRef.current.getBoundingClientRect()
    const vh = window.innerHeight
    const margin = 8
    const spaceBelow = vh - rect.bottom - margin
    const spaceAbove = rect.top - margin
    const itemH = 40
    const listH = options.length * itemH + 8
    const needH = Math.min(listH, 240)
    if (spaceBelow >= needH || spaceBelow >= spaceAbove) {
      setDropStyle({ top: rect.bottom + 4, left: rect.left, width: rect.width, maxHeight: spaceBelow })
    } else {
      setDropStyle({ bottom: vh - rect.top + 4, left: rect.left, width: rect.width, maxHeight: spaceAbove })
    }
  }, [open, options.length])

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  useEffect(() => {
    function onResize() {
      if (open) setOpen(false)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open])

  const selected = options.find((o) => o.value === value)
  return (
    <div ref={ref} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(inputCls, 'flex items-center justify-between text-left', !selected && 'text-t2')}
      >
        <span className="truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown
          size={16}
          strokeWidth={2}
          className={cn('shrink-0 text-t2 transition-transform duration-base ease-out', open && 'rotate-180')}
        />
      </button>
      {open && (
        <div
          className="fixed z-50 overflow-y-auto rounded-card border border-brd bg-card shadow-sheet"
          style={dropStyle}
        >
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => {
                onChange(o.value)
                setOpen(false)
              }}
              className={cn(
                'flex w-full items-center px-3 py-2.5 text-[13px] transition-colors duration-base ease-out',
                value === o.value ? 'bg-priS text-pri' : 'text-ink hover:bg-page',
              )}
            >
              {value === o.value ? (
                <Check size={14} strokeWidth={2} className="mr-2 shrink-0 text-pri" />
              ) : (
                <span className="mr-2 w-3.5 shrink-0" />
              )}
              <span className="truncate">{o.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// LLM 模型预设。选「自定义…」时展开一个自由 input。
const LLM_MODEL_PRESETS = [
  'deepseek-v4-flash',
  'gpt-4o',
  'claude-sonnet-5',
  'qwen-plus',
  'gemini-2-flash',
] as const
const CUSTOM_SENTINEL = '__custom'

// VLM（视觉多模态）模型预设。含图条目 classify 走此端点；未配则回落主 LLM。
const VLM_MODEL_PRESETS = [
  'qwen3.5-flash',
  'qwen-vl-max',
  'gpt-4o',
  'claude-sonnet-5',
  'gemini-2-flash',
] as const

// STT 双模式：stream=DashScope WS paraformer；whisper=OpenAI 兼容 REST。
const STT_MODES = ['stream', 'whisper'] as const
type SttMode = (typeof STT_MODES)[number]
// 标签/帮助文案随当前语言变 → 用函数（t() 读 currentLang），不用模块级常量（会在 import 时冻结）。
function sttModeLabel(m: SttMode): string {
  return m === 'stream' ? t('settings.sttModeStream') : t('settings.sttModeWhisper')
}
const STT_URL_PLACEHOLDERS: Record<SttMode, string> = {
  stream: 'wss://…/api-ws/v1/inference',
  whisper: 'https://…/v1',
}
// 用户未填时的默认填充。D30: 优先用 env 烘入的 BUILTIN_STT_*（CI 注入），否则回落硬编码公共端点。
const STT_URL_DEFAULTS: Partial<Record<SttMode, string>> = {
  stream: BUILTIN_STT_URL_STREAM || 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
  whisper: BUILTIN_STT_URL_WHISPER || '',
}
function sttUrlHelp(m: SttMode): string {
  return m === 'stream' ? t('settings.sttUrlHelpStream') : t('settings.sttUrlHelpWhisper')
}
const STT_MODEL_PLACEHOLDERS: Record<SttMode, string> = {
  stream: BUILTIN_STT_MODEL_STREAM || 'paraformer-realtime-v2',
  whisper: BUILTIN_STT_MODEL_WHISPER || 'whisper-1',
}
const STT_MODEL_DEFAULTS: Record<SttMode, string> = STT_MODEL_PLACEHOLDERS

// 导出 Markdown：读 store 快照拼一份 Markdown，触发浏览器下载。
// 只读现成字段（entries / aiByEntry / categories / tags），不调 di.storage。
// 结构文案（标题/生成时间/类别/标签/摘要/无标题/无正文）随当前语言；条目正文/类别标签是用户数据，不翻译。
function buildExportMarkdown(): string {
  const { entries, aiByEntry, categories, tags } = useUiStore.getState()
  const catLabel = (slug: string) => categories.find((c) => c.slug === slug)?.label ?? slug
  const tagLabel = (slug: string) => tags.find((tg) => tg.slug === slug)?.label ?? slug
  const tagSep = getCurrentLang() === 'zh' ? '、' : ', '
  const dateLocale = getCurrentLang() === 'zh' ? 'zh-CN' : 'en-US'
  const sorted = [...entries].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  const lines: string[] = []
  lines.push(`# ${t('settings.exportShareTitle')}`)
  lines.push('')
  lines.push(
    t('settings.mdHeader', {
      time: new Date().toLocaleString(dateLocale),
      count: entries.length,
    }),
  )
  lines.push('')
  for (const e of sorted) {
    const ai = aiByEntry[e.id]
    const firstText = e.parts.find((p) => p.type === 'text')?.content
    const firstTranscript = e.parts.find((p) => p.type !== 'text')?.transcript
    const fallbackTitle = (firstText ?? firstTranscript ?? '').slice(0, 16)
    const title = ai?.titleSuggestion || fallbackTitle || t('settings.mdNoTitle')
    lines.push(`## ${title}`)
    lines.push('')
    lines.push(`_${e.createdAt}_`)
    lines.push('')
    const bodyLines: string[] = []
    for (const p of e.parts) {
      if (p.type === 'text') bodyLines.push(p.content)
      else if (p.transcript) bodyLines.push(p.transcript)
    }
    lines.push(bodyLines.join('\n\n') || t('settings.mdNoBody'))
    lines.push('')
    if (ai) {
      const bits: string[] = []
      if (ai.category) bits.push(`${t('settings.mdCategory')}${catLabel(ai.category)}`)
      if (ai.tags.length)
        bits.push(`${t('settings.mdTags')}${ai.tags.map(tagLabel).join(tagSep)}`)
      if (ai.summary) bits.push(`${t('settings.mdSummary')}${ai.summary}`)
      if (bits.length) {
        lines.push(`> ${bits.join(' · ')}`)
        lines.push('')
      }
    }
    lines.push('---')
    lines.push('')
  }
  return lines.join('\n')
}

// D15: 走 saveBlob（平台分流：Web Share / Filesystem / a.click fallback），与 zipExport
// 同路径——Android WebView 里 <a download>.click() 静默失败，必须走 saveBlob。
async function downloadMarkdown(md: string): Promise<SaveResult> {
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
  return saveBlob(blob, 'aiji-export.md')
}

// Web Share API：可用时弹原生分享面板（由系统选择目标 App，不做 per-app 定向）；
// 否则回退到剪贴板复制；两者皆不可用则禁用按钮。
const canShare =
  typeof navigator !== 'undefined' &&
  (typeof navigator.share === 'function' ||
    typeof navigator.clipboard?.writeText === 'function')

async function handleShare(): Promise<void> {
  const md = buildExportMarkdown()
  try {
    if (typeof navigator.share === 'function') {
      await navigator.share({ title: t('settings.exportShareTitle'), text: md })
      return
    }
    if (typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(md)
      alert(t('settings.copiedToClipboard'))
    }
  } catch (err) {
    // 用户取消分享面板，静默处理。
    if (err instanceof DOMException && err.name === 'AbortError') return
    console.error('AiJi 分享失败：', err)
  }
}

// 提醒与待办已提升为独立 tab（/reminders），settings 不再持有入口或 sheet。
const THEMES: Theme[] = ['light', 'dark', 'system']
function themeLabel(key: Theme): string {
  return key === 'light'
    ? t('settings.themeLight')
    : key === 'dark'
      ? t('settings.themeDark')
      : t('settings.themeSystem')
}

// D10: 把 SaveResult 翻译成人类可读的反馈文案。method 决定主语态（分享/保存/下载），
// path 仅 filesystem 方式有值（content/file URI）。失败时返回 error 原文。
function formatSaveFeedback(result: SaveResult): string {
  if (!result.ok) {
    return result.error
      ? t('settings.exportFailedWith', { error: result.error })
      : t('settings.exportFailed')
  }
  if (result.method === 'share') return t('settings.shared')
  if (result.method === 'filesystem') {
    const p = result.path ?? ''
    // file:// 长 URI 截尾显示目录段；空时退回通用文案。
    const tail = p ? p.replace(/^file:\/\//, '').replace(/^content:\/\//, '') : ''
    return tail ? t('settings.savedTo', { path: tail }) : t('settings.savedToDefault')
  }
  if (result.method === 'download') return t('settings.downloadedToDir')
  return t('settings.exported')
}

// 统计媒体数（用于确认对话框预估）。仅按 parts 类型粗判，不读 OPFS（避免预热大 blob）。
function countMedia(parts: EntryPart[]): number {
  let n = 0
  for (const p of parts) {
    if (p.type === 'audio' || p.type === 'video') n++
  }
  return n
}

// 云端同步：lastSyncAt ISO → HH:mm 本地时间（与 dateLocale 同则 zh-CN/en-US 分流）。
function formatHM(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString(getCurrentLang() === 'zh' ? 'zh-CN' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

// 字节数 → MB（一位小数）。模块级共用：云端同步存储用量 + AboutSheet 下载进度。
function formatMB(bytes: number): string {
  return (bytes / 1048576).toFixed(1)
}

// D10: 导出 .zip 确认对话框。说明范围 + 文件名 + 媒体数 + 保存位置，确认后执行。
// PRD trust pack t1：复用于「恢复备份」确认——可选 title/confirmLabel 覆盖导出文案，
// 缺省保持导出语义，export 调用方零变化。
// E2 MINOR-1：scopeRowLabel 覆盖 scope 行 label（恢复场景「还原范围」）+
// hideSaveLocation 隐藏保存位置行（恢复无导出/保存动作）。export 供渲染测试。
export function ExportConfirmSheet({
  title,
  confirmLabel,
  scopeRowLabel,
  hideSaveLocation,
  scopeLabel,
  filename,
  entryCount,
  mediaCount,
  onClose,
  onConfirm,
}: {
  title?: string
  confirmLabel?: string
  scopeRowLabel?: string
  hideSaveLocation?: boolean
  scopeLabel: string
  filename: string
  entryCount: number
  mediaCount: number
  onClose: () => void
  onConfirm: () => void
}) {
  const t = useT()
  // D1 收尾波：硬件返回 = 收起本 sheet（组件随 zipConfirm 挂载/卸载，栈内无残留 handler）。
  useBackDismiss(onClose)
  const isNative = Capacitor.isNativePlatform()
  const locationHint = canShareFiles()
    ? t('settings.locShareSheet')
    : isNative
      ? t('settings.locDocuments')
      : t('settings.locDownloads')
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 animate-fade-in" onClick={onClose}>
      <div className="w-full max-w-[420px] rounded-screen bg-page p-4 shadow-sheet animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <p className="text-[17px] font-bold text-ink">{title ?? t('settings.exportConfirmTitle')}</p>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="flex size-11 items-center justify-center text-t3 transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card">
            <X size={18} strokeWidth={2} />
          </button>
        </div>

        <div className="mt-3 space-y-2">
          <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
            <span className="text-[13px] text-t2">{scopeRowLabel ?? t('settings.exportScope')}</span>
            <span className="text-[13px] font-medium text-ink">{scopeLabel}</span>
          </div>
          <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
            <span className="text-[13px] text-t2">{t('settings.entryCount')}</span>
            <span className="text-[13px] font-medium text-ink">{t('common.itemsCount', { count: entryCount })}</span>
          </div>
          <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
            <span className="text-[13px] text-t2">{t('settings.mediaCount')}</span>
            <span className="text-[13px] font-medium text-ink">{t('settings.mediaCountValue', { count: mediaCount })}</span>
          </div>
          <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
            <span className="text-[13px] text-t2">{t('settings.fileName')}</span>
            <span className="text-[12px] font-medium text-ink">{filename}</span>
          </div>
          {!hideSaveLocation && (
            <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
              <span className="text-[13px] text-t2">{t('settings.saveLocation')}</span>
              <span className="text-[12px] font-medium text-t2">{locationHint}</span>
            </div>
          )}
        </div>

        <div className="mt-4 flex gap-2">
          <Button variant="secondary" size="sm" className="h-[38px] flex-1 rounded-btn" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="h-[38px] flex-1 rounded-btn"
            onClick={onConfirm}
          >
            {confirmLabel ?? t('settings.confirmExport')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function ModelRow({
  icon,
  label,
  value,
  hasKey,
  onClick,
}: {
  icon: React.ReactNode
  label: string
  value: string
  hasKey: boolean
  onClick?: () => void
}) {
  // Key 状态点：绿点=已配置 Key，灰点=未配置。settings.*KeyRef 是"Key 已存"的引用，
  // 真实值在 SecretStorePort；这里只反映 ref 是否存在，让用户一眼看到 Key 配置情况。
  const t = useT()
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-base ease-out cursor-pointer active:bg-page/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pri/40"
    >
      <RowIcon>{icon}</RowIcon>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium text-ink">{label}</span>
        <span className="mt-0.5 flex items-center gap-1">
          <span className={cn('h-1.5 w-1.5 rounded-full', hasKey ? 'bg-catProject' : 'bg-t3')} />
          <span className="text-[11px] text-t3">
            {hasKey ? t('settings.keyConfigured') : t('settings.keyNotConfigured')}
          </span>
        </span>
      </span>
      <span className="ml-3 flex shrink-0 items-center gap-1.5">
        <span className="max-w-[110px] truncate text-[12px] text-t3">{value}</span>
        <ChevronRight size={16} strokeWidth={2.2} className="text-t3" />
      </span>
    </button>
  )
}

type PingResult = { ok: boolean; latencyMs?: number; error?: string }

function ByokSheet({ onClose }: { onClose: () => void }) {
  const settings = useUiStore((s) => s.settings)
  const setLlmConfig = useUiStore((s) => s.setLlmConfig)
  const t = useT()
  // D1 收尾波：硬件返回 = 收起本 sheet（组件随 open 挂载/卸载，栈内无残留 handler）。
  useBackDismiss(onClose)
  const [url, setUrl] = useState(settings.llmUrl ?? '')
  const initialModel = settings.llmModel ?? ''
  const initialSelect = LLM_MODEL_PRESETS.some((p) => p === initialModel)
    ? initialModel
    : initialModel
      ? CUSTOM_SENTINEL
      : 'deepseek-v4-flash'
  const [modelSelect, setModelSelect] = useState(initialSelect)
  const [modelCustom, setModelCustom] = useState(
    initialSelect === CUSTOM_SENTINEL ? initialModel : '',
  )
  const [key, setKey] = useState('')
  const hasKey = settings.apiKeyRef === 'llm:key'

  // 连通性测试：tiniest chat ping。测试前先把 url/model/key 同步进 store，再调 port。
  // 不同步则 ping 读的是旧 settings，测不出刚填的新配置。
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<PingResult | null>(null)

  const resolvedModel =
    modelSelect === CUSTOM_SENTINEL ? modelCustom.trim() : modelSelect

  async function handlePing() {
    setTesting(true)
    setTestResult(null)
    try {
      // 测表单未保存值：url/model 直传；key 留空时适配器回落已存 secret
      // （只改 url 不重填 key 也能测，不误删旧 key）。
      const r = await di.llm.ping({
        url: url.trim(),
        model: resolvedModel || 'deepseek-v4-flash',
        key: key.trim(),
      })
      setTestResult(r)
    } catch (e) {
      setTestResult({ ok: false, error: e instanceof Error ? e.message : String(e) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 animate-fade-in" onClick={onClose}>
      <div className="w-full max-w-[420px] rounded-screen bg-page p-4 shadow-sheet animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <p className="text-[17px] font-bold text-ink">{t('settings.llmModelTitle')}</p>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="flex size-11 items-center justify-center text-t3 transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card">
            <X size={18} strokeWidth={2} />
          </button>
        </div>
        <p className="mt-1 text-[11px] text-t3">{t('settings.byokHelpLlm')}</p>

        <div className="mt-3 space-y-3">
          <div>
            <label className="text-[11px] text-t2">{t('settings.llmUrlLabel')}</label>
            <input
              className={inputCls}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…/v1/chat/completions"
            />
          </div>
          <div>
            <label className="text-[11px] text-t2">{t('settings.modelLabel')}</label>
            <SelectDropdown
              value={modelSelect}
              options={[
                ...LLM_MODEL_PRESETS.map((p) => ({ value: p, label: p })),
                { value: CUSTOM_SENTINEL, label: t('settings.customOption') },
              ]}
              onChange={(v) => setModelSelect(v)}
              placeholder={t('settings.selectModelPlaceholder')}
            />
            {modelSelect === CUSTOM_SENTINEL && (
              <input
                className={cn(inputCls, 'mt-2')}
                value={modelCustom}
                onChange={(e) => setModelCustom(e.target.value)}
                placeholder={t('settings.modelNamePlaceholder')}
              />
            )}
          </div>
          <div>
            <label className="text-[11px] text-t2">
              {t('settings.apiKeyLabel')}{hasKey ? t('settings.apiKeySetHint') : ''}
            </label>
            <input
              className={inputCls}
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={hasKey ? t('settings.apiKeyKeepPlaceholder') : 'sk-…'}
            />
          </div>
        </div>

        {/* 连通性测试 */}
        <div className="mt-3">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handlePing()}
            className={cn(
              'h-[38px] w-full rounded-btn text-[12px] font-medium transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
              testing
                ? 'bg-brd text-t3'
                : 'border border-brd bg-card text-t2',
            )}
          >
            {testing ? t('settings.testing') : t('settings.testConnection')}
          </button>
          {testResult && (
            <p
              className={cn(
                'mt-2 text-[11px]',
                testResult.ok ? 'text-catProject' : 'text-catFail',
              )}
            >
              {testResult.ok
                ? `✓ +${testResult.latencyMs ?? '?'}ms`
                : `✗ ${testResult.error ?? t('settings.unknownError')}`}
            </p>
          )}
        </div>

        <div className="mt-4 flex gap-2">
          <Button variant="secondary" size="sm" className="h-[38px] flex-1 rounded-btn" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="h-[38px] flex-1 rounded-btn"
            onClick={() => {
              setLlmConfig(url.trim(), resolvedModel || 'deepseek-v4-flash', key)
              onClose()
            }}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function SttSheet({ onClose }: { onClose: () => void }) {
  const settings = useUiStore((s) => s.settings)
  const setSettings = useUiStore((s) => s.setSettings)
  const setSttConfig = useUiStore((s) => s.setSttConfig)
  const t = useT()
  // D1 收尾波：硬件返回 = 收起本 sheet（组件随 open 挂载/卸载，栈内无残留 handler）。
  useBackDismiss(onClose)
  const mode = settings.sttMode
  const [url, setUrl] = useState(settings.sttUrl ?? STT_URL_DEFAULTS[mode] ?? '')
  const [model, setModel] = useState(settings.sttModel ?? '')
  const [key, setKey] = useState('')
  const hasKey = settings.sttKeyRef === 'stt:key'

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 animate-fade-in" onClick={onClose}>
      <div className="w-full max-w-[420px] rounded-screen bg-page p-4 shadow-sheet animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <p className="text-[17px] font-bold text-ink">{t('settings.sttModelTitle')}</p>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="flex size-11 items-center justify-center text-t3 transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card">
            <X size={18} strokeWidth={2} />
          </button>
        </div>
        <p className="mt-1 text-[11px] text-t3">{t('settings.byokHelpStt')}</p>

        <div className="mt-3 space-y-3">
          {/* 模式切换：stream / whisper。立即落 settings.sttMode。 */}
          <div>
            <label className="text-[11px] text-t2">{t('settings.sttModeLabel')}</label>
            <div className="mt-2 flex gap-2">
              {STT_MODES.map((m) => {
                const active = m === mode
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSettings({ sttMode: m })}
                    className={cn(
                      'h-11 flex-1 rounded-[16px] text-[12px] font-medium transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                      active ? 'bg-pri text-white' : 'border border-brd bg-card text-t2',
                    )}
                  >
                    {sttModeLabel(m)}
                  </button>
                )
              })}
            </div>
          </div>

          {/* URL：单字段，含义随 mode 变。 */}
          <div>
            <label className="text-[11px] text-t2">{t('settings.endpointUrlLabel')}</label>
            <input
              className={inputCls}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={STT_URL_PLACEHOLDERS[mode]}
            />
            <p className="mt-1 text-[11px] text-t3">{sttUrlHelp(mode)}</p>
          </div>

          <div>
            <label className="text-[11px] text-t2">{t('settings.modelLabel')}</label>
            <input
              className={inputCls}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={STT_MODEL_PLACEHOLDERS[mode]}
            />
          </div>
          <div>
            <label className="text-[11px] text-t2">
              {t('settings.apiKeyLabel')}{hasKey ? t('settings.apiKeySetHint') : ''}
            </label>
            <input
              className={inputCls}
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={hasKey ? t('settings.apiKeyKeepPlaceholder') : 'sk-…'}
            />
          </div>
        </div>

        <div className="mt-4 flex gap-2">
          <Button variant="secondary" size="sm" className="h-[38px] flex-1 rounded-btn" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="h-[38px] flex-1 rounded-btn"
            onClick={() => {
              setSttConfig(model.trim() || STT_MODEL_DEFAULTS[mode], key)
              setSettings({ sttUrl: url.trim() || undefined })
              onClose()
            }}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </div>
  )
}

// D24: 地理编码 sheet——高德 web 服务 BYOK Key。未配 → 回落 Nominatim（境内常超时，
// 地址退化为坐标）。结构镜像 SttSheet 的单 Key 字段。
function GeocodingSheet({ onClose }: { onClose: () => void }) {
  const settings = useUiStore((s) => s.settings)
  const setGeocodingConfig = useUiStore((s) => s.setGeocodingConfig)
  const t = useT()
  // D1 收尾波：硬件返回 = 收起本 sheet（组件随 open 挂载/卸载，栈内无残留 handler）。
  useBackDismiss(onClose)
  const [key, setKey] = useState('')
  const hasKey = settings.geocodingKeyRef === 'geocoding:key'

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 animate-fade-in" onClick={onClose}>
      <div className="w-full max-w-[420px] rounded-screen bg-page p-4 shadow-sheet animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <p className="text-[17px] font-bold text-ink">{t('settings.geocodingTitle')}</p>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="flex size-11 items-center justify-center text-t3 transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card">
            <X size={18} strokeWidth={2} />
          </button>
        </div>
        <p className="mt-1 text-[11px] text-t3">{t('settings.geocodingHelp')}</p>

        <div className="mt-3 space-y-3">
          <div>
            <label className="text-[11px] text-t2">
              {t('settings.geocodingKeyLabel')}{hasKey ? t('settings.apiKeySetHint') : ''}
            </label>
            <input
              className={inputCls}
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={hasKey ? t('settings.apiKeyKeepPlaceholder') : t('settings.geocodingKeyPlaceholder')}
            />
            <p className="mt-1 text-[11px] text-t3">{t('settings.geocodingKeyHelp')}</p>
          </div>
        </div>

        <div className="mt-4 flex gap-2">
          <Button variant="secondary" size="sm" className="h-[38px] flex-1 rounded-btn" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="h-[38px] flex-1 rounded-btn"
            onClick={() => {
              setGeocodingConfig(key.trim())
              onClose()
            }}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </div>
  )
}

// VLM sheet：含图条目分类的多模态端点（BYOK）。结构镜像 ByokSheet：
// url 必须是完整 chat completions URL（适配器不补 /chat/completions）。
function VlmSheet({ onClose }: { onClose: () => void }) {
  const settings = useUiStore((s) => s.settings)
  const setVlmConfig = useUiStore((s) => s.setVlmConfig)
  const t = useT()
  // D1 收尾波：硬件返回 = 收起本 sheet（组件随 open 挂载/卸载，栈内无残留 handler）。
  useBackDismiss(onClose)
  const [url, setUrl] = useState(settings.vlmUrl ?? BUILTIN_VLM_URL ?? '')
  const initialModel = settings.vlmModel ?? BUILTIN_VLM_MODEL ?? ''
  const initialSelect = VLM_MODEL_PRESETS.some((p) => p === initialModel)
    ? initialModel
    : initialModel
      ? CUSTOM_SENTINEL
      : 'qwen3.5-flash'
  const [modelSelect, setModelSelect] = useState(initialSelect)
  const [modelCustom, setModelCustom] = useState(
    initialSelect === CUSTOM_SENTINEL ? initialModel : '',
  )
  const [key, setKey] = useState('')
  const hasKey = settings.vlmKeyRef === 'vlm:key'

  // 连通性测试：同 ByokSheet——di.llm.ping 直传表单值；key 留空时适配器回落已存 secret。
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<PingResult | null>(null)

  const resolvedModel =
    modelSelect === CUSTOM_SENTINEL ? modelCustom.trim() : modelSelect

  async function handlePing() {
    setTesting(true)
    setTestResult(null)
    try {
      const r = await di.llm.ping({
        url: url.trim(),
        model: resolvedModel || 'qwen3.5-flash',
        key: key.trim(),
      })
      setTestResult(r)
    } catch (e) {
      setTestResult({ ok: false, error: e instanceof Error ? e.message : String(e) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 animate-fade-in" onClick={onClose}>
      <div className="w-full max-w-[420px] rounded-screen bg-page p-4 shadow-sheet animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <p className="text-[17px] font-bold text-ink">{t('settings.vlmModelTitle')}</p>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="flex size-11 items-center justify-center text-t3 transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card">
            <X size={18} strokeWidth={2} />
          </button>
        </div>
        <p className="mt-1 text-[11px] text-t3">{t('settings.byokHelpVlm')}</p>

        <div className="mt-3 space-y-3">
          <div>
            <label className="text-[11px] text-t2">{t('settings.vlmUrlLabel')}</label>
            <input
              className={inputCls}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…/v1/chat/completions"
            />
            <p className="mt-1 text-[11px] text-t3">{t('settings.vlmUrlHelp')}</p>
          </div>
          <div>
            <label className="text-[11px] text-t2">{t('settings.modelLabel')}</label>
            <SelectDropdown
              value={modelSelect}
              options={[
                ...VLM_MODEL_PRESETS.map((p) => ({ value: p, label: p })),
                { value: CUSTOM_SENTINEL, label: t('settings.customOption') },
              ]}
              onChange={(v) => setModelSelect(v)}
              placeholder={t('settings.selectModelPlaceholder')}
            />
            {modelSelect === CUSTOM_SENTINEL && (
              <input
                className={cn(inputCls, 'mt-2')}
                value={modelCustom}
                onChange={(e) => setModelCustom(e.target.value)}
                placeholder={t('settings.modelNamePlaceholder')}
              />
            )}
          </div>
          <div>
            <label className="text-[11px] text-t2">
              {t('settings.apiKeyLabel')}{hasKey ? t('settings.apiKeySetHint') : ''}
            </label>
            <input
              className={inputCls}
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={hasKey ? t('settings.apiKeyKeepPlaceholder') : 'sk-…'}
            />
          </div>
        </div>

        {/* 连通性测试 */}
        <div className="mt-3">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handlePing()}
            className={cn(
              'h-[38px] w-full rounded-btn text-[12px] font-medium transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
              testing
                ? 'bg-brd text-t3'
                : 'border border-brd bg-card text-t2',
            )}
          >
            {testing ? t('settings.testing') : t('settings.testConnection')}
          </button>
          {testResult && (
            <p
              className={cn(
                'mt-2 text-[11px]',
                testResult.ok ? 'text-catProject' : 'text-catFail',
              )}
            >
              {testResult.ok
                ? `✓ +${testResult.latencyMs ?? '?'}ms`
                : `✗ ${testResult.error ?? t('settings.unknownError')}`}
            </p>
          )}
        </div>

        <div className="mt-4 flex gap-2">
          <Button variant="secondary" size="sm" className="h-[38px] flex-1 rounded-btn" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="h-[38px] flex-1 rounded-btn"
            onClick={() => {
              setVlmConfig(url.trim(), resolvedModel || 'qwen3.5-flash', key)
              onClose()
            }}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </div>
  )
}

// 关于 sheet：显示当前版本 / 最新版本 / 检查状态 / 更新日志。镜像 ByokSheet 的
// 底部 sheet 模式。checkForUpdate 走 di.appUpdate（web=fetch GitHub API，Android=同）；
// downloadAndInstall 走 di.appUpdate（Android=原生插件下载安装，web=跳 release 页）。
type CheckState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ok'; info: UpdateInfo }
  | { status: 'error'; message: string }

function AboutSheet({ onClose }: { onClose: () => void }) {
  const isNative = Capacitor.isNativePlatform()
  const t = useT()
  // D1 收尾波：硬件返回 = 收起本 sheet（组件随 open 挂载/卸载，栈内无残留 handler）。
  useBackDismiss(onClose)
  const [state, setState] = useState<CheckState>({ status: 'idle' })
  const [installing, setInstalling] = useState(false)
  const [installErr, setInstallErr] = useState<string | null>(null)
  // 下载进度（仅 Android 原生）：received/total bytes，percent 0-100（-1=总大小未知）。
  // null = 未在下载 / 已重置；非 null 即正在下载或刚完成（UI 据此显示进度条）。
  const [progress, setProgress] = useState<DownloadProgress | null>(null)
  // 下载完成（promise resolve）后系统安装器会拉起，UI 显示「下载完成，等待安装…」短暂态。
  // downloaded flag 在 resolve 时置 true，下次点击安装按钮或关闭 sheet 时重置。
  const [downloaded, setDownloaded] = useState(false)

  async function handleCheck() {
    setState({ status: 'checking' })
    setInstallErr(null)
    try {
      const info = await di.appUpdate.checkForUpdate()
      setState({ status: 'ok', info })
    } catch (e) {
      setState({ status: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  async function handleInstall() {
    if (state.status !== 'ok') return
    setInstalling(true)
    setInstallErr(null)
    setProgress(null)
    setDownloaded(false)
    try {
      await di.appUpdate.downloadAndInstall(state.info, (p) => setProgress(p))
      setDownloaded(true)
    } catch (e) {
      setInstallErr(e instanceof Error ? e.message : String(e))
    } finally {
      setInstalling(false)
    }
  }

  const hasProgress = !!progress
  const showProgressBar = hasProgress && progress!.percent >= 0
  const percentClamped = hasProgress ? Math.max(0, Math.min(100, progress!.percent)) : 0

  const info = state.status === 'ok' ? state.info : null
  const latestLabel = info ? (info.latest === '—' ? t('settings.notReleased') : `v${info.latest}`) : '—'
  const hasUpdate = info?.hasUpdate ?? false

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 animate-fade-in" onClick={onClose}>
      <div className="w-full max-w-[420px] rounded-screen bg-page p-4 shadow-sheet animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <p className="text-[17px] font-bold text-ink">{t('settings.aboutTitle')}</p>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="flex size-11 items-center justify-center text-t3 transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card">
            <X size={18} strokeWidth={2} />
          </button>
        </div>

        <div className="mt-3 space-y-2">
          <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
            <span className="text-[13px] text-t2">{t('settings.currentVersion')}</span>
            <span className="text-[13px] font-medium text-ink">v{__APP_VERSION__}</span>
          </div>
          <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
            <span className="text-[13px] text-t2">{t('settings.latestVersion')}</span>
            <span className={cn('text-[13px] font-medium', hasUpdate ? 'text-catFail' : 'text-ink')}>
              {latestLabel}
              {hasUpdate && ` · ${t('settings.hasUpdate')}`}
            </span>
          </div>
          <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
            <span className="text-[13px] text-t2">{t('settings.runtimeEnv')}</span>
            <span className="text-[13px] text-t3">{isNative ? t('settings.envNative') : t('settings.envPwa')}</span>
          </div>
        </div>

        <div className="mt-3">
          <button
            type="button"
            disabled={state.status === 'checking'}
            onClick={() => void handleCheck()}
            className={cn(
              'h-[38px] w-full rounded-btn text-[12px] font-medium transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
              state.status === 'checking'
                ? 'bg-brd text-t3'
                : 'border border-brd bg-card text-t2',
            )}
          >
            {state.status === 'checking' ? t('settings.checking') : t('settings.checkUpdate')}
          </button>
        </div>

        {state.status === 'error' && (
          <p className="mt-2 text-[11px] text-catFail">✗ {state.message}</p>
        )}
        {info && info.releaseNotes && (
          <div className="mt-3 max-h-[160px] overflow-y-auto rounded-card border border-brd bg-card p-3">
            <p className="mb-1 text-[11px] text-t3">{t('settings.releaseNotes')}</p>
            <div className="prose prose-sm max-w-none text-[12px] leading-relaxed text-t2">
              <Suspense
                fallback={
                  <pre className="m-0 whitespace-pre-wrap font-sans text-[12px] leading-relaxed text-t2">
                    {info.releaseNotes}
                  </pre>
                }
              >
                <ReleaseNotes markdown={info.releaseNotes} />
              </Suspense>
            </div>
          </div>
        )}

        {hasUpdate && (
          <div className="mt-3">
            <Button
              variant="primary"
              size="sm"
              className="h-[38px] w-full rounded-btn"
              disabled={installing || downloaded}
              onClick={() => void handleInstall()}
            >
              <Download size={14} strokeWidth={2} />
              {downloaded
                ? t('settings.downloadDoneWaiting')
                : installing
                  ? t('settings.downloading')
                  : isNative
                    ? t('settings.downloadAndInstall')
                    : t('settings.gotoGithubDownload')}
            </Button>

            {/* 下载进度条：仅 Android 原生 + 正在下载时显示。
                percent=-1（总大小未知）只显示已下载字节无百分比条；否则显示 X.X/Y.Y MB + 百分比条。 */}
            {isNative && installing && hasProgress && (
              <div className="mt-2 rounded-btn border border-brd bg-card p-3">
                {showProgressBar ? (
                  <>
                    <div className="mb-1.5 flex items-center justify-between text-[11px] text-t2">
                      <span>
                        {t('settings.downloadedMb', {
                          received: formatMB(progress!.received),
                          total: formatMB(progress!.total),
                        })}
                      </span>
                      <span className="font-medium text-pri">{progress!.percent}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-priS">
                      <div
                        className="h-full rounded-full bg-pri transition-[width] duration-base ease-out"
                        style={{ width: `${percentClamped}%` }}
                      />
                    </div>
                  </>
                ) : (
                  <div className="flex items-center gap-2 text-[11px] text-t2">
                    <span className="inline-block size-2 animate-pulse rounded-full bg-pri" />
                    <span>{t('settings.downloadingMb', { received: formatMB(progress!.received) })}</span>
                  </div>
                )}
              </div>
            )}

            {installErr && (
              <p className="mt-2 text-[11px] text-catFail">✗ {installErr}</p>
            )}
            {isNative && (
              <p className="mt-2 text-[11px] text-t3">
                {t('settings.installHint')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// 视觉设置两行（嵌入 AI 分组卡，无独立 Card）：视觉理解开关 + 抽帧间隔。
function VisionRows({
  settings,
  setSettings,
}: {
  settings: SettingsType
  setSettings: (patch: Partial<SettingsType>) => void
}) {
  const [frameInput, setFrameInput] = useState(String(settings.videoFrameIntervalSec))
  const t = useT()
  // hydrate 后 settings.videoFrameIntervalSec 才是真实值（mount 时还是 seed 默认）。
  // 同步防显错（10 vs 60）+ 防 onBlur 用 stale 值静默回退已存值。
  useEffect(() => setFrameInput(String(settings.videoFrameIntervalSec)), [settings.videoFrameIntervalSec])
  return (
    <>
      <SettingsRow
        icon={<Film size={15} strokeWidth={2.2} />}
        label={t('settings.visionUnderstanding')}
        help={t('settings.visionHelpDetail')}
        right={
          <Toggle
            checked={settings.videoVisionEnabled}
            onChange={(v) => setSettings({ videoVisionEnabled: v })}
          />
        }
      />
      <RowDivider />
      <SettingsRow
        icon={<Timer size={15} strokeWidth={2.2} />}
        label={t('settings.videoFrameIntervalLabel')}
        disabled={!settings.videoVisionEnabled}
        right={
          <input
            type="number"
            min={1}
            max={60}
            value={frameInput}
            onChange={(e) => setFrameInput(e.target.value)}
            onBlur={() => {
              const n = Math.min(60, Math.max(1, parseInt(frameInput, 10) || 10))
              setFrameInput(String(n))
              setSettings({ videoFrameIntervalSec: n })
            }}
            disabled={!settings.videoVisionEnabled}
            className="w-16 rounded-btn border border-brd bg-card px-2 py-1 text-right text-[13px] text-ink outline-none focus:border-pri disabled:opacity-50"
          />
        }
      />
    </>
  )
}

// 语言切换 sheet（仿 MemorySheet 的底部弹层 + KeySourceSheet 的二选一行）。
// 点击 → setSettings({ language })，store 内同步 setCurrentLang，所有 useT 订阅者即时重渲。
function LanguageSheet({ onClose }: { onClose: () => void }) {
  const setSettings = useUiStore((s) => s.setSettings)
  const lang = useUiStore((s) => s.settings.language) ?? 'zh'
  const t = useT()
  // D1 收尾波：硬件返回 = 收起本 sheet（组件随 open 挂载/卸载，栈内无残留 handler）。
  useBackDismiss(onClose)
  const options: { value: 'zh' | 'en'; label: string }[] = [
    { value: 'zh', label: t('settings.language.zh') },
    { value: 'en', label: t('settings.language.en') },
  ]
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 animate-fade-in" onClick={onClose}>
      <div className="w-full max-w-[420px] rounded-screen bg-page p-4 shadow-sheet animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <p className="text-[17px] font-bold text-ink">{t('settings.language')}</p>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="flex size-11 items-center justify-center text-t3 transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card">
            <X size={18} strokeWidth={2} />
          </button>
        </div>
        <div className="mt-3 space-y-2">
          {options.map((o) => {
            const active = o.value === lang
            return (
              <button
                key={o.value}
                type="button"
                onClick={() => {
                  setSettings({ language: o.value })
                  onClose()
                }}
                className={cn(
                  'flex w-full items-center justify-between rounded-btn border px-4 py-3 text-left text-[13px] transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                  active ? 'border-pri bg-priS text-pri' : 'border-brd bg-card text-ink',
                )}
              >
                <span>{o.label}</span>
                {active && <Check size={16} strokeWidth={2} className="text-pri" />}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export default function Settings() {
  const settings = useUiStore((s) => s.settings)
  const setSettings = useUiStore((s) => s.setSettings)
  const navigate = useNavigate()
  const loadConversation = useUiStore((s) => s.loadConversation)
  const t = useT()
  const theme = settings.theme
  const recordLocation = settings.recordLocation
  // 云端同步（Phase 2）：network 账号可开。guest → toggle disabled + syncRequireNetwork 副标题。
  const account = useAccountStore((s) => s.account)
  const isNetwork = account?.type === 'network'
  const syncEnabled = !!settings.syncEnabled
  const {
    migrating,
    migrationTotal,
    migrationRemaining,
    lastSyncAt,
    pendingCount,
    usedBytes,
    limitBytes,
    storageFull,
    lastError,
    syncing,
    phase,
  } = useSyncStore()
  // 云存储用量文案（limitBytes<0=不限；storageFull 时 label 染 catFail 色）。
  const storageText =
    limitBytes < 0
      ? t('settings.syncStorageUnlimited', { used: formatMB(usedBytes) })
      : t('settings.syncStorage', { used: formatMB(usedBytes), limit: formatMB(limitBytes) })
  // 窄选择器替代 s.entries/s.memories 整表订阅：仅布尔/计数翻转时重渲，
  // 条目/记忆内容变更不再刷整个设置页（导出数值改在打开弹层时快照，见 zipStats）。
  const hasEntries = useUiStore((s) => s.entries.length > 0)
  // P-C：归档记忆不注入 prompt，不计入「生效」条数。
  const enabledMemoryCount = useUiStore((s) => s.memories.reduce((n, m) => n + (m.enabled && !m.archivedAt ? 1 : 0), 0))
  const [editing, setEditing] = useState(false)
  const [editingStt, setEditingStt] = useState(false)
  const [editingVlm, setEditingVlm] = useState(false)
  const [editingAbout, setEditingAbout] = useState(false)
  const [editingGeo, setEditingGeo] = useState(false)
  const [editingSearch, setEditingSearch] = useState(false)
  const [editingMemory, setEditingMemory] = useState(false)
  const [editingLanguage, setEditingLanguage] = useState(false)
  // D9: 导入示例数据状态。导入后 rehydrate 刷新 store；错误显红字提示。
  const [importing, setImporting] = useState(false)
  const [importMsg, setImportMsg] = useState<string | null>(null)
  const [importOk, setImportOk] = useState(false)

  // D10: .zip 导出确认 + 反馈状态。
  const [zipConfirm, setZipConfirm] = useState(false)
  const [zipExporting, setZipExporting] = useState(false)
  const [zipToast, setZipToast] = useState<{ msg: string; ok: boolean } | null>(null)
  // 导出确认弹层的条目/媒体数：打开时 getState() 快照（瞬态 UI 无需响应式），
  // 替代原 s.entries 订阅 + 每次渲染 reduce 全量 parts。
  const [zipStats, setZipStats] = useState<{ entryCount: number; mediaCount: number } | null>(null)

  // D15: Markdown 导出反馈状态（镜像 zip：导出中 + toast）。
  const [mdExporting, setMdExporting] = useState(false)
  const [mdToast, setMdToast] = useState<{ msg: string; ok: boolean } | null>(null)

  // PRD trust pack t1：恢复备份（zip 导入）+ 数据出门 sheet 状态。
  // 两步 API：readBackup（选文件即解析计数）→ 确认 sheet → restoreBackup → rehydrate。
  const [importingBackup, setImportingBackup] = useState(false)
  const [backupConfirm, setBackupConfirm] = useState<{ parsed: ParsedBackup; filename: string } | null>(null)
  const [dataOutOpen, setDataOutOpen] = useState(false)
  const backupFileRef = useRef<HTMLInputElement>(null)

  async function handleBackupPicked(ev: React.ChangeEvent<HTMLInputElement>) {
    const file = ev.target.files?.[0]
    // 重置 input 值：同一文件可再次触发 change。
    ev.target.value = ''
    if (!file) return
    setImportingBackup(true)
    try {
      const parsed = await readBackup(file)
      setBackupConfirm({ parsed, filename: file.name })
    } catch {
      setZipToast({ msg: t('settings.importBackupInvalid'), ok: false })
    } finally {
      setImportingBackup(false)
    }
  }

  async function handleBackupRestore() {
    const bc = backupConfirm
    setBackupConfirm(null)
    if (!bc) return
    setImportingBackup(true)
    try {
      const r = await restoreBackup(bc.parsed)
      await useUiStore.getState().rehydrate()
      // E2 MINOR-2：skippedEntries（整条跳过）/ skippedParts（丢媒体 part）两口径分开报。
      setZipToast({
        msg: t('settings.importBackupDone', { count: r.entries, skippedEntries: r.skippedEntries, skippedParts: r.skippedParts }),
        ok: true,
      })
    } catch (e) {
      setZipToast({ msg: t('settings.importBackupFailed', { error: e instanceof Error ? e.message : String(e) }), ok: false })
    } finally {
      setImportingBackup(false)
    }
  }

  function handleOpenZipConfirm() {
    const all = useUiStore.getState().entries
    setZipStats({ entryCount: all.length, mediaCount: all.reduce((sum, e) => sum + countMedia(e.parts), 0) })
    setZipConfirm(true)
  }

  async function handleZipExport() {
    setZipConfirm(false)
    setZipExporting(true)
    try {
      const result = await exportZip()
      // 用户取消（method=none, ok=false, error='CANCELLED'）——静默，不弹 toast。
      if (!result.ok && result.method === 'none' && result.error === 'CANCELLED') {
        return
      }
      setZipToast({ msg: formatSaveFeedback(result), ok: result.ok })
    } catch (e) {
      setZipToast({ msg: t('settings.exportFailedWith', { error: e instanceof Error ? e.message : String(e) }), ok: false })
    } finally {
      setZipExporting(false)
    }
  }

  // D15: Markdown 导出——走 saveBlob 平台分流，复用 zip 同款 toast 反馈。
  async function handleMarkdownExport() {
    setMdExporting(true)
    try {
      const result = await downloadMarkdown(buildExportMarkdown())
      if (!result.ok && result.method === 'none' && result.error === 'CANCELLED') {
        return
      }
      setMdToast({ msg: formatSaveFeedback(result), ok: result.ok })
    } catch (e) {
      setMdToast({ msg: t('settings.exportFailedWith', { error: e instanceof Error ? e.message : String(e) }), ok: false })
    } finally {
      setMdExporting(false)
    }
  }

  async function handleImportSample() {
    setImporting(true)
    setImportMsg(null)
    try {
      await importSampleData()
      await useUiStore.getState().rehydrate()
      setImportOk(true)
      setImportMsg(t('settings.sampleImported'))
    } catch (e) {
      setImportOk(false)
      setImportMsg(e instanceof Error ? e.message : t('settings.importFailed'))
    } finally {
      setImporting(false)
    }
  }

  // 数据组页脚：空库提示 + 导入反馈（都无则不渲染 footer，SettingsGroup 判空隐藏）。
  const dataFooter =
    !hasEntries || importMsg ? (
      <>
        {!hasEntries && <p>{t('settings.noEntriesToExport')}</p>}
        {importMsg && (
          <p className={cn(importOk ? 'text-catProject' : 'text-catFail')}>
            {importOk ? '✓ ' : '✗ '}
            {importMsg}
          </p>
        )}
      </>
    ) : undefined

  return (
    <div className="px-4 pb-8 pt-4">
      <h1 className="text-[24px] font-bold text-ink">{t('settings.title')}</h1>

      {/* 账号（hero 卡，独立成区） */}
      <AccountSection />

      {/* 通用 */}
      <SettingsGroup label={t('settings.groupGeneral')}>
        <div className="px-4 py-3">
          <div className="flex items-center gap-3">
            <RowIcon>
              <Palette size={15} strokeWidth={2.2} />
            </RowIcon>
            <span className="text-[14px] font-medium text-ink">{t('settings.appearance')}</span>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-1 rounded-[14px] border border-brd/60 bg-page p-1 shadow-inner">
            {THEMES.map((th) => {
              const active = th === theme
              return (
                <button
                  key={th}
                  type="button"
                  onClick={() => setSettings({ theme: th })}
                  className={cn(
                    'h-10 cursor-pointer rounded-[10px] text-[12px] transition-all duration-base ease-out focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                    active
                      ? 'bg-card font-semibold text-ink shadow-sm'
                      : 'font-medium text-t3 hover:text-t2 active:scale-95',
                  )}
                >
                  {themeLabel(th)}
                </button>
              )
            })}
          </div>
        </div>
        <RowDivider />
        <SettingsRow
          icon={<Languages size={15} strokeWidth={2.2} />}
          label={t('settings.language')}
          value={settings.language === 'en' ? t('settings.language.en') : t('settings.language.zh')}
          onClick={() => setEditingLanguage(true)}
        />
      </SettingsGroup>

      {/* AI：三模型 + 视觉 + 记忆。footer 保留 VLM 回落说明（唯一非显然行为）。 */}
      <SettingsGroup label={t('settings.groupAi')} footer={t('settings.vlmFallbackHelp')}>
        <ModelRow
          icon={<Sparkles size={15} strokeWidth={2.2} />}
          label={t('settings.llmModelTitle')}
          value={settings.llmModel || settings.llmProvider}
          hasKey={settings.apiKeyRef === 'llm:key'}
          onClick={() => setEditing(true)}
        />
        <RowDivider />
        <ModelRow
          icon={<Mic size={15} strokeWidth={2.2} />}
          label={t('settings.sttModelTitle')}
          value={settings.sttModel || settings.sttProvider}
          hasKey={settings.sttKeyRef === 'stt:key'}
          onClick={() => setEditingStt(true)}
        />
        <RowDivider />
        <ModelRow
          icon={<Eye size={15} strokeWidth={2.2} />}
          label={t('settings.vlmModelTitle')}
          value={settings.vlmModel || settings.vlmProvider}
          hasKey={settings.vlmKeyRef === 'vlm:key'}
          onClick={() => setEditingVlm(true)}
        />
        <RowDivider />
        <VisionRows settings={settings} setSettings={setSettings} />
        <RowDivider />
        <SettingsRow
          icon={<Brain size={15} strokeWidth={2.2} />}
          label={t('settings.memoryTitle')}
          value={
            enabledMemoryCount > 0
              ? t('settings.memoryActiveCount', { count: enabledMemoryCount })
              : t('settings.memoryNotSet')
          }
          onClick={() => setEditingMemory(true)}
        />
        <RowDivider />
        {/* P-F 周回顾（2026-10-04）：首页惰性汇总上周记录 + CompanionCard 变体提醒查看。
            镜像 MemorySheet 的 autoMemory 行结构（label + hint + Toggle）；undefined 视同开。 */}
        <SettingsRow
          icon={<CalendarRange size={15} strokeWidth={2.2} />}
          label={t('settings.weeklyReview.label')}
          help={t('settings.weeklyReview.hint')}
          right={
            <Toggle
              checked={settings.weeklyReviewEnabled !== false}
              onChange={(v) => setSettings({ weeklyReviewEnabled: v })}
            />
          }
        />
        <RowDivider />
        {/* 网络搜索 Key（2026-09-29 能力大补）：Tavily BYOK，问 AI 搜索意图用。未配 → 搜索意图友好降级。 */}
        <SettingsRow
          icon={<Globe size={15} strokeWidth={2.2} />}
          label={t('settings.searchKey')}
          value={
            settings.searchKeyRef
              ? t('settings.searchValueConfigured')
              : t('settings.keyNotConfigured')
          }
          onClick={() => setEditingSearch(true)}
        />
      </SettingsGroup>

      {/* 记录 */}
      <SettingsGroup label={t('settings.groupCapture')}>
        <SettingsRow
          icon={<MapPin size={15} strokeWidth={2.2} />}
          label={t('settings.recordLocation')}
          help={t('settings.recordLocationHelp')}
          right={
            <Toggle checked={recordLocation} onChange={(v) => setSettings({ recordLocation: v })} />
          }
        />
        <RowDivider />
        {/* D24: 地点编码 Key——高德 BYOK。未自配时：network 账号由服务端内置 Key 反查（随账号）；
            用户自配 Key 优先。 */}
        <SettingsRow
          icon={<KeyRound size={15} strokeWidth={2.2} />}
          label={t('settings.geocodingKey')}
          value={
            settings.geocodingKeyRef
              ? t('settings.geocodingValueConfigured')
              : t('settings.geocodingValueBuiltin')
          }
          onClick={() => setEditingGeo(true)}
        />
      </SettingsGroup>

      {/* 云端同步（Phase 2） */}
      <SettingsGroup label={t('settings.cloudSync')}>
        <SettingsRow
          icon={<Cloud size={15} strokeWidth={2.2} />}
          label={t('settings.cloudSync')}
          help={
            isNetwork
              ? syncEnabled
                ? t('settings.cloudSyncOn')
                : t('settings.cloudSyncOff')
              : t('settings.syncRequireNetwork')
          }
          right={
            <Toggle
              checked={syncEnabled}
              onChange={(v) => {
                if (!isNetwork) return
                setSettings({ syncEnabled: v })
                if (v) void maybeStartSync()
                else stopSync()
              }}
            />
          }
          disabled={!isNetwork}
        />
        {syncEnabled && isNetwork && (
          <>
            <RowDivider />
            {migrating ? (
              <SettingsRow
                icon={<Sparkles size={15} strokeWidth={2.2} />}
                label={t('settings.syncMigrating', {
                  done: migrationTotal - migrationRemaining,
                  total: migrationTotal,
                })}
                right={
                  <div className="h-1.5 w-16 overflow-hidden rounded-full bg-priS">
                    <div
                      className="h-full bg-pri transition-[width] duration-base ease-out"
                      style={{
                        width: `${migrationTotal ? ((migrationTotal - migrationRemaining) / migrationTotal) * 100 : 0}%`,
                      }}
                    />
                  </div>
                }
              />
            ) : syncing ? (
              // 同步进行中：明确告知当前步骤（上传 outbox / 拉取远端）+ 剩余条数实时倒数
              //（flush 每批推送成功即刷 pendingCount），spinner 常驻直到本轮结束。
              <SettingsRow
                icon={<Cloud size={15} strokeWidth={2.2} className="animate-pulse" />}
                label={
                  phase === 'push'
                    ? t('settings.syncUploading')
                    : t('settings.syncPulling')
                }
                value={
                  phase === 'push' && pendingCount > 0
                    ? t('settings.syncPending', { count: pendingCount })
                    : undefined
                }
                right={<Spinner size={14} />}
              />
            ) : (
              <SettingsRow
                icon={<Cloud size={15} strokeWidth={2.2} />}
                label={
                  lastSyncAt ? t('settings.syncLastAt', { time: formatHM(lastSyncAt) }) : t('settings.syncNever')
                }
                value={pendingCount > 0 ? t('settings.syncPending', { count: pendingCount }) : t('settings.syncUpToDate')}
              />
            )}
            <RowDivider />
            <SettingsRow
              icon={<Archive size={15} strokeWidth={2.2} />}
              label={
                storageFull ? <span className="text-catFail">{storageText}</span> : storageText
              }
              value={storageFull ? t('settings.syncStorageFull') : undefined}
            />
            <RowDivider />
            {/* 手动同步：同步异常/等 debounce 时用户可立即触发一轮（引擎未跑/正在跑时禁用防抖动）。 */}
            <SettingsRow
              icon={<RefreshCw size={15} strokeWidth={2.2} className={syncing ? 'animate-spin' : ''} />}
              label={t('settings.syncNow')}
              value={syncing ? t('settings.syncing') : undefined}
              disabled={syncing}
              onClick={() => syncNow()}
            />
            {lastError && (
              <>
                <RowDivider />
                <SettingsRow
                  icon={<AlertCircle size={15} strokeWidth={2.2} />}
                  label={<span className="text-catFail">{t('settings.syncError', { msg: lastError })}</span>}
                />
              </>
            )}
          </>
        )}
      </SettingsGroup>

      {/* 数据 */}
      <SettingsGroup label={t('settings.groupData')} footer={dataFooter}>
        <SettingsRow
          icon={<FileDown size={15} strokeWidth={2.2} />}
          label={t('settings.exportMarkdown')}
          value={mdExporting ? t('settings.exporting') : undefined}
          disabled={!hasEntries || mdExporting}
          onClick={() => void handleMarkdownExport()}
        />
        <RowDivider />
        <SettingsRow
          icon={<Archive size={15} strokeWidth={2.2} />}
          label={t('settings.exportZip')}
          value={zipExporting ? t('settings.exporting') : undefined}
          disabled={!hasEntries || zipExporting}
          onClick={handleOpenZipConfirm}
        />
        <RowDivider />
        {/* PRD trust pack t1: 恢复备份——从导出 .zip 新增式还原（永不覆盖现有数据）。 */}
        <SettingsRow
          icon={<FileUp size={15} strokeWidth={2.2} />}
          label={t('settings.importBackup')}
          help={t('settings.importBackupHelp')}
          value={importingBackup ? t('settings.importing') : undefined}
          disabled={importingBackup}
          onClick={() => backupFileRef.current?.click()}
        />
        <RowDivider />
        <SettingsRow
          icon={<Share2 size={15} strokeWidth={2.2} />}
          label={t('common.share')}
          disabled={!hasEntries || !canShare}
          onClick={() => void handleShare()}
        />
        <RowDivider />
        {/* D9: 示例数据导入——空库时可主动导入 12 条原型记录了解 App。 */}
        <SettingsRow
          icon={<FileInput size={15} strokeWidth={2.2} />}
          label={t('settings.importSample')}
          help={t('settings.sampleDataHelp')}
          value={importing ? t('settings.importing') : undefined}
          disabled={importing}
          onClick={() => void handleImportSample()}
        />
        <RowDivider />
        {/* PRD trust pack t1: 数据出门——按模型聚合的数据上送记录（隐私标识）。 */}
        <SettingsRow
          icon={<Eye size={15} strokeWidth={2.2} />}
          label={t('settings.dataOut')}
          help={t('settings.dataOutHelp')}
          onClick={() => setDataOutOpen(true)}
        />
      </SettingsGroup>

      {/* 恢复备份的文件选择器（隐藏，由「恢复备份」行触发）。 */}
      <input
        ref={backupFileRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => void handleBackupPicked(e)}
      />

      {/* 关于 */}
      <SettingsGroup label={t('settings.groupAbout')}>
        <SettingsRow
          icon={<MessageSquare size={15} strokeWidth={2.2} />}
          label={t('settings.feedback')}
          onClick={() => navigate('/feedback')}
        />
        <RowDivider />
        <SettingsRow
          icon={<Info size={15} strokeWidth={2.2} />}
          label={t('settings.aboutTitle')}
          value={`v${__APP_VERSION__}`}
          onClick={() => setEditingAbout(true)}
        />
      </SettingsGroup>

      {editing && <ByokSheet onClose={() => setEditing(false)} />}
      {editingStt && <SttSheet onClose={() => setEditingStt(false)} />}
      {editingVlm && <VlmSheet onClose={() => setEditingVlm(false)} />}
      {editingAbout && <AboutSheet onClose={() => setEditingAbout(false)} />}
      {editingGeo && <GeocodingSheet onClose={() => setEditingGeo(false)} />}
      {editingSearch && <SearchSheet onClose={() => setEditingSearch(false)} />}
      {editingMemory && (
        <MemorySheet
          onClose={() => setEditingMemory(false)}
          onOpenConversation={(id) => {
            void loadConversation(id).then(() => {
              setEditingMemory(false)
              navigate('/chat')
            })
          }}
        />
      )}
      {editingLanguage && <LanguageSheet onClose={() => setEditingLanguage(false)} />}
      {zipConfirm && zipStats && (
        <ExportConfirmSheet
          scopeLabel={t('settings.scopeAll')}
          filename="aiji-export.zip"
          entryCount={zipStats.entryCount}
          mediaCount={zipStats.mediaCount}
          onClose={() => setZipConfirm(false)}
          onConfirm={() => void handleZipExport()}
        />
      )}
      {backupConfirm && (
        <ExportConfirmSheet
          title={t('settings.importBackupTitle')}
          confirmLabel={t('settings.importBackupConfirm')}
          scopeRowLabel={t('settings.importBackupScope')}
          hideSaveLocation
          scopeLabel={t('settings.scopeAll')}
          filename={backupConfirm.filename}
          entryCount={backupConfirm.parsed.entryCount}
          mediaCount={backupConfirm.parsed.mediaCount}
          onClose={() => setBackupConfirm(null)}
          onConfirm={() => void handleBackupRestore()}
        />
      )}
      {dataOutOpen && <DataOutSheet onClose={() => setDataOutOpen(false)} />}
      <AnimatePresence>
        {zipToast && (
          <Toast
            message={zipToast.msg}
            ok={zipToast.ok}
            onDismiss={() => setZipToast(null)}
          />
        )}
        {mdToast && (
          <Toast
            message={mdToast.msg}
            ok={mdToast.ok}
            onDismiss={() => setMdToast(null)}
          />
        )}
      </AnimatePresence>
    </div>
  )
}
