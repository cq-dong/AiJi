import type { ChatMessage } from './types'

// Keep the AI answer intact. Apply explicit user changes to matching Markdown
// list lines only, both for display and when carrying a checklist into a reply.
const marker = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)[ xX](\](?:\s|$))/

export function taskLine(content: string, line: number) {
  return line > 0 && Number.isSafeInteger(line) && marker.test(content.split(/\r\n?|\n/)[line - 1] ?? '')
}

export function currentAnswer(message: ChatMessage) {
  const { content, taskChecks } = message
  if (!taskChecks || message.role !== 'assistant') return content
  return content.split(/\r\n?|\n/).map((text, i) => {
    const checked = taskChecks[i + 1]
    if (typeof checked !== 'boolean') return text
    return text.replace(marker, (_, start, end) => start + (checked ? 'x' : ' ') + end)
  }).join('\n')
}

export function taskReminderKey(message: ChatMessage, line: number) {
  return JSON.stringify([message.id, message.createdAt, line])
}

export function isOpenTask(message: ChatMessage, line: number) {
  if (message.role !== 'assistant' || message.kind || message.error || message.interrupted || message.streaming ||
      !taskLine(message.content, line)) return false
  const item = currentAnswer(message).split(/\r\n?|\n/)[line - 1]
  return /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[ \]\s+\S/.test(item)
}

export function taskSourceIds(message: ChatMessage, focus: string[] = []) {
  return [...new Set([...focus, ...(message.citedEntryIds ?? []), ...(message.sources ?? []).map(source => source.id),
    ...(message.trace?.recalled ?? []).map(row => row.id)])]
}
