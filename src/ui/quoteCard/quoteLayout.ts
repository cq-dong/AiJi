const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'grapheme' }) : null

type Unit = Pick<Intl.SegmentData, 'segment' | 'index'>

export function unitsOf(text: string): Unit[] {
  if (graphemes) return Array.from(graphemes.segment(text))
  // Old WebViews: keep surrogate pairs, marks, flags and joined emoji intact.
  const clusters = /\p{Regional_Indicator}{2}|.[\p{M}\p{Emoji_Modifier}]*(?:\u200d.[\p{M}\p{Emoji_Modifier}]*)*/gsu
  return Array.from(text.matchAll(clusters), m => ({ segment: m[0], index: m.index! }))
}

const opening = /[\p{Ps}\p{Pi}]/u
const closing = /[\p{Pe}\p{Pf}，。！？、；：…％,.!?;:%]/u
const pause = /[，。！？、；：…,.!?;:」』”’]/u
const western = /^[!-~\p{Script=Latin}’]/u

function chooseBreak(
  units: Unit[],
  start: number,
  limit: number,
  fits: (a: number, b: number) => boolean,
): number {
  // 从行尾回找断点，避免末行只剩一个字和尾随标点。
  let last = units.length - 1
  while (last >= 0 && closing.test(units[last].segment)) last--
  let word = 0
  let path = 0
  let safe = 0
  for (let i = limit; i > start; i--) {
    const left = units[i - 1]
    const right = units[i]
    if (opening.test(left.segment) || closing.test(right.segment)) continue
    if (!safe || (safe >= last && i < last)) safe = i

    // 连续西文优先整体移动。超长 URL 优先在靠近行尾的分隔符后断开。
    const fill = (i - start) / (limit - start)
    const adjacent = left.index + left.segment.length === right.index
    if (adjacent && western.test(left.segment) && western.test(right.segment)) {
      if (!path && i < last && fill >= 2 / 3 && /[/?&#]/u.test(left.segment)) path = i
      continue
    }
    if (!word || (word >= last && i < last)) word = i
    // 短分句若不足半行，仅在余文可以一行排完时提前换行。
    if (i < last && pause.test(left.segment) && (fill >= 0.5 || (units.length - i <= 2 * (limit - start) && fits(i, units.length)))) return i
  }
  return word || path || safe || limit
}

/** 保留硬换行。单个字素也放不下时抛出 RangeError，由调用方调整字号或行宽。 */
export function wrapQuote(text: string, maxWidth: number, measure: (text: string) => number): string[] {
  if (!text) return []
  if (!(maxWidth > 0)) throw new RangeError('maxWidth must be positive')

  const widths = new Map<string, number>()
  const width = (line: string) => {
    const cached = widths.get(line)
    if (cached !== undefined) return cached
    const value = measure(line)
    widths.set(line, value)
    return value
  }

  const lines: string[] = []
  for (const paragraph of text.split(/\r\n|[\r\n\u2028\u2029]/u)) {
    if (!paragraph.trim()) {
      lines.push('')
      continue
    }
    const fullWidth = width(paragraph)
    if (fullWidth <= maxWidth) {
      lines.push(paragraph)
      continue
    }

    // 用原文偏移切片，保留行内空格，软换行两侧不留空格。
    const units = unitsOf(paragraph).filter(g => g.segment.trim())
    const n = units.length
    const slice = (a: number, b: number) => paragraph.slice(units[a].index, units[b]?.index).trimEnd()
    const fits = (a: number, b: number) => width(slice(a, b)) <= maxWidth

    // 首行按整段平均宽度估算，后续复用上行容量。整行实测，避免累加字宽丢失字距。
    let capacity = Math.floor(n * maxWidth / fullWidth) || 1
    let start = 0
    while (start < n) {
      let limit = Math.min(n, start + capacity)
      while (limit > start && !fits(start, limit)) limit--
      if (limit === start) throw new RangeError('A grapheme exceeds maxWidth')
      while (limit < n && fits(start, limit + 1)) limit++
      capacity = limit - start

      const candidate = limit === n ? n : chooseBreak(units, start, limit, fits)
      const end = candidate === limit || fits(start, candidate) ? candidate : limit
      lines.push(slice(start, end))
      start = end
    }
  }
  return lines
}

// Balance long cards so the final page is never just a stray line. Prefer a
// paragraph boundary near the cut, but keep the canvas within the device limit.
export function splitPages(lines: string[], limit = 48): string[][] {
  if (limit < 1 || !Number.isInteger(limit)) throw new RangeError('Invalid page size')
  const pages: string[][] = []
  let start = 0
  while (start < lines.length) {
    const left = lines.length - start
    let end = start + Math.ceil(left / Math.ceil(left / limit))
    if (end < lines.length) {
      for (let i = end; i > Math.max(start, end - 5); i--) {
        if (!lines[i].trim() || /[。！？”!?…]$/u.test(lines[i - 1])) { end = i; break }
      }
    }
    const page = lines.slice(start, end)
    if (page.some(line => line.trim())) pages.push(page)
    start = end
    while (start < lines.length && !lines[start].trim()) start++
  }
  return pages
}
