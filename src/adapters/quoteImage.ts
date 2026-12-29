import { Capacitor, registerPlugin } from '@capacitor/core'

interface QuoteImagePlugin {
  share(options: { data: string }): Promise<void>
  save(options: { data: string }): Promise<{ cancelled?: boolean } | undefined>
}

const native = registerPlugin<QuoteImagePlugin>('QuoteImage')
const isAndroid = () => Capacitor.getPlatform() === 'android'

// Pass only the finished image across the bridge. No title, location or original media.
async function base64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function canShareQuote(file: File): boolean {
  if (isAndroid()) return true
  try {
    return typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true
  } catch {
    return false
  }
}

export async function shareQuote(file: File) {
  if (isAndroid()) return native.share({ data: await base64(file) })
  // No asynchronous conversion before share() on web. Preserve transient activation.
  await navigator.share({ files: [file] })
}

export async function saveQuote(file: File) {
  if (isAndroid()) {
    const result = await native.save({ data: await base64(file) })
    return result?.cancelled ? 'cancelled' : 'saved'
  }
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = file.name
  document.body.append(link)
  try {
    link.click()
    return 'download'
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}
