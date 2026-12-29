import { aiModel, DEFAULT_AI_MODEL, modelLabel } from '@/domain/aiModel'
import './settings.css'
import { lazy, Suspense, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, Archive, Brain, CalendarRange, Check, Cloud, Download, Eye, FileDown, FileInput, FileUp, Film, Globe, Info, KeyRound, Languages, Lock, MapPin, MessageSquare, Mic, SlidersHorizontal, RefreshCw, Share2, Sparkles, Timer } from 'lucide-react'
import { Capacitor } from '@capacitor/core'
import { AnimatePresence } from 'framer-motion'
import { Button, Spinner, Toast, Sheet, cn } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import { t } from '@/app/i18n'
import { getCurrentLang } from '@/app/currentLang'
import { di } from '@/app/di'
import { maybeStartSync, stopSync, syncNow } from '@/app/syncEngine'
import { useSyncStore } from '@/app/syncStore'
import { useAccountStore } from '@/app/accountStore'
import { exportZip, type PartialZip } from '@/adapters/zipExport'
import { readBackup, restoreBackup, type ParsedBackup } from '@/adapters/zipImport'
import { canShareFiles, saveBlob, type SaveResult } from '@/adapters/fileShare'
import { importSampleData } from '@/adapters/dexieStorage'
import { ByokSheet, SttSheet, GeocodingSheet } from './ModelSheets'
import { Toggle } from './Toggle'
import { AccountSection, KeySourceSheet } from './AccountSection'
import { SearchSheet } from './SearchSheet'
import { MemorySheet } from './MemorySheet'
import { DataOutSheet } from './DataOutSheet'
import { PreferenceDetails, RowDivider, SettingsGroup, SettingsRow } from './group'
import type { UpdateInfo, DownloadProgress } from '@/ports'
import type { Settings as SettingsType } from '@/domain/types'

type Theme = 'light' | 'dark' | 'system'

