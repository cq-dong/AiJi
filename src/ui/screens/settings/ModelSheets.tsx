import { aiModel, DEFAULT_AI_MODEL, DEFAULT_AI_URL, modelLabel } from '@/domain/aiModel'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Activity, Check, ChevronDown, CircleAlert, CircleCheck, KeyRound, Link2, type LucideIcon } from 'lucide-react'
import { Button, Sheet, Spinner, cn } from '@/ui/components'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import { di } from '@/app/di'
import {
  BUILTIN_STT_URL_STREAM, BUILTIN_STT_URL_WHISPER,
  BUILTIN_STT_MODEL_STREAM, BUILTIN_STT_MODEL_WHISPER,
} from '@/adapters/builtinDefaults'
import './modelSheets.css'

type SheetProps = { onClose: () => void }
type PingResult = Awaited<ReturnType<typeof di.llm.ping>>

// 原生可能缩小 WebView，也可能注入 --safe-ime。浏览器还可能只缩小可视视口。
// 仅在此 Sheet 内合并遮挡量，滚动表单自身，避免移动背后的设置列表。
function useModelViewport() {
  const ref = useRef<HTMLDivElement>(null)
  const [inlineActions, setInlineActions] = useState(false)
  useEffect(() => {
    const root = ref.current
    const scroller = root?.querySelector('.model-fields')?.parentElement
    const panel = scroller?.parentElement
    if (!root || !scroller || !panel) return
    const viewport = window.visualViewport
    const reveal = () => {
      const input = document.activeElement
      if (!(input instanceof HTMLElement) || !scroller.contains(input)) return
      const bounds = scroller.getBoundingClientRect()
      const field = input.getBoundingClientRect()
      const margin = Math.min(8, Math.max(0, (bounds.height - field.height) / 2))
      if (field.bottom > bounds.bottom) scroller.scrollTop += field.bottom - bounds.bottom + margin
      else if (field.top < bounds.top) scroller.scrollTop += field.top - bounds.top - margin
    }
    const resize = () => {
      const top = viewport?.offsetTop ?? 0
      const covered = viewport ? Math.max(0, window.innerHeight - viewport.height - top) : 0
      root.style.setProperty('--model-top', `${top}px`)
      root.style.setProperty('--model-bottom', `${covered}px`)
      reveal()
    }
    resize()
    // contentRect 已扣除安全区和键盘。横屏输入时，若标题和底栏会挤掉字段，
    // 让操作按钮跟在表单末尾滚动，键盘收起后再固定。
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => {
      const size = entries.find((entry) => entry.target === panel)
      if (size) setInlineActions(size.contentRect.height < 224)
      reveal()
    }) : null
    observer?.observe(panel)
    observer?.observe(scroller)
    scroller.addEventListener('focusin', reveal)
    viewport?.addEventListener('resize', resize)
    viewport?.addEventListener('scroll', resize)
    window.addEventListener('resize', resize)
    return () => {
      observer?.disconnect()
      scroller.removeEventListener('focusin', reveal)
      viewport?.removeEventListener('resize', resize)
      viewport?.removeEventListener('scroll', resize)
      window.removeEventListener('resize', resize)
    }
  }, [])
  return { ref, inlineActions }
}

