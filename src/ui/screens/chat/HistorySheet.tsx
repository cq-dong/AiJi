import { useEffect, useMemo, useRef, useState } from 'react'
import { History, Pencil, Search, SearchX, Trash2, X } from 'lucide-react'
import { Sheet } from '@/ui/components'
import { getCurrentOwner } from '@/app/currentOwner'
import { useUiStore } from '@/app/store'
import { t } from '@/app/i18n'
import { useT } from '@/app/i18n/useT'
import { historyIndex, searchHistory, type HistoryHit } from './historySearch'

const hitLabels = {
  question: 'chat.shell.questionHit', answer: 'chat.shell.answerHit', note: 'chat.shell.noteHit',
} as const

const PAGE_SIZE = 40

function Highlight({ hit }: { hit: HistoryHit }) {
  return (
    <>
      {hit.before}<mark className="rounded-sm bg-priS font-medium text-pri">{hit.match}</mark>{hit.after}
    </>
  )
}

// 相对时间桶：<1min 刚刚 · <60min 分钟前 · <24h 小时前 · <7d 天前 · 其余本地日期
// （对齐 detail/helpers.ts:relativeTime 的桶分）。{n} 插值对齐 drafts.ago.* pattern。
function ago(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const min = Math.floor((Date.now() - d.getTime()) / 60000)
  if (min < 1) return t('chat.ago.justNow')
  if (min < 60) return t('chat.ago.minutes', { n: min })
  const hr = Math.floor(min / 60)
  if (hr < 24) return t('chat.ago.hours', { n: hr })
  const day = Math.floor(hr / 24)
  if (day < 7) return t('chat.ago.days', { n: day })
  return d.toLocaleDateString()
}

interface HistorySheetProps {
  open: boolean
  onClose: () => void
  drafts?: ReadonlyMap<string | null, string>
  onDeleted?: (id: string) => void
}

export function HistorySheet({ open, ...props }: HistorySheetProps) {
  // The selected conversation may mount a new timeline during the exit animation.
  // Unmount the modal immediately so its transparent backdrop cannot intercept taps.
  return open ? <HistoryContent {...props} /> : null
}