// releaseNotes Markdown 渲染按需加载（react-markdown+remark-gfm ~30kB gzip 不进本 chunk）：
// 仅 AboutSheet 检查更新返回 releaseNotes 时拉取；加载中退回纯文本 pre，数值/内容不变。
const ReleaseNotes = lazy(() => import('./ReleaseNotes'))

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
    const title = e.title || ai?.titleSuggestion || fallbackTitle || t('settings.mdNoTitle')
    lines.push(`## ${title}`)
    lines.push('')
    lines.push(`_${e.createdAt}_`)
    lines.push('')
    const bodyLines: string[] = []
    for (const p of e.parts) {
      if (p.type === 'text') bodyLines.push(p.content)
      else {
        if (p.type === 'video' && p.caption) bodyLines.push(p.caption)
        if (p.transcript) bodyLines.push(p.transcript)
      }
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
  warning,
  notice,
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
  warning?: string
  notice?: string
  scopeLabel: string
  filename: string
  entryCount: number
  mediaCount: number
  onClose: () => void
  onConfirm: () => void
}) {
  const t = useT()
  const isNative = Capacitor.isNativePlatform()
  const locationHint = canShareFiles()
    ? t('settings.locShareSheet')
    : isNative
      ? t('settings.locDocuments')
      : t('settings.locDownloads')
  return (
    <Sheet title={title ?? t('settings.exportConfirmTitle')} onClose={onClose}>
      {warning && <p role="alert" className="text-[14px] leading-6 text-catFail">{warning}</p>}
      {notice && <p className="text-[14px] leading-6 text-t2">{notice}</p>}
      <div className="pref-info">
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
          <span className="ml-2 min-w-0 text-right text-[12px] font-medium text-ink [overflow-wrap:anywhere]">{filename}</span>
        </div>
        {!hideSaveLocation && (
          <div className="flex items-center justify-between rounded-card border border-brd bg-card px-3 py-2.5">
            <span className="text-[13px] text-t2">{t('settings.saveLocation')}</span>
            <span className="text-[12px] font-medium text-t2">{locationHint}</span>
          </div>
        )}
      </div>

      <div className="mt-4 flex gap-2">
        <Button variant="secondary" size="sm" className="h-11 flex-1 rounded-btn" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          className="h-11 flex-1 rounded-btn"
          onClick={onConfirm}
        >
          {confirmLabel ?? t('settings.confirmExport')}
        </Button>
      </div>
    </Sheet>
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
  const t = useT()
  return (
    <SettingsRow icon={icon} label={label} onClick={onClick} help={value}
      value={<span className={cn('model-key', hasKey && 'is-set')}>
        {t(hasKey ? 'settings.keyConfigured' : 'settings.keyNotConfigured')}
      </span>} />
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
    <Sheet title={t('settings.aboutTitle')} onClose={onClose}>
      <div aria-hidden className="profile-landscape about-print" data-cover="coast" />
      <div className="pref-info">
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
            'h-11 w-full rounded-btn text-[12px] font-medium transition duration-base ease-out cursor-pointer active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-pri/40 focus-visible:ring-offset-2 focus-visible:ring-offset-card',
            state.status === 'checking'
              ? 'bg-brd text-t3'
              : 'border border-brd bg-card text-t2',
          )}
        >
          {state.status === 'checking' ? t('settings.checking') : t('settings.checkUpdate')}
        </button>
      </div>

      {state.status === 'error' && (
        <p className="mt-2 text-[13px] text-catFail">✗ {state.message}</p>
      )}
      {info && info.releaseNotes && (
        <div className="mt-3 max-h-[160px] overflow-y-auto rounded-card border border-brd bg-card p-3">
          <p className="mb-1 text-[13px] text-t3">{t('settings.releaseNotes')}</p>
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
            className="h-11 w-full rounded-btn"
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
                  <div className="mb-1.5 flex items-center justify-between text-[13px] text-t2">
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
                <div className="flex items-center gap-2 text-[13px] text-t2">
                  <span className="inline-block size-2 animate-pulse rounded-full bg-pri" />
                  <span>{t('settings.downloadingMb', { received: formatMB(progress!.received) })}</span>
                </div>
              )}
            </div>
          )}

          {installErr && (
            <p className="mt-2 text-[13px] text-catFail">✗ {installErr}</p>
          )}
          {isNative && (
            <p className="mt-2 text-[13px] text-t3">
              {t('settings.installHint')}
            </p>
          )}
        </div>
      )}
    </Sheet>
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
  const [frameInput, setFrameInput] = useState(String(settings.videoFrameIntervalSec ?? 10))
  const t = useT()
  return (
    <>
      <SettingsRow
        icon={<Film />}
        label={t('settings.vision')}
        help={t('settings.visionHint')}
        right={
          <Toggle
            label={t('settings.vision')} checked={!!settings.videoVisionEnabled}
            onChange={(v) => setSettings({ videoVisionEnabled: v })}
          />
        }
      />
      <RowDivider />
      <SettingsRow
        icon={<Timer />}
        label={t('settings.videoFrameIntervalLabel')}
        disabled={!settings.videoVisionEnabled}
        right={
          <input
            aria-label={t('settings.videoFrameIntervalLabel')}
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
            className="h-11 w-16 rounded-btn border border-brd bg-card px-2 py-1 text-center text-[16px] text-ink outline-none focus:border-pri disabled:opacity-50"
          />
        }
      />
    </>
  )
}

