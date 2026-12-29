import { useId, useState } from 'react'
import { Archive, BookOpen, ChevronDown, Plus, Trash2 } from 'lucide-react'
import { Button, cn, Sheet, Spinner } from '@/ui/components'
import { getCurrentLang } from '@/app/currentLang'
import { useUiStore } from '@/app/store'
import { useT } from '@/app/i18n/useT'
import type { Memory } from '@/domain/types'
import { SettingsSheetFrame } from './SearchSheet'
import { Toggle } from './Toggle'

interface MemorySheetProps {
  onClose: () => void
  onOpenConversation?: (id: string) => void
}

function MemoryRow({ memory: m, onOpenConversation }: {
  memory: Memory
  onOpenConversation?: (id: string) => void
}) {
  const t = useT()
  const contentId = useId()
  const toggleMemory = useUiStore((s) => s.toggleMemory)
  const deleteMemory = useUiStore((s) => s.deleteMemory)
  const restoreMemory = useUiStore((s) => s.restoreMemory)
  const sourceId = m.sourceConversationId
  const date = new Date(m.createdAt).toLocaleDateString(getCurrentLang() === 'zh' ? 'zh-CN' : 'en-US')

  return (
    <li className="flex items-start gap-3 py-2">
      <div className="min-w-0 flex-1 py-2 [overflow-wrap:anywhere]">
        <p
          id={contentId}
          className={cn(
            'whitespace-pre-wrap text-[15px] leading-6',
            m.archivedAt ? 'text-t2' : m.enabled ? 'text-ink' : 'text-t2 line-through',
          )}
        >
          {m.content}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] leading-5 text-t2">
          {sourceId && onOpenConversation ? (
            <button
              type="button"
              onClick={() => onOpenConversation(sourceId)}
              className="min-h-11 min-w-0 max-w-full rounded text-left text-pri underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-pri"
            >
              {t('settings.memoryOpenSource', { title: m.sourceConversationTitle || t('settings.memorySource') })}
            </button>
          ) : (
            <span>{t(sourceId ? 'settings.memorySource' : 'settings.memoryNotSet')}</span>
          )}
          <time dateTime={m.createdAt} className="tabular-nums">{t('settings.memoryCreatedAt', { date })}</time>
        </div>
      </div>
      {m.archivedAt ? (
        <Button
          variant="ghost"
          size="lg"
          aria-label={t('settings.memoryRestore')}
          aria-describedby={contentId}
          className="shrink-0 px-2"
          onClick={() => void restoreMemory(m.id)}
        >
          {t('settings.memoryRestore')}
        </Button>
      ) : (
        <div className="flex shrink-0 flex-col items-center">
          <Toggle label={m.content} checked={m.enabled} onChange={() => void toggleMemory(m.id)} />
          <button
            type="button"
            aria-label={t('common.delete')}
            aria-describedby={contentId}
            onClick={() => void deleteMemory(m.id)}
            className="flex size-11 items-center justify-center rounded-btn text-t2 hover:bg-page hover:text-catFail focus-visible:ring-2 focus-visible:ring-pri"
          >
            <Trash2 aria-hidden size={17} />
          </button>
        </div>
      )}
    </li>
  )
}

