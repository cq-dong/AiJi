import { act, type HTMLAttributes } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const media = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn(), invalidate: vi.fn(), revision: '0' }))
vi.mock('@/app/mediaCache', () => ({ acquireMediaUrl: media.acquire, invalidateMediaUrl: media.invalidate, useMediaRevision: () => media.revision }))
vi.mock('@/app/i18n/useT', () => ({ useT: () => ((key: string) => key) }))
vi.mock('@/app/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/ui/components', () => ({ Card: (props: HTMLAttributes<HTMLDivElement>) => <div {...props} /> }))

import { AudioPlayer, VideoThumb } from './PartView'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('detail media recovery', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    media.revision = '0'
    media.acquire.mockReset()
    media.acquire.mockResolvedValue({ url: 'blob:old', mime: 'audio/webm', release: media.release })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    container.remove()
    vi.restoreAllMocks()
  })

  async function audio(ref = 'old') {
    await act(async () => { root.render(<AudioPlayer mediaRef={ref} durationSec={8} />) })
  }

  async function video(ref = 'old', duration = 8) {
    await act(async () => { root.render(<VideoThumb mediaRef={ref} durationSec={duration} />) })
  }

  async function click(element: Element) {
    await act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
  }

  it('uses actual media duration, time updates and user seeking without generated sentence timestamps', async () => {
    await audio()
    const element = container.querySelector('audio')!
    const range = container.querySelector<HTMLInputElement>('input[type=range]')!
    Object.defineProperty(element, 'duration', { value: 65 })
    await act(async () => {
      element.currentTime = 12
      element.dispatchEvent(new Event('timeupdate'))
    })
    expect(range.max).toBe('65')
    expect(range.getAttribute('aria-valuetext')).toBe('00:12 / 01:05')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, '31')
      range.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(element.currentTime).toBe(31)
    expect(range.getAttribute('aria-valuetext')).toBe('00:31 / 01:05')
  })

  it('leaves audio retryable after play rejects instead of showing a false pause state', async () => {
    const playback = deferred<void>()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockReturnValue(playback.promise)
    await audio()
    await click(container.querySelector('button')!)
    await act(async () => { playback.reject(new Error('decoder unavailable')); await playback.promise.catch(() => {}) })
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('detail.aria.play')
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.playFailed')
  })

  it('does not issue a second play call while the first play promise is pending', async () => {
    const playback = deferred<void>()
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockReturnValue(playback.promise)
    await audio()
    const button = container.querySelector('button')!
    await act(async () => { button.click(); button.click() })
    expect(play).toHaveBeenCalledTimes(1)
    expect(button.disabled).toBe(true)
  })

  it('clears the old audio and playback state immediately when its media reference changes', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    await audio()
    await click(container.querySelector('button')!)
    const next = deferred<{ url: string; mime: string; release: () => void } | null>()
    media.acquire.mockReturnValue(next.promise)
    await audio('next')
    expect(container.querySelector('audio')).toBeNull()
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('detail.aria.play')
    expect(container.querySelector('button')?.disabled).toBe(true)
    await act(async () => { next.resolve({ url: 'blob:next', mime: 'audio/webm', release: media.release }); await next.promise })
    expect(container.querySelector('audio')?.getAttribute('src')).toBe('blob:next')
    expect(container.querySelector('button')?.disabled).toBe(false)
  })

  it('clears old video while loading a changed media reference', async () => {
    await video()
    expect(container.querySelector('video')?.getAttribute('src')).toBe('blob:old')
    const next = deferred<null>()
    media.acquire.mockReturnValue(next.promise)
    await video('missing')
    expect(container.querySelector('video')).toBeNull()
    await act(async () => { next.resolve(null); await next.promise })
    expect(container.textContent).toContain('detail.videoUnavailable')
  })

  it('retries unavailable audio from storage after invalidating its stale cache entry', async () => {
    media.acquire.mockResolvedValueOnce(null).mockResolvedValueOnce({ url: 'blob:restored', mime: 'audio/webm', release: media.release })
    await audio()
    expect(container.textContent).toContain('detail.audioUnavailable')
    const retry = container.querySelector('button')
    expect(retry).not.toBeNull()
    await click(retry!)
    expect(media.invalidate).toHaveBeenCalledWith('old')
    expect(container.querySelector('audio')?.getAttribute('src')).toBe('blob:restored')
  })

  it('replaces a decoded media error with an explicit retry state', async () => {
    await video()
    await act(async () => { container.querySelector('video')!.dispatchEvent(new Event('error')) })
    expect(container.querySelector('video')).toBeNull()
    expect(container.textContent).toContain('detail.videoUnavailable')
    expect(container.querySelector('button')?.textContent).toBe('common.retry')
  })

  it('allows keyboard users to open and adjust the image zoom control', async () => {
    await video('photo', 0)
    const photo = container.querySelector('img')!
    expect(photo.tabIndex).toBe(0)
    await act(async () => { photo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    const slider = container.querySelector('[role="slider"]')!
    expect(slider).not.toBeNull()
    expect(slider.getAttribute('tabindex')).toBe('0')
    await act(async () => { slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(slider.getAttribute('aria-valuenow')).toBe('110')
  })

  it('treats a first tap near page startup as a single tap', async () => {
    await video('photo', 0)
    const event = new MouseEvent('click', { bubbles: true })
    Object.defineProperty(event, 'timeStamp', { value: 100 })
    await act(async () => { container.querySelector('img')!.dispatchEvent(event) })
    expect(container.querySelector('[role="slider"]')).not.toBeNull()
  })

  it('releases the acquired lease when a media load completes after unmount', async () => {
    const late = deferred<{ url: string; mime: string; release: () => void }>()
    const release = vi.fn()
    media.acquire.mockReturnValue(late.promise)
    await video()
    await act(async () => { root.render(null) })
    await act(async () => { late.resolve({ url: 'blob:late', mime: 'video/mp4', release }); await late.promise })
    expect(release).toHaveBeenCalledTimes(1)
    expect(container.querySelector('video')).toBeNull()
  })

  it('ignores a previous audio play settlement after another media reference is shown', async () => {
    const playback = deferred<void>()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockReturnValue(playback.promise)
    await audio()
    await click(container.querySelector('button')!)
    media.acquire.mockResolvedValue({ url: 'blob:next', mime: 'audio/webm', release: media.release })
    await audio('next')
    await act(async () => { playback.resolve(); await playback.promise })
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('detail.aria.play')
    expect(container.querySelector('button')?.disabled).toBe(false)
  })

  it('reloads unavailable media when a completed download publishes a revision', async () => {
    media.acquire.mockResolvedValueOnce(null).mockResolvedValueOnce({ url: 'blob:downloaded', mime: 'video/mp4', release: media.release })
    await video()
    expect(container.textContent).toContain('detail.videoUnavailable')
    media.revision = '1'
    await video()
    expect(container.querySelector('video')?.getAttribute('src')).toBe('blob:downloaded')
  })
})