function ConfigSheet({ title, help, onClose, onSave, onEdit, clearsKey, disableSave, children }: SheetProps & {
  title: string
  help: string
  onSave: () => void
  onEdit?: () => void
  clearsKey: boolean
  disableSave?: boolean
  children: ReactNode
}) {
  const t = useT()
  const warningId = useId()
  const { ref, inlineActions } = useModelViewport()
  const actions = (
    <div className="grid w-full shrink-0 grid-cols-[2fr_3fr] gap-x-3 gap-y-2 border-t border-brd pt-3">
      {clearsKey && (
        <p id={warningId} role="alert" className="col-span-2 flex gap-1.5 text-[13px] leading-5 text-amber-800 dark:text-amber-300">
          <CircleAlert className="mt-0.5 shrink-0" size={15} aria-hidden />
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
        disabled={disableSave}
        aria-describedby={clearsKey ? warningId : undefined}
        onClick={() => {
          onSave()
          onClose()
        }}
      >
        {t('common.save')}
      </Button>
    </div>
  )

  return (
    <div ref={ref} className="model-sheet contents [&_h2]:[font-family:var(--paper-type,serif)] [&_h2]:font-[550] [&_h2]:text-pri">
      <Sheet title={title} onClose={onClose} footer={inlineActions ? undefined : actions}>
        {/* 表单内的滚动和文本选择不应触发拖拽关闭。 */}
        <div
          className="model-fields grid min-w-0 shrink-0 gap-4 pb-1 text-[13px] leading-5 text-t2"
          onPointerDownCapture={(event) => event.stopPropagation()}
          onChange={onEdit}
        >
          <p>{help}</p>
          {children}
        </div>
        {inlineActions && actions}
      </Sheet>
    </div>
  )
}

type FieldValue = { value: string; onChange: (value: string) => void }

function TextField({ label, value, onChange, placeholder, help, icon: Icon, password, configured, url }: FieldValue & {
  label: string
  placeholder: string
  help?: ReactNode
  icon?: LucideIcon
  password?: boolean
  configured?: boolean
  url?: boolean
}) {
  const t = useT()
  const id = useId()
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2">
        <label htmlFor={id} className="text-[14px] font-semibold text-ink">{label}</label>
        {configured && (
          <span className="inline-flex items-center gap-1 text-pri">
            <Check size={14} aria-hidden />{t('settings.keyConfigured')}
          </span>
        )}
      </div>
      <div className="relative">
        {Icon && <Icon className="model-field-icon left-3" size={17} strokeWidth={1.8} aria-hidden />}
        <input
          id={id}
          className="model-control"
          type={password ? 'password' : 'text'}
          inputMode={url ? 'url' : undefined}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={help ? `${id}-help` : undefined}
        />
      </div>
      {help && <div id={`${id}-help`} className="mt-1.5">{help}</div>}
    </div>
  )
}

function KeyField({ configured, geocoding, canTest, value, onChange }: FieldValue & {
  configured: boolean
  geocoding?: boolean
  canTest?: boolean
}) {
  const t = useT()
  // 主模型更换服务地址时不得复用旧密钥。
  const placeholder = configured
    ? canTest ? t('settings.model.testSaved') : '••••••'
    : geocoding ? t('settings.geocodingKeyPlaceholder') : 'sk-…'
  return (
    <TextField
      label={geocoding ? t('settings.geocodingKeyLabel') : t('settings.apiKeyLabel')}
      password
      configured={configured}
      icon={KeyRound}
      placeholder={placeholder}
      value={value}
      onChange={onChange}
      help={geocoding && t('settings.geocodingKeyHelp')}
    />
  )
}

// LLM 模型预设。选「自定义…」时展开一个自由 input。
const LLM_MODEL_PRESETS = [
  DEFAULT_AI_MODEL,
  'qwen3.5-flash',
  'qwen-vl-max',
  'gpt-4o',
  'claude-sonnet-5',
  'qwen-plus',
  'gemini-2-flash',
] as const
const CUSTOM_SENTINEL = '__custom'

// 404 的原因由适配器判定，区分模型错误和接口路径错误。
function pingHint(r: PingResult, t: ReturnType<typeof useT>): string | null {
  if (r.ok) return null
  const s = r.status
  if (s === 404) return r.cause === 'model' ? t('settings.pingModelNotFound') : t('settings.ping404')
  if (s === 401) return t('settings.ping401')
  if (s === 403) return t('settings.ping403')
  if (s === 400) return t('settings.ping400')
  if (s === 429) return t('settings.ping429')
  if (s && s >= 500) return t('settings.ping5xx')
  return null
}

function PingResultLine({ result }: { result: PingResult }) {
  const t = useT()
  const hint = pingHint(result, t)
  const error = result.error ?? t('settings.unknownError')
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [result])

  return (
    <div ref={ref} className="mt-2 flex gap-2 rounded-btn bg-page px-3 py-2.5">
      {result.ok ? (
        <>
          <CircleCheck size={16} className="mt-0.5 shrink-0 text-pri" aria-hidden />
          <span className="font-medium text-ink">{t('settings.model.connected')}</span>
          <span className="ml-auto tabular-nums">+{result.latencyMs ?? '?'}ms</span>
        </>
      ) : (
        <>
          <CircleAlert size={16} className="mt-0.5 shrink-0 text-catFail dark:text-red-300" aria-hidden />
          <div className="min-w-0">
            <p className="font-medium text-ink">{hint ?? error}</p>
            {hint && <p className="mt-1">{error}</p>}
          </div>
        </>
      )}
    </div>
  )
}

