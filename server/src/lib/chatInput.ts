type MessagePart = string | { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | MessagePart[]
}

function isPart(part: unknown, allowImage: boolean): part is MessagePart {
  if (typeof part === 'string') return true
  if (!part || typeof part !== 'object' || !('type' in part)) return false
  if (part.type === 'text') return 'text' in part && typeof part.text === 'string'
  if (!allowImage || part.type !== 'image_url' || !('image_url' in part)) return false
  const image = part.image_url
  return !!image && typeof image === 'object' && 'url' in image && typeof image.url === 'string'
    && /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(image.url)
}

export function isChatMessages(value: unknown, allowImage = false): value is ChatMessage[] {
  return Array.isArray(value) && value.length > 0 && value.every((message) => {
    if (!message || typeof message !== 'object') return false
    const { role, content } = message as Partial<ChatMessage>
    if (role !== 'user' && role !== 'assistant' && role !== 'system') return false
    return typeof content === 'string'
      || (Array.isArray(content) && content.length > 0 && content.every((part) => isPart(part, allowImage && role === 'user')))
  })
}

// Forward only the supported OpenAI fields. Old text-only arrays remain strings.
export function normalizedMessages(messages: ChatMessage[]) {
  let imageBytes = 0
  const normalized = messages.map(({ role, content }) => {
    if (typeof content === 'string') return { role, content }
    const blocks = content.map(part => {
      if (typeof part === 'string') return { type: 'text' as const, text: part }
      if (part.type === 'text') return { type: part.type, text: part.text }
      imageBytes += part.image_url.url.length
      return { type: part.type, image_url: { url: part.image_url.url } }
    })
    if (blocks.some(block => block.type === 'image_url')) return { role, content: blocks }
    return { role, content: blocks.map(block => block.text).join('') }
  })
  return { messages: normalized, imageBytes }
}
