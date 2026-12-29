export const DEFAULT_AI_MODEL = 'deepseek-flash'
export const DEFAULT_AI_URL = 'https://api.deepseek.com/v1/chat/completions'

// Only translate aliases on the official API. Other OpenAI-compatible hosts
// may deliberately use an older name for a different deployment.
export function aiModel(url?: string, model?: string): string {
  const name = model?.trim() || DEFAULT_AI_MODEL
  if (url && /^https:\/\/api[.]deepseek[.]com(?:\/|$)/i.test(url.trim()) &&
      ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-v4.1-flash', 'deepseek-chat'].includes(name.toLowerCase())) {
    return DEFAULT_AI_MODEL
  }
  return name
}

export function modelLabel(name: string) {
  return name === DEFAULT_AI_MODEL ? 'DeepSeek V4.1 Flash' : name
}
