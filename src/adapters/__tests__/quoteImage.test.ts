import { afterEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ save: vi.fn(), share: vi.fn(), platform: vi.fn(() => 'web') }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: native.platform },
  registerPlugin: () => native,
}))
import { canShareQuote, saveQuote, shareQuote } from '../quoteImage'

const file = new File(['png'], 'AiJi.png', { type: 'image/png' })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  native.platform.mockReturnValue('web')
})

describe('quote card delivery', () => {
  it('requires file support, including browsers with a text-only share sheet', () => {
    vi.stubGlobal('navigator', { share: vi.fn() })
    expect(canShareQuote(file)).toBe(false)
    vi.stubGlobal('navigator', { share: vi.fn(), canShare: () => { throw new Error() } })
    expect(canShareQuote(file)).toBe(false)
  })

  it('shares only the PNG on the user gesture and does not download on cancellation', async () => {
    const error = new DOMException('cancel', 'AbortError')
    const share = vi.fn().mockRejectedValue(error)
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.stubGlobal('navigator', { share, canShare: () => true })
    expect(canShareQuote(file)).toBe(true)
    const result = shareQuote(file)
    expect(share).toHaveBeenCalledWith({ files: [file] })
    await expect(result).rejects.toBe(error)
    expect(click).not.toHaveBeenCalled()
  })

  it('uses the native bridge and handles a cancelled legacy file picker', async () => {
    native.platform.mockReturnValue('android')
    native.save.mockResolvedValueOnce({ cancelled: true })
    expect(canShareQuote(file)).toBe(true)
    await shareQuote(file)
    expect(native.share).toHaveBeenCalledWith({ data: 'cG5n' })
    expect(await saveQuote(file)).toBe('cancelled')
    expect(await saveQuote(file)).toBe('saved')
    expect(native.save).toHaveBeenCalledWith({ data: 'cG5n' })
  })
})