export function ByokSheet({ onClose }: SheetProps) {
  const t = useT()
  const settings = useUiStore((s) => s.settings)
  const save = useUiStore((s) => s.setLlmConfig)
  const presets = LLM_MODEL_PRESETS
  const initialModel = aiModel(settings.llmUrl, settings.llmModel)
  const custom = !presets.some((preset) => preset === initialModel)
  const [choice, setChoice] = useState(custom ? CUSTOM_SENTINEL : initialModel)
  const [name, setName] = useState(custom ? initialModel : '')
  const [url, setUrl] = useState(settings.llmUrl ?? DEFAULT_AI_URL)
  const [key, setKey] = useState('')
  const configured = settings.apiKeyRef === 'llm:key'
  const [removeKey, setRemoveKey] = useState(false)
  const changedEndpoint = url.trim() !== (settings.llmUrl ?? DEFAULT_AI_URL).trim()
  const needsNewKey = changedEndpoint && !key.trim() && !removeKey
  const keepKey = configured && !key.trim() && !removeKey && !changedEndpoint
  const model = choice === CUSTOM_SENTINEL ? name.trim() || presets[0] : choice
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<PingResult | null>(null)
  const revision = useRef(0)

  // 直接测试表单草稿。用户在等待时编辑配置，旧测试结果不再适用。
  function invalidatePing() {
    revision.current++
    setResult(null)
  }

  async function handlePing() {
    const tested = revision.current
    setTesting(true)
    setResult(null)
    try {
      const response = await di.llm.ping({
        url: url.trim(), model, key: key.trim(),
      })
      if (tested === revision.current) setResult(response)
    } catch (error) {
      if (tested === revision.current) {
        setResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    } finally {
      setTesting(false)
    }
  }

  return (
    <ConfigSheet
      title={t('settings.llmModelTitle')}
      help={t('settings.byokHelpLlm')}
      onClose={onClose}
      onEdit={invalidatePing}
      clearsKey={removeKey}
      disableSave={!url.trim() || (configured && needsNewKey) || (choice === CUSTOM_SENTINEL && !name.trim())}
      onSave={() => {
        if (keepKey) useUiStore.getState().setSettings({ llmUrl: url.trim(), llmModel: model })
        else save(url.trim(), model, key.trim())
      }}
    >
      <TextField
        label={t('settings.llmUrlLabel')}
        url
        icon={Link2}
        placeholder="https://…/v1"
        value={url}
        onChange={setUrl}
        help={t('settings.llmUrlHelp')}
      />
      <div className="min-w-0">
        <label className="block">
          <span className="text-[14px] font-semibold text-ink">{t('settings.modelLabel')}</span>
          <span className="relative mt-1.5 block">
            <select
              className="model-control cursor-pointer appearance-none"
              value={choice}
              onChange={(e) => setChoice(e.target.value)}
            >
              {presets.map((preset) => <option key={preset} value={preset}>{modelLabel(preset)}</option>)}
              <option value={CUSTOM_SENTINEL}>{t('settings.customOption')}</option>
            </select>
            <ChevronDown size={18} className="model-field-icon right-3" aria-hidden />
          </span>
        </label>
        {choice === CUSTOM_SENTINEL && (
          <input
            className="model-control mt-2"
            aria-label={t('settings.modelNamePlaceholder')}
            placeholder={t('settings.modelNamePlaceholder')}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </div>
      <div className="space-y-1">
        <KeyField configured={configured && !changedEndpoint} canTest value={key} onChange={next => {
          setKey(next)
          if (next.trim()) setRemoveKey(false)
        }} />
        {configured && !key.trim() && (
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-4 accent-pri" checked={removeKey} onChange={event => setRemoveKey(event.target.checked)} />
            {t('settings.model.removeKey')}
          </label>
        )}
        {configured && needsNewKey && <p role="status">{t('settings.model.newHost')}</p>}
      </div>
      <div>
        <Button
          type="button"
          size="lg"
          variant="ghost"
          className="w-full bg-priS"
          onClick={handlePing}
          disabled={testing || removeKey || (configured && needsNewKey)}
        >
          {testing ? <Spinner size={16} /> : <Activity size={17} aria-hidden />}
          {testing ? t('settings.testing') : t('settings.testConnection')}
        </Button>
        <div role="status" aria-atomic="true">
          {result && <PingResultLine result={result} />}
        </div>
      </div>
    </ConfigSheet>
  )
}

const STT_MODES = ['stream', 'whisper'] as const
const STT_ENDPOINTS = {
  stream: {
    url: BUILTIN_STT_URL_STREAM || 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    placeholder: 'wss://…/api-ws/v1/inference',
    model: BUILTIN_STT_MODEL_STREAM || 'paraformer-realtime-v2',
  },
  whisper: {
    url: BUILTIN_STT_URL_WHISPER || '',
    placeholder: 'https://…/v1',
    model: BUILTIN_STT_MODEL_WHISPER || 'whisper-1',
  },
}

export function SttSheet({ onClose }: SheetProps) {
  const settings = useUiStore((s) => s.settings)
  const setSettings = useUiStore((s) => s.setSettings)
  const setSttConfig = useUiStore((s) => s.setSttConfig)
  const t = useT()
  const mode = settings.sttMode
  const endpoint = STT_ENDPOINTS[mode]
  const configured = settings.sttKeyRef === 'stt:key'
  const [url, setUrl] = useState(settings.sttUrl ?? endpoint.url)
  const [model, setModel] = useState(settings.sttModel ?? '')
  const [key, setKey] = useState('')

  return (
    <ConfigSheet
      title={t('settings.sttModelTitle')}
      help={t('settings.byokHelpStt')}
      onClose={onClose}
      clearsKey={configured && !key.trim()}
      onSave={() => {
        setSttConfig(model.trim() || endpoint.model, key)
        setSettings({ sttUrl: url.trim() || undefined })
      }}
    >
      {/* 模式立即保存，切换时不覆盖正在填写的 URL 和模型。 */}
      <fieldset className="min-w-0">
        <legend className="mb-1.5 w-full">
          <span className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="text-[14px] font-semibold text-ink">{t('settings.sttModeLabel')}</span>
            <span>{t('settings.model.modeImmediate')}</span>
          </span>
        </legend>
        <div className="grid grid-cols-2 gap-1 rounded-card bg-page p-1">
          {STT_MODES.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={mode === item}
              className={cn(
                'min-h-11 cursor-pointer text-balance rounded-btn px-1.5 py-1 font-medium transition-colors focus-visible:outline-pri',
                mode === item ? 'bg-card text-pri shadow-sm ring-1 ring-pri/20' : 'text-t2 active:bg-brd',
              )}
              onClick={() => setSettings({ sttMode: item })}
            >
              {item === 'stream' ? t('settings.sttModeStream') : t('settings.sttModeWhisper')}
            </button>
          ))}
        </div>
      </fieldset>
      <TextField
        label={t('settings.endpointUrlLabel')}
        icon={Link2}
        url
        value={url}
        onChange={setUrl}
        placeholder={endpoint.placeholder}
        help={mode === 'stream' ? t('settings.sttUrlHelpStream') : t('settings.sttUrlHelpWhisper')}
      />
      <TextField
        label={t('settings.modelLabel')}
        value={model}
        onChange={setModel}
        placeholder={endpoint.model}
      />
      <KeyField configured={configured} value={key} onChange={setKey} />
    </ConfigSheet>
  )
}

export function GeocodingSheet({ onClose }: SheetProps) {
  const configured = useUiStore((s) => s.settings.geocodingKeyRef === 'geocoding:key')
  const setGeocodingConfig = useUiStore((s) => s.setGeocodingConfig)
  const t = useT()
  const [key, setKey] = useState('')

  return (
    <ConfigSheet
      title={t('settings.geocodingTitle')}
      help={t('settings.geocodingHelp')}
      onClose={onClose}
      clearsKey={configured && !key.trim()}
      onSave={() => setGeocodingConfig(key.trim())}
    >
      <KeyField configured={configured} geocoding value={key} onChange={setKey} />
    </ConfigSheet>
  )
}