function MemoryEditor({ onClose }: Pick<MemorySheetProps, 'onClose'>) {
  const t = useT()
  const saveMemory = useUiStore((s) => s.saveMemory)
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState(false)
  const [failed, setFailed] = useState(false)

  async function handleAdd() {
    const trimmed = draft.trim()
    if (adding || !trimmed) return
    setAdding(true)
    setFailed(false)
    try {
      await saveMemory(trimmed)
      setDraft('')
    } catch {
      setFailed(true)
    } finally {
      setAdding(false)
    }
  }

  return (
    <div className="min-w-0 flex-1 space-y-2 border-t border-brd pt-3">
      {failed && <p role="alert" className="text-[13px] leading-5 text-catFail dark:text-red-300">{t('detail.saveFailed')}</p>}
      <textarea
        rows={2}
        onPointerDownCapture={(e) => e.stopPropagation()}
        aria-label={t('settings.memoryAddLabel')}
        className="block max-h-[clamp(44px,100vh-var(--safe-ime,0px)-240px,66px)] w-full resize-none rounded-btn border border-brd bg-page px-3 py-2 text-[16px] leading-6 text-ink outline-none placeholder:text-[14px] placeholder:text-t2 focus:border-pri focus:ring-2 focus:ring-pri/15 focus:placeholder:text-transparent"
        value={draft}
        readOnly={adding}
        onChange={(e) => {
          setDraft(e.target.value)
          setFailed(false)
        }}
        placeholder={t('settings.memoryPlaceholder')}
        enterKeyHint="done"
        onKeyDown={(e) => {
          // IME 确认候选字时也会发 Enter，部分 WebView 只保留 229。
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
          e.preventDefault()
          void handleAdd()
        }}
      />
      <div className="grid grid-cols-[2fr_3fr] gap-3">
        <Button type="button" variant="secondary" size="lg" className="px-2" onClick={onClose}>
          {t('common.done')}
        </Button>
        <Button
          type="button"
          size="lg"
          className="px-2"
          disabled={adding || !draft.trim()}
          aria-busy={adding}
          onClick={() => void handleAdd()}
        >
          {adding ? <Spinner size={17} className="border-card/30 border-t-card" /> : <Plus aria-hidden size={17} />}
          {t('settings.memoryAddLabel')}
        </Button>
      </div>
    </div>
  )
}

export function MemorySheet({ onClose, onOpenConversation }: MemorySheetProps) {
  const t = useT()
  const memories = useUiStore((s) => s.memories)
  const autoMemory = useUiStore((s) => s.settings.autoMemory)
  const setSettings = useUiStore((s) => s.setSettings)
  const [showArchived, setShowArchived] = useState(false)
  const archiveId = useId()

  // 停用后仍可重新启用或删除，归档后只允许恢复。沿用 store 中的顺序。
  const active = memories.filter((m) => !m.archivedAt)
  const archived = memories.filter((m) => m.archivedAt)

  return (
    <SettingsSheetFrame>
      <Sheet title={t('settings.memoryTitle')} onClose={onClose} footer={<MemoryEditor onClose={onClose} />}>
        <p className="border-l-2 border-pri/40 pl-3 text-[14px] leading-relaxed text-t2">{t('settings.memoryHelp')}</p>
        <div className="flex items-start gap-3 rounded-card bg-priS/60 px-3 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-medium leading-6 text-ink">{t('settings.memoryAuto')}</p>
            <p className="mt-1 text-[13px] leading-5 text-t2">{t('settings.memoryAutoHint')}</p>
          </div>
          <Toggle label={t('settings.memoryAuto')} checked={autoMemory !== false} onChange={(v) => setSettings({ autoMemory: v })} />
        </div>
        {memories.length === 0 && (
          <div className="flex flex-col items-center gap-2 py-6 text-center text-[14px] leading-6 text-t2">
            <BookOpen aria-hidden size={24} strokeWidth={1.6} className="text-pri" />
            {t('settings.memoryEmpty')}
          </div>
        )}
        {active.length > 0 && (
          <ul className="divide-y divide-brd">
            {active.map((m) => <MemoryRow key={m.id} memory={m} onOpenConversation={onOpenConversation} />)}
          </ul>
        )}
        {archived.length > 0 && (
          <div className="rounded-card bg-page px-3">
            <button
              type="button"
              aria-expanded={showArchived}
              aria-controls={archiveId}
              onClick={() => setShowArchived((v) => !v)}
              className="flex min-h-12 w-full items-center gap-2 rounded-btn text-left text-[14px] font-medium text-ink focus-visible:ring-2 focus-visible:ring-pri"
            >
              <Archive aria-hidden size={17} className="text-pri" />
              {t('settings.memoryArchived', { count: archived.length })}
              <ChevronDown aria-hidden size={17} className={cn('ml-auto text-t2', showArchived && 'rotate-180')} />
            </button>
            <div id={archiveId} hidden={!showArchived}>
              {showArchived && (
                <>
                  <p className="text-[13px] leading-5 text-t2">{t('settings.memoryArchivedHint')}</p>
                  <ul className="divide-y divide-brd">
                    {archived.map((m) => <MemoryRow key={m.id} memory={m} onOpenConversation={onOpenConversation} />)}
                  </ul>
                </>
              )}
            </div>
          </div>
        )}
      </Sheet>
    </SettingsSheetFrame>
  )
}
