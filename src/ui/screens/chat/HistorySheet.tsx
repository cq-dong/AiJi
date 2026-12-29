import { useEffect, useState } from 'react'
import { History, MessageSquare, Pencil, Trash2 } from 'lucide-react'
import { Sheet } from '@/ui/components'
import { getCurrentOwner } from '@/app/currentOwner'
import { useUiStore } from '@/app/store'
import { t } from '@/app/i18n'
import { useT } from '@/app/i18n/useT'
import type { Conversation } from '@/domain/types'

function conversationTitle(conv: Conversation): string {
  const firstUser = conv.messages.find((m) => m.role === 'user')
  const text = (firstUser?.content ?? '').replace(/\s+/g, ' ').trim()
  return Array.from(text).slice(0, 24).join('') || t('chat.untitled')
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
  const currentId = useUiStore((s) => s.conversation?.id)
  const loadConversation = useUiStore((s) => s.loadConversation)
  const newConversation = useUiStore((s) => s.newConversation)
  const deleteChatConversation = useUiStore((s) => s.deleteChatConversation)
  const refreshChatList = useUiStore((s) => s.refreshChatList)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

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
  const history = chatList.filter((c) => !c.ownerId || c.ownerId === owner)
  const hasNewDraft = currentId && drafts?.get(null)?.trim()

  return (
    <Sheet title={t('chat.history')} onClose={onClose} dismissible={!busy}>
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
        <div className="flex flex-col items-center gap-3 py-12 text-[14px] text-t2">
          <History size={24} strokeWidth={1.5} className="text-pri" />
          {t('chat.historyEmpty')}
        </div>
      ) : (
        <ul className="space-y-1 pb-1" aria-busy={busy}>
          {history.map((conv) => {
            const current = conv.id === currentId
            const title = conversationTitle(conv)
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
              <li key={conv.id} className={`flex items-center rounded-card pr-1 ${current ? 'bg-priS' : 'hover:bg-page'}`}>
                <button type="button" disabled={busy} aria-current={current ? 'true' : undefined}
                  onClick={() => void select(conv.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-btn px-3 py-3 text-left">
                  <MessageSquare size={17} className={current ? 'shrink-0 text-pri' : 'shrink-0 text-t2'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium text-ink">{title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-t2">
                      {current && <span className="text-pri">{t('chat.shell.current')}</span>}
                      {drafts?.get(conv.id)?.trim() && <span className="text-pri">{t('chat.shell.draft')}</span>}
                      <span>{ago(conv.updatedAt)} · {t('chat.msgCount', { count: conv.messages.length })}</span>
                    </span>
                  </span>
                </button>
                <button type="button" disabled={busy} onClick={() => { setFailed(false); setConfirmingId(conv.id) }}
                  aria-label={t('chat.aria.delete')} aria-description={title} className="chat-icon text-t2 hover:text-catFail">
                  <Trash2 size={17} />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Sheet>
  )
}