function HistoryContent({ onClose, drafts, onDeleted }: Omit<HistorySheetProps, 'open'>) {
  const t = useT()
  const chatList = useUiStore((s) => s.chatList)
  const entries = useUiStore((s) => s.entries)
  const ai = useUiStore((s) => s.aiByEntry)
  const currentId = useUiStore((s) => s.conversation?.id)
  const loadConversation = useUiStore((s) => s.loadConversation)
  const newConversation = useUiStore((s) => s.newConversation)
  const deleteChatConversation = useUiStore((s) => s.deleteChatConversation)
  const refreshChatList = useUiStore((s) => s.refreshChatList)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)

  function search(value: string) {
    setQuery(value)
    setLimit(PAGE_SIZE)
    setConfirmingId(null)
    setFailed(false)
    if (list.current) list.current.scrollTop = 0
  }

  useEffect(() => {
    if (!useUiStore.getState().chatList.length) void refreshChatList()
  }, [refreshChatList])

  async function select(id: string) {
    // 重载当前项会用落库快照覆盖尚在流式输出的消息。
    if (id === currentId) return onClose()
    setBusy(true)
    setFailed(false)
    try {
      await loadConversation(id)
      if (useUiStore.getState().conversation?.id === id) onClose()
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    setBusy(true)
    setFailed(false)
    try {
      await deleteChatConversation(id)
      onDeleted?.(id)
      setConfirmingId(null)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const owner = getCurrentOwner()
  const index = useMemo(() => historyIndex(chatList, entries, ai, owner), [chatList, entries, ai, owner])
  const history = useMemo(() => searchHistory(index, query), [index, query])
  const searching = !!query.trim()
  const hasNewDraft = !searching && currentId && drafts?.get(null)?.trim()

  return (
    <Sheet title={t('chat.history')} onClose={onClose} dismissible={!busy}>
      {(index.length > 0 || query) && (
        <div className="folio-page flex shrink-0 items-center gap-2 rounded-btn border border-brd pl-3 focus-within:border-pri focus-within:ring-1 focus-within:ring-pri">
          <Search aria-hidden size={17} strokeWidth={1.7} className="shrink-0 text-t2" />
          <input ref={input} type="search" value={query} disabled={busy} autoComplete="off" autoCapitalize="none"
            spellCheck={false} enterKeyHint="search" onChange={e => search(e.target.value)}
            aria-label={t('chat.shell.historySearch')} placeholder={t('chat.shell.historySearch')}
            className="h-11 min-w-0 flex-1 bg-transparent pr-2 text-[15px] text-ink placeholder:text-t3 focus-visible:!outline-none [&::-webkit-search-cancel-button]:hidden" />
          {query && (
            <button type="button" disabled={busy} aria-label={t('chat.shell.clearSearch')} className="chat-icon text-t2"
              onClick={() => { search(''); input.current?.focus() }}>
              <X size={16} aria-hidden />
            </button>
          )}
        </div>
      )}
      {searching && history.length > 0 && (
        <p role="status" className="shrink-0 px-1 text-[12px] tabular-nums text-t2">
          {t('chat.shell.historyMatches', { n: history.length })}
        </p>
      )}
      {failed && <p role="alert" className="text-[13px] text-catFail">{t('chat.shell.historyError')}</p>}
      {hasNewDraft && (
        <button type="button" disabled={busy} onClick={() => { newConversation(); onClose() }}
          className="flex min-h-12 shrink-0 items-center gap-3 rounded-btn bg-page px-3 text-left text-[14px] text-ink">
          <Pencil size={16} className="text-pri" />
          {t('chat.untitled')}
          <span className="ml-auto text-[12px] text-pri">{t('chat.shell.draft')}</span>
        </button>
      )}
      {history.length === 0 && !hasNewDraft ? (
        <div role="status" className="flex flex-col items-center gap-2 py-10 text-center text-[14px] text-t2">
          {searching ? <SearchX aria-hidden size={24} strokeWidth={1.5} /> : <History aria-hidden size={24} strokeWidth={1.5} />}
          <p className="font-print text-[17px] text-ink">{t(searching ? 'chat.shell.noMatches' : 'chat.historyEmpty')}</p>
          {searching && <p>{t('chat.shell.tryAnother')}</p>}
        </div>
      ) : (
        <ul ref={list} className="min-h-0 divide-y divide-brd/70 overflow-y-auto overscroll-contain pb-1" aria-busy={busy}>
          {history.slice(0, limit).map(({ row: conv, hit }) => {
            const current = conv.id === currentId
            const title = conv.title || t('chat.untitled')
            const titleHit = hit && hit.before + hit.match + hit.after === title && hit.before.length <= 12
            if (confirmingId === conv.id) {
              return (
                <li key={conv.id} className="rounded-card bg-catFail/5 p-3">
                  <p className="truncate text-[14px] font-medium text-ink">{title}</p>
                  <p className="mt-1 text-[13px] text-catFail" role="alert">{t('chat.deleteConfirm')}</p>
                  <div className="mt-3 flex gap-2">
                    <button type="button" autoFocus disabled={busy} onClick={() => { setConfirmingId(null); setFailed(false) }}
                      className="min-h-11 flex-1 rounded-btn border border-brd bg-card text-[14px] text-t2">
                      {t('common.cancel')}
                    </button>
                    <button type="button" disabled={busy} onClick={() => void remove(conv.id)}
                      className="min-h-11 flex-1 rounded-btn bg-catFail text-[14px] font-medium text-white">
                      {t('common.delete')}
                    </button>
                  </div>
                </li>
              )
            }
            return (
              <li key={conv.id} className={`flex items-center ${current ? 'bg-priS/40' : 'hover:bg-page'}`}>
                <button type="button" disabled={busy} aria-current={current ? 'true' : undefined}
                  onClick={() => void select(conv.id)} className="min-w-0 flex-1 px-2 py-3 text-left">
                  <span className="font-print block truncate text-[16px] leading-snug text-ink">
                    {titleHit ? <Highlight hit={hit} /> : title}
                  </span>
                  {hit && !titleHit && (
                    <span className="mt-1 line-clamp-2 break-words text-[14px] leading-[1.55] text-t2">
                      <span className="mr-2 text-[12px] text-t3">{t(hitLabels[hit.kind])}</span>
                      <Highlight hit={hit} />
                    </span>
                  )}
                  <span className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[12px] text-t2">
                    {current && <span className="text-pri">{t('chat.shell.current')}</span>}
                    {drafts?.get(conv.id)?.trim() && <span className="text-pri">{t('chat.shell.draft')}</span>}
                    {conv.focusMissing ? <span>{t('chat.shell.focusMissing')}</span> : conv.focusCount > 0 &&
                      <span>{t('chat.shell.focusCount', { n: conv.focusCount })}</span>}
                    <span>{ago(conv.updatedAt)} · {t('chat.msgCount', { count: conv.count })}</span>
                  </span>
                </button>
                <button type="button" disabled={busy} onClick={() => { setFailed(false); setConfirmingId(conv.id) }}
                  aria-label={t('chat.aria.delete')} aria-description={title} className="chat-icon text-t2 hover:text-catFail">
                  <Trash2 size={17} />
                </button>
              </li>
            )
          })}
          {history.length > limit && (
            <li>
              <button type="button" className="min-h-11 w-full text-sm text-pri" disabled={busy}
                onClick={() => setLimit(n => n + PAGE_SIZE)}>{t('home.loadMore')}</button>
            </li>
          )}
        </ul>
      )}
    </Sheet>
  )
}
