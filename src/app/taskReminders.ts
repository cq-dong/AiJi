import type { ChatMessage, Reminder } from '@/domain/types'
import { isOpenTask, taskSourceIds, taskReminderKey } from '@/domain/chatTasks'
import { reminderValues } from '@/domain/reminders'
import { di } from './di'
import { getOwnerRevision } from './currentOwner'
import { visibleNote } from './focusChat'
import { requestReminderPermissionOnce } from './reminderScheduler'
import type { UiState } from './store'

interface ChecklistSource { message: ChatMessage; line: number }

// Permission prompts can outlive the page or even the account that opened
// them. Do not write until both the current view and the saved sources agree.
export async function saveNewReminder(
  get: () => UiState, dueAt: string, label: string, source?: ChecklistSource,
): Promise<Reminder> {
  const revision = getOwnerRevision()
  const conversationId = get().conversation?.id
  const taskKey = source ? taskReminderKey(source.message, source.line) : undefined
  const check = () => {
    if (revision !== getOwnerRevision()) throw new DOMException('Account changed', 'AbortError')
    if (!source) return
    const conv = get().conversation
    const {message, line} = source
    if (!conv || conv.id !== conversationId || !conv.messages.includes(message) ||
        !isOpenTask(message, line)) throw new Error('Task changed')
    const ids = taskSourceIds(message, conv.focusEntryIds)
    if (ids.some(id => !get().entries.some(e => e.id === id && visibleNote(e)))) throw new Error('Source unavailable')
    return ids
  }
  check()
  reminderValues(dueAt, label)
  await requestReminderPermissionOnce()
  const ids = check() ?? []
  const result = await di.storage.noteTransaction(async () => {
    check()
    if (source && conversationId) {
      const saved = await di.storage.getConversation(conversationId)
      const msg = saved?.messages.find(m => m.id === source.message.id)
      if (!msg || msg.content !== source.message.content || msg.createdAt !== source.message.createdAt ||
          !isOpenTask(msg, source.line)) throw new Error('Task changed')
      for (const id of ids) {
        const note = await di.storage.getEntry(id)
        if (!note || !visibleNote(note)) throw new Error('Source unavailable')
      }
      const existing = (await di.storage.listReminders()).find(r => r.taskKey === taskKey &&
        (r.status === 'pending' || r.status === 'snoozed'))
      if (existing) {
        if (existing.dueAt === new Date(dueAt).toISOString() && existing.label === label.trim()) return existing
        throw new Error('Reminder already exists')
      }
    }
    check()
    const reminder: Reminder = {
      id: crypto.randomUUID(), ...reminderValues(dueAt, label), createdAt: new Date().toISOString(), status: 'pending',
      ...(taskKey && {taskKey}), ...(ids.length && {entryId: ids[0]}),
      ...(ids.length > 1 && {sourceEntryIds: ids.slice(1)}),
    }
    await di.storage.saveReminder(reminder)
    return reminder
  })
  if (revision !== getOwnerRevision()) throw new DOMException('Account changed', 'AbortError')
  if (ids.some(id => !get().entries.some(e => e.id === id && visibleNote(e)))) throw new Error('Source unavailable')
  return result
}
