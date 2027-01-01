import { act, type HTMLAttributes } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const media = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn(), invalidate: vi.fn(), revision: '0' }))
vi.mock('@/app/mediaCache', () => ({ acquireMediaUrl: media.acquire, invalidateMediaUrl: media.invalidate, useMediaRevision: () => media.revision }))
vi.mock('@/app/i18n/useT', () => ({ useT: () => ((key: string, params?: { time?: string }) => params?.time ? key + ' ' + params.time : key) }))
vi.mock('@/app/i18n', () => ({ t: (key: string) => key }))
vi.mock('@/ui/components', () => ({ Card: (props: HTMLAttributes<HTMLDivElement>) => <div {...props} /> }))
vi.mock('@/ui/folio/PhotoSpread', () => ({ PhotoSpread: () => null }))

import { AudioPlayer, PartView, VideoThumb } from './PartView'
import { EditableParts, RecordView } from './FolioParts'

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

  function marks() {
    return [...container.querySelectorAll<HTMLButtonElement>('[aria-label="detail.bookmarks"] button')]
  }

  async function metadata(element: HTMLAudioElement, duration: number) {
    Object.defineProperty(element, 'duration', { value: duration, configurable: true })
    await act(async () => { element.dispatchEvent(new Event('loadedmetadata')) })
  }

  it('passes bookmark times through the reading flow, editable preview and standalone part', async () => {
    const part = { type: 'audio' as const, ref: 'clip', durationSec: 70, bookmarks: [0, 61], transcript: 'Voice' }
    for (const view of [
      <RecordView key="read" parts={[part]} stacked={false} highlight={undefined} />,
      <EditableParts key="edit" parts={[part]} draft={{ title: '', parts: [{ type: 'audio', text: 'Voice' }] }}
        change={vi.fn()} conflict={false} disabled={false} />,
      <PartView key="part" part={part} iso="2026-10-01T00:00:00Z" />,
    ]) {
      await act(async () => { root.render(view) })
      expect(marks().map((mark) => mark.textContent)).toEqual(['00:00', '01:01'])
      expect(marks()[1].getAttribute('aria-label')).toBe('detail.playBookmark 01:01')
    }
  })

  it('seeks before playing WebM, jumps while playing without toggling, and keeps pause/resume', async () => {
    const starts: number[] = []
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
      starts.push(this.currentTime)
    })
    await act(async () => { root.render(<AudioPlayer mediaRef="clip" durationSec={70} bookmarks={[61, 0, 3]} />) })
    const element = container.querySelector('audio')!
    await metadata(element, Infinity)
    await click(marks()[2])
    expect(starts).toEqual([61])
    expect(container.querySelector('input')?.getAttribute('aria-valuetext')).toBe('01:01 / 01:10')
    await click(marks()[0])
    expect(element.currentTime).toBe(0)
    expect(play).toHaveBeenCalledTimes(1)
    await click(container.querySelector('[aria-label="detail.aria.pause"]')!)
    expect(element.pause).toHaveBeenCalledOnce()
    await click(marks()[1])
    expect(starts).toEqual([61, 3])
    await click(container.querySelector('[aria-label="detail.aria.pause"]')!)
    await click(container.querySelector('[aria-label="detail.aria.play"]')!)
    expect(starts).toEqual([61, 3, 3])
  })

  it('filters bad, duplicate and out-of-range marks and updates the limit from actual duration', async () => {
    const bookmarks = [-2, 1.2, Infinity, NaN, 2, 2, ...Array.from({ length: 65 }, (_, i) => i)]
    await act(async () => { root.render(<AudioPlayer mediaRef="clip" durationSec={70} bookmarks={bookmarks} />) })
    expect(marks()).toHaveLength(60)
    await metadata(container.querySelector('audio')!, 3)
    expect(marks().map((mark) => mark.textContent)).toEqual(['00:00', '00:01', '00:02'])
  })

  it('checks the current media bounds before seeking even if durationchange has not fired', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    await act(async () => { root.render(<AudioPlayer mediaRef="short" durationSec={10} bookmarks={[1, 7]} />) })
    const element = container.querySelector('audio')!
    Object.defineProperty(element, 'duration', { value: 5 })
    await click(marks()[1])
    expect(element.currentTime).toBe(0)
    expect(play).not.toHaveBeenCalled()
    expect(marks()).toHaveLength(1)
    await click(marks()[0])
    expect(element.currentTime).toBe(1)
    expect(play).toHaveBeenCalledOnce()
  })

  it('never queues a jump during acquisition or after missing media and recovers on retry', async () => {
    const load = deferred<null>()
    media.acquire.mockReturnValueOnce(load.promise)
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    await act(async () => { root.render(<AudioPlayer mediaRef="clip" durationSec={8} bookmarks={[5]} />) })
    expect(marks()[0].disabled).toBe(true)
    await click(marks()[0])
    await act(async () => { load.resolve(null); await load.promise })
    expect(container.textContent).toContain('detail.audioUnavailable')
    expect(marks().some((mark) => !mark.disabled)).toBe(false)
    await click(container.querySelector('.detail-media-error button')!)
    expect(play).not.toHaveBeenCalled()
    await click(marks()[0])
    expect(container.querySelector('audio')?.currentTime).toBe(5)
    expect(play).toHaveBeenCalledOnce()
  })

  it('keeps unmarked and durationless audio playable until a finite duration makes seeking safe', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    await act(async () => { root.render(<AudioPlayer mediaRef="clip" durationSec={0} bookmarks={[2]} />) })
    const element = container.querySelector('audio')!
    await metadata(element, Infinity)
    expect(container.querySelector('input')?.disabled).toBe(true)
    expect(marks()).toHaveLength(0)
    expect(container.textContent).not.toMatch(/NaN|Infinity/)
    await click(container.querySelector('button')!)
    expect(play).toHaveBeenCalledOnce()
    await metadata(element, 4)
    await click(marks()[0])
    expect(element.currentTime).toBe(2)
    await audio()
    expect(container.querySelector('[aria-label="detail.bookmarks"]')).toBeNull()
    await click(container.querySelector('button')!)
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('stops another clip even during pending play and ignores its late rejection', async () => {
    const first = deferred<void>()
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined).mockReturnValueOnce(first.promise)
    await act(async () => { root.render(<>
      <AudioPlayer mediaRef="a" durationSec={10} bookmarks={[1]} />
      <AudioPlayer mediaRef="b" durationSec={10} bookmarks={[4]} />
    </>) })
    const [a, b] = container.querySelectorAll('audio')
    await click(marks()[0])
    expect(marks()[0].disabled).toBe(true)
    await click(marks()[1])
    expect(vi.mocked(a.pause).mock.contexts).toContain(a)
    expect(marks()[0].disabled).toBe(false)
    await act(async () => { first.reject(new Error('interrupted')); await first.promise.catch(() => {}) })
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelectorAll('[aria-label="detail.aria.pause"]')).toHaveLength(1)
    expect(b.currentTime).toBe(4)
    await click(container.querySelector('[aria-label="detail.aria.play"]')!)
    expect(vi.mocked(b.pause).mock.contexts).toContain(b)
    expect(play).toHaveBeenCalledTimes(3)
  })

  it('hands playback between a bookmarked recording and a video in the same detail', async () => {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    await act(async () => { root.render(<>
      <VideoThumb mediaRef="movie" durationSec={10} />
      <AudioPlayer mediaRef="clip" durationSec={10} bookmarks={[3]} />
    </>) })
    const movie = container.querySelector('video')!
    const clip = container.querySelector('audio')!
    Object.defineProperty(movie, 'paused', { value: false })
    await act(async () => { movie.dispatchEvent(new Event('play')) })
    await click(marks()[0])
    expect(vi.mocked(movie.pause).mock.contexts).toContain(movie)
    await act(async () => { movie.dispatchEvent(new Event('play')) })
    expect(vi.mocked(clip.pause).mock.contexts).toContain(clip)
    expect(container.querySelector('[aria-label="detail.aria.play"]')).not.toBeNull()
  })

  it('discards a pending bookmark, position and stale media events on an owner revision change', async () => {
    const pending = deferred<void>()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockReturnValue(pending.promise)
    const render = async () => act(async () => {
      root.render(<AudioPlayer mediaRef="shared" durationSec={8} bookmarks={[3]} />)
    })
    await render()
    const old = container.querySelector('audio')!
    await click(marks()[0])
    media.revision = '1:0'
    await render()
    const next = container.querySelector('audio')!
    expect(next).not.toBe(old)
    expect(vi.mocked(old.pause).mock.contexts).toContain(old)
    await act(async () => {
      old.dispatchEvent(new Event('error'))
      old.dispatchEvent(new Event('timeupdate'))
      pending.resolve()
      await pending.promise
    })
    expect(container.querySelector('audio')).toBe(next)
    expect(next.currentTime).toBe(0)
    expect(container.querySelector('input')?.value).toBe('0')
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('detail.aria.play')
    expect(marks()[0].disabled).toBe(false)
  })

  it('does not play from the wrong position on seek failure, and can retry a rejected play', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValueOnce(new Error('blocked')).mockResolvedValue(undefined)
    await act(async () => { root.render(<AudioPlayer mediaRef="clip" durationSec={6} bookmarks={[4]} />) })
    vi.spyOn(container.querySelector('audio')!, 'currentTime', 'set').mockImplementationOnce(() => { throw new Error('not seekable') })
    await click(marks()[0])
    expect(play).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.playFailed')
    await click(marks()[0])
    expect(play).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('detail.playFailed')
    await click(marks()[0])
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('audio')?.currentTime).toBe(4)
  })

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
