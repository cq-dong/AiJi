import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { Element } from 'hast'
import { BellCheck, BellPlus } from 'lucide-react'
import { getCurrentLang } from '@/app/currentLang'
import { getCurrentOwner } from '@/app/currentOwner'
import { visibleNote } from '@/app/focusChat'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import { isOpenTask, taskReminderKey, taskSourceIds } from '@/domain/chatTasks'
import type { ChatMessage } from '@/domain/types'
import { ReminderCreator } from '@/ui/components/ReminderCreator'
import { Sheet } from '@/ui/components/Sheet'

// GFM puts the checkbox and its text directly in a tight list item, or in
// its first paragraph in a loose list. Internal citations are empty links
// here, before ReplyLink adds a live note title. Keep only inline text.
function taskText(item: Element) {
  const first = item.children.find(child => child.type === 'element')
  const row = first?.tagName === 'p' ? first : item
  function inline(node: Element): string {
    return node.children.map(child => {
      if (child.type === 'text') return child.value
      if (child.type !== 'element') return ''
      if (child.tagName === 'br') return ' '
      return ['strong', 'em', 'del', 'code', 'a'].includes(child.tagName) ? inline(child) : ''
    }).join('')
  }
  return inline(row).replace(/\[aji_ref\d+\]|\baji_ref\d+\b/gi, '').replace(/\s+/g, ' ').trim()
}

interface TaskProps {
  message: ChatMessage
  line: number
  item: Element
}

export function TaskReminder({ message, line, item }: TaskProps) {
  const t = useT()
  const current = useUiStore(s => s.conversation?.messages.includes(message) &&
    (!s.conversation.ownerId || s.conversation.ownerId === getCurrentOwner()))
  const focus = useUiStore(s => s.conversation?.focusEntryIds)
  const entries = useUiStore(s => s.entries)
  const key = taskReminderKey(message, line)
  const existing = useUiStore(s => s.reminders.find(r => r.taskKey === key &&
    (!r.ownerId || r.ownerId === getCurrentOwner()) && (r.status === 'pending' || r.status === 'snoozed')))
  if (!current || message.role !== 'assistant' || message.kind || message.action || message.actionReceiptFor ||
      message.trace?.error || message.retryable === false) return null
  // A free-form chat can have no sources. Never drop a withdrawn source to
  // turn a note-based task into a standalone reminder.
  if (taskSourceIds(message, focus).some(id => !entries.some(e => e.id === id && visibleNote(e)))) return null

  if (existing) {
    const time = new Date(existing.dueAt).toLocaleString(getCurrentLang(), { dateStyle: 'short', timeStyle: 'short' })
    return <span role="status" className="reply-task-reminder" title={time}>
      <BellCheck size={16} aria-hidden />
      {t(existing.status === 'snoozed' ? 'reminders.status.snoozed' : 'detail.reminderSet')}
    </span>
  }
  if (!isOpenTask(message, line)) return null
  const plainText = taskText(item)
  return plainText && <ReminderButton key={key} message={message} line={line} plainText={plainText} />
}

function ReminderButton({ message, line, plainText }: Omit<TaskProps, 'item'> & { plainText: string }) {
  const t = useT()
  const [openedFor, setOpenedFor] = useState<ChatMessage | null>(null)
  const [saving, setSaving] = useState(false)
  const close = () => setOpenedFor(null)
  const title = t('focus.reminderTitle')
  return <>
    <button type="button" className="reply-task-reminder" aria-haspopup="dialog"
      aria-label={t('focus.remind', { n: line })} title={title} onClick={() => setOpenedFor(message)}>
      <BellPlus size={18} aria-hidden />
    </button>
    {openedFor === message && createPortal(
      <Sheet title={title} onClose={close} dismissible={!saving}>
        {plainText.length > 16 && <blockquote className="max-h-[22dvh] shrink-0 overflow-y-auto border-l-2 border-brd pl-3 text-sm leading-relaxed text-t2 [overflow-wrap:anywhere]">
          {plainText}
        </blockquote>}
        <ReminderCreator compact title={plainText} onDone={close} onCreate={async (dueAt, label) => {
          setSaving(true)
          try {
            await useUiStore.getState().createTaskReminder(message, line, dueAt, label)
          } finally {
            setSaving(false)
          }
        }} />
        <p className="text-xs leading-relaxed text-t2">{t('focus.reminderHint')}</p>
      </Sheet>, document.body,
    )}
  </>
}
