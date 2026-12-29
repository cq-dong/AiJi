// Older clients still send image classification to /api/vlm/chat.
// Use the same authentication, quota and DeepSeek model as /api/llm/chat.
export { default } from './llm.js'
