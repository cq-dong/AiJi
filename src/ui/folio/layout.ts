import { isPhotoPart } from '@/domain/mediaRef'
import type { EntryPart, VideoPart } from '@/domain/types'

export interface PhotoItem { part: VideoPart; index: number }

export function photoRun(parts: readonly EntryPart[], start: number): PhotoItem[] {
  const run: PhotoItem[] = []
  for (let index = start; index < parts.length; index++) {
    const part = parts[index]
    if (part?.type !== 'video' || !isPhotoPart(part)) break
    run.push({ part, index })
  }
  return run
}

// Divide a row by the photos' natural aspect ratios so both edges line up
// without cropping. Panoramas and tall screen captures each get their own row.
export function columnWidths(ratios: number[], stacked = false) {
  const widths = ratios.map(() => 1)
  if (stacked) return widths
  const pairable = (r: number) => r >= 0.5 && r <= 1.04
  for (let i = 0; i + 1 < ratios.length; i++) {
    const a = ratios[i], b = ratios[i + 1]
    if (!pairable(a) || !pairable(b)) continue
    widths[i] = a / (a + b)
    widths[i + 1] = 1 - widths[i]
    i++
  }
  return widths
}
