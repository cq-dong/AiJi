import type { ChatMessage, Conversation } from '@/domain/types'
import type { UiState } from './store'
import { getCurrentOwner, getOwnerRevision } from './currentOwner'

// A turn belongs to the account revision and conversation that started it.
// Switching tabs keeps it alive. Deletion and owner changes invalidate its callbacks.
export interface ChatRun {
  revision: number
  snapshot: Conversation
  controller: AbortController
  phase: UiState['chatLoading']
  stop: () => void
}
const active = new Map<string, ChatRun>()
const removed = new Set<string>()
let navigation = 0

export function currentChatView() { return navigation }
export function changeChatView() { return ++navigation }
export function sameChatView(token: number) { return token === navigation }
export function chatExists(id: string, revision: number) {
  return revision === getOwnerRevision() && !removed.has(id)
}
export function chatInProgress(id: string) { return active.get(id) }

export function beginChat(snapshot: Conversation): ChatRun {
  const run: ChatRun = {
    snapshot: { ...snapshot, ownerId: getCurrentOwner() },
    revision: getOwnerRevision(),
    controller: new AbortController(),
    phase: 'intent',
    stop: () => {},
  }
  active.set(snapshot.id, run)
  return run
}

export function endChat(run: ChatRun) {
  if (active.get(run.snapshot.id) === run) active.delete(run.snapshot.id)
}

export function discardChat(id: string) {
  removed.add(id)
  const run = active.get(id)
  active.delete(id)
  run?.controller.abort()
}

export function restoreChatId(id: string) { removed.delete(id) }

export function resetChats() {
  navigation++
  const old = [...active.values()]
  active.clear()
  removed.clear()
  for (const run of old) run.controller.abort()
}

// Retry only the last assistant turn. Keep the original user message exactly once.
export function replayTarget(conv: Conversation, id: string) {
  const at = conv.messages.findIndex(m => m.id === id)
  const target = conv.messages[at]
  const index = conv.messages.slice(0, at).findLastIndex(m => m.kind !== 'memoryConfirm' && !m.actionReceiptFor)
  const question = conv.messages[index]
  if (at < 1 || target.role !== 'assistant' || target.kind || target.streaming || target.retryable === false ||
      question?.role !== 'user' || (target.replyToMessageId && target.replyToMessageId !== question.id) || conv.messages.slice(at + 1).some(m => m.kind !== 'memoryConfirm' && !m.actionReceiptFor)) return null
  return { target, question, history: conv.messages.slice(0, index) }
}

export function replaceReply(conv: Conversation, message: ChatMessage): Conversation {
  const found = conv.messages.some(m => m.id === message.id)
  const messages = found ? conv.messages.map(m => m.id === message.id ? message : m) : [...conv.messages, message]
  return { ...conv, messages, updatedAt: new Date().toISOString() }
}