function LanguageSheet({ onClose }: { onClose: () => void }) {
  const setSettings = useUiStore(s => s.setSettings)
  const t = useT()
  const current = getCurrentLang()
  return (
    <Sheet title={t('settings.language')} onClose={onClose}>
      <div className="pref-options">
        {(['zh', 'en'] as const).map(language => (
          <button key={language} type="button" lang={language} aria-pressed={current === language}
            onClick={() => { setSettings({ language }); onClose() }}>
            {t(language === 'zh' ? 'settings.language.zh' : 'settings.language.en')}
            {language === current && <Check size={18} aria-hidden />}
          </button>
        ))}
      </div>
    </Sheet>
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
  const syncEnabled = isNetwork && !!settings.syncEnabled
  const builtin = isNetwork && settings.keySource === 'builtin'
  const [sourceOpen, setSourceOpen] = useState(false)
  const {
    migrating,
    migrationTotal,
    migrationRemaining,
    lastSyncAt,
    pendingCount,
    pendingMediaDownloads,
    pendingMediaUploads,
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
  const [partialZip, setPartialZip] = useState<PartialZip | null>(null)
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
    setZipToast(null)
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
      const { missingMediaCount, affectedEntryCount, mediaCount } = bc.parsed
      setZipToast(missingMediaCount ? {
        msg: t('settings.zipRestoreIncomplete', { count: r.entries, missing: missingMediaCount, entries: affectedEntryCount }),
        ok: false,
      } : {
        msg: t('settings.importBackupDone', { count: r.entries, media: mediaCount }),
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
    const refs = new Set<string>()
    for (const e of all) for (const part of e.parts) if (part.type !== 'text') refs.add(part.ref)
    setZipToast(null)
    setZipStats({ entryCount: all.length, mediaCount: refs.size })
  }

  async function handleZipExport(partial?: PartialZip) {
    setZipStats(null)
    setPartialZip(null)
    setZipExporting(true)
    try {
      let result: SaveResult
      if (partial) {
        result = await partial.save()
      } else {
        const exported = await exportZip()
        if (exported.partial) {
          setPartialZip(exported.partial)
          return
        }
        result = exported
      }
      if (!result.ok && result.method === 'none' && result.error === 'CANCELLED') return
      const feedback = formatSaveFeedback(result)
      setZipToast(partial && result.ok ? {
        msg: t('settings.zipPartialSaved', { result: feedback, count: partial.missingMediaCount }),
        ok: false,
      } : { msg: feedback, ok: result.ok })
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

  // 将导入结果放在工具旁，展开面板后可继续查看。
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
    <div className="preferences">
      <AccountSection key={account?.id} />

      <SettingsGroup label={t('settings.themeSwitch')}>
        <div className="appearance-picker" role="group" aria-label={t('settings.appearance')}>
          {THEMES.map(item => (
            <button key={item} type="button" aria-pressed={theme === item} data-mode={item}
              onClick={() => setSettings({ theme: item })}>
              <span className="appearance-art" aria-hidden>
                <span className="appearance-paper"><i /><i /><i /></span>
                {item === theme && <span className="appearance-checked"><Check size={13} strokeWidth={3} /></span>}
              </span>
              <span>{themeLabel(item)}</span>
            </button>
          ))}
        </div>
        <RowDivider />
        <SettingsRow icon={<Languages />} label={t('settings.language')}
          value={getCurrentLang() === 'en' ? t('settings.language.en') : t('settings.language.zh')}
          onClick={() => setEditingLanguage(true)} />
      </SettingsGroup>

      <SettingsGroup label={t('settings.aiGroup')}>
        <SettingsRow
          icon={<Brain />}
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
          icon={<CalendarRange />}
          label={t('settings.weeklyReview.label')}
          help={t('settings.weeklyReview.hint')}
          right={
            <Toggle
              label={t('settings.weeklyReview.label')}
              checked={settings.weeklyReviewEnabled !== false}
              onChange={(v) => setSettings({ weeklyReviewEnabled: v })}
            />
          }
        />
        <RowDivider />
        <SettingsRow icon={<MapPin />} label={t('settings.recordLocation')}
          help={t('settings.recordLocationHelp')}
          right={<Toggle label={t('settings.recordLocation')} checked={!!recordLocation}
            onChange={v => setSettings({ recordLocation: v })} />} />
        <RowDivider />
        <PreferenceDetails icon={<SlidersHorizontal />} label={t('settings.modelConfig')}
          help={t('settings.modelSummary')} value={t(builtin ? 'settings.builtIn' : 'settings.userKeys')}>
          {isNetwork && (
            <>
              <SettingsRow icon={<KeyRound />} label={t('settings.source')}
                value={t(builtin ? 'settings.builtIn' : 'settings.userKeys')} onClick={() => setSourceOpen(true)} />
              {builtin && <p className="pref-caption px-4">{t('settings.modelHint')}</p>}
              <RowDivider />
            </>
          )}
          {builtin ? (
            <>
              <SettingsRow icon={<Sparkles />} label={t('settings.llmModelTitle')} value={modelLabel(DEFAULT_AI_MODEL)} />
              <RowDivider />
              <SettingsRow icon={<Mic />} label={t('settings.sttModelTitle')} value={t('settings.builtIn')} />
            </>
          ) : (
            <>
              <ModelRow icon={<Sparkles />} label={t('settings.llmModelTitle')}
                value={modelLabel(aiModel(settings.llmUrl, settings.llmModel))} hasKey={settings.apiKeyRef === 'llm:key'}
                onClick={() => setEditing(true)} />
              <RowDivider />
              <ModelRow icon={<Mic />} label={t('settings.sttModelTitle')}
                value={settings.sttModel || settings.sttProvider || t('settings.noProvider')}
                hasKey={settings.sttKeyRef === 'stt:key'} onClick={() => setEditingStt(true)} />
            </>
          )}
          <RowDivider />
          <VisionRows key={settings.videoFrameIntervalSec} settings={settings} setSettings={setSettings} />
          <RowDivider />
          {/* 网络搜索 Key（2026-09-29 能力大补）：Tavily BYOK，问 AI 搜索意图用。未配 → 搜索意图友好降级。 */}
          <SettingsRow
            icon={<Globe />}
            label={t('settings.searchKey')}
            value={
              settings.searchKeyRef
                ? t('settings.searchValueConfigured')
                : t('settings.keyNotConfigured')
            }
            onClick={() => setEditingSearch(true)}
          />
          <RowDivider />
          <SettingsRow
            icon={<KeyRound />}
            label={t('settings.location')}
            value={
              settings.geocodingKeyRef
                ? t('settings.geocodingValueConfigured')
                : isNetwork ? t('settings.geocodingValueBuiltin') : t('settings.noAddress')
            }
            onClick={() => setEditingGeo(true)}
          />
        </PreferenceDetails>
      </SettingsGroup>

      <SettingsGroup label={t('settings.privacy')}>
        <SettingsRow
          icon={<Lock />}
          label={t('private.title')}
          help={t('private.settingsHelp')}
          value={t('private.hintLocked')}
          onClick={() => navigate('/private')}
        />
        <RowDivider />
        <SettingsRow
          icon={<Cloud />}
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
              label={t('settings.cloudSync')} disabled={!isNetwork} checked={syncEnabled}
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
                icon={<Sparkles />}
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
                icon={<Cloud className="animate-pulse" />}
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
                icon={<Cloud />}
                label={
                  lastSyncAt ? t('settings.syncLastAt', { time: formatHM(lastSyncAt) }) : t('settings.syncNever')
                }
                value={pendingCount > 0 ? t('settings.syncPending', { count: pendingCount })
                  : pendingMediaUploads > 0 ? t('settings.syncMediaUploadPending', { count: pendingMediaUploads })
                  : pendingMediaDownloads > 0 ? t('settings.syncMediaPending', { count: pendingMediaDownloads })
                  : lastSyncAt && !lastError && !storageFull ? t('settings.syncUpToDate') : undefined}
              />
            )}
            <RowDivider />
            <SettingsRow
              icon={<Archive />}
              label={
                storageFull ? <span className="text-catFail">{storageText}</span> : storageText
              }
              value={storageFull ? t('settings.syncStorageFull') : undefined}
            />
            <RowDivider />
            {/* 手动同步：同步异常/等 debounce 时用户可立即触发一轮（引擎未跑/正在跑时禁用防抖动）。 */}
            <SettingsRow
              icon={<RefreshCw className={syncing ? 'animate-spin' : ''} />}
              label={t('settings.syncNow')}
              value={syncing ? t('settings.syncing') : undefined}
              disabled={syncing}
              onClick={() => syncNow()}
            />
            {lastError && (
              <>
                <RowDivider />
                <SettingsRow
                  icon={<AlertCircle />}
                  label={<span role="status" className="text-catFail">{t('settings.syncError', { msg: lastError })}</span>}
                />
              </>
            )}
          </>
        )}
        <RowDivider />
        <PreferenceDetails icon={<Archive />} label={t('settings.backup')} help={t('settings.backupSummary')}>
          <SettingsRow
            icon={<FileDown />}
            label={t('settings.exportMarkdown')}
            value={mdExporting ? t('settings.exporting') : undefined}
            disabled={!hasEntries || mdExporting}
            onClick={() => void handleMarkdownExport()}
          />
          <RowDivider />
          <SettingsRow
            icon={<Archive />}
            label={t('settings.exportZip')}
            value={zipExporting ? t('settings.exporting') : undefined}
            disabled={!hasEntries || zipExporting || importingBackup}
            onClick={handleOpenZipConfirm}
          />
          <RowDivider />
          {/* PRD trust pack t1: 恢复备份——从导出 .zip 新增式还原（永不覆盖现有数据）。 */}
          <SettingsRow
            icon={<FileUp />}
            label={t('settings.importBackup')}
            help={t('settings.importBackupHelp')}
            value={importingBackup ? t('settings.importing') : undefined}
            disabled={importingBackup || zipExporting}
            onClick={() => backupFileRef.current?.click()}
          />
          <RowDivider />
          <SettingsRow
            icon={<Share2 />}
            label={t('common.share')}
            disabled={!hasEntries || !canShare}
            onClick={() => void handleShare()}
          />
          <RowDivider />
          {/* D9: 示例数据导入——空库时可主动导入 12 条原型记录了解 App。 */}
          <SettingsRow
            icon={<FileInput />}
            label={t('settings.importSample')}
            help={t('settings.sampleDataHelp')}
            value={importing ? t('settings.importing') : undefined}
            disabled={importing}
            onClick={() => void handleImportSample()}
          />
          {zipToast && !zipToast.ok && (
            <p role="alert" className="px-4 pb-3 text-[13px] leading-5 text-catFail">{zipToast.msg}</p>
          )}
          {dataFooter && <div className="pref-caption px-4 pb-3" role="status">{dataFooter}</div>}
        </PreferenceDetails>
        <RowDivider />
        {/* PRD trust pack t1: 数据出门——按模型聚合的数据上送记录（隐私标识）。 */}
        <SettingsRow
          icon={<Eye />}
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
      <SettingsGroup label={t('settings.settingsTools')}>
        <SettingsRow
          icon={<MessageSquare />}
          label={t('settings.feedback')}
          onClick={() => navigate('/feedback')}
        />
        <RowDivider />
        <SettingsRow
          icon={<Info />}
          label={t('settings.aboutTitle')}
          value={`v${__APP_VERSION__}`}
          onClick={() => setEditingAbout(true)}
        />
      </SettingsGroup>

      {sourceOpen && isNetwork && <KeySourceSheet open current={settings.keySource ?? 'byok'} onClose={() => setSourceOpen(false)} />}
      {editing && <ByokSheet onClose={() => setEditing(false)} />}
      {editingStt && <SttSheet onClose={() => setEditingStt(false)} />}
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
      {zipStats && (
        <ExportConfirmSheet
          scopeLabel={t('settings.scopeAll')}
          filename="aiji-export.zip"
          entryCount={zipStats.entryCount}
          mediaCount={zipStats.mediaCount}
          onClose={() => setZipStats(null)}
          onConfirm={() => void handleZipExport()}
        />
      )}
      {partialZip && (
        <ExportConfirmSheet
          title={t('settings.zipIncompleteTitle')}
          confirmLabel={t('settings.zipPartialConfirm')}
          scopeLabel={t('settings.scopeAll')}
          filename={partialZip.filename}
          entryCount={partialZip.entryCount}
          mediaCount={partialZip.mediaCount}
          warning={t('settings.zipMissing', { count: partialZip.missingMediaCount, entries: partialZip.affectedEntryCount })}
          notice={t('settings.zipPartialHint')}
          onClose={() => setPartialZip(null)}
          onConfirm={() => void handleZipExport(partialZip)}
        />
      )}
      {backupConfirm && (
        <ExportConfirmSheet
          title={t('settings.importBackupTitle')}
          confirmLabel={t(backupConfirm.parsed.missingMediaCount ? 'settings.zipRestorePartial' : 'settings.importBackupConfirm')}
          warning={backupConfirm.parsed.missingMediaCount ? t('settings.zipRestoreWarning', {
            count: backupConfirm.parsed.missingMediaCount,
            entries: backupConfirm.parsed.affectedEntryCount,
          }) : undefined}
          notice={backupConfirm.parsed.recoveredMediaCount
            ? t('settings.zipRecovered', { count: backupConfirm.parsed.recoveredMediaCount }) : undefined}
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
        {zipToast?.ok && (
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
