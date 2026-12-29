import { wrapQuote } from './quoteLayout'

export const themes = ['sail', 'night', 'bloom', 'paper'] as const
export type Theme = typeof themes[number]
export interface CardArt {
  theme: Theme
  text: string
  date: string
  signature: boolean
}

const W = 1080
const H = 1350
const SERIF = '"AiJi Print", "Songti SC", "Noto Serif CJK SC", serif'
type Pen = CanvasRenderingContext2D

async function illustration(theme: Theme) {
  if (theme === 'paper') return null
  const image = new Image()
  image.src = '/print/' + theme + '.webp'
  await image.decode()
  return image
}

function typeset(ctx: Pen, text: string, width: number, height: number, max: number) {
  for (let size = max; size >= 34; size -= 2) {
    ctx.font = '550 ' + size + 'px ' + SERIF
    const lines = wrapQuote(text, width, line => ctx.measureText(line).width)
    const step = Math.round(size * (size > 52 ? 1.58 : 1.43))
    const block = step * (lines.length - 1) + size
    if (block > height) continue
    // Give a short concluding phrase room to join the previous line.
    if (size > max - 14 && lines.length > 1 && !text.includes('\n')
        && ctx.measureText(lines[lines.length - 1]).width < width * 0.34) continue
    return { lines, step, block, size }
  }
  // No clipping or ellipses. The user can remove explicit line breaks.
  throw new RangeError('QUOTE_TOO_TALL')
}

// A two-stroke wave, also used below the date on the stationery design.
function wave(ctx: Pen, x: number, y: number, color: string) {
  ctx.save()
  ctx.translate(x, y)
  ctx.strokeStyle = color
  ctx.lineWidth = 4
  ctx.lineCap = 'round'
  for (const dy of [0, 12]) {
    ctx.beginPath()
    ctx.moveTo(0, dy)
    ctx.bezierCurveTo(20, dy - 19, 31, dy + 19, 53, dy - 2)
    ctx.stroke()
  }
  ctx.restore()
}

function sign(ctx: Pen, y: number, color: string) {
  ctx.fillStyle = color
  ctx.textAlign = 'right'
  ctx.font = 'italic bold 38px Georgia, serif'
  ctx.fillText('AiJi', W - 90, y)
}

function stationery(ctx: Pen, art: CardArt) {
  ctx.fillStyle = '#fffdf6'
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = '#2b5d92'
  ctx.font = '550 34px ' + SERIF
  ctx.fillText(art.date, 90, 126)
  wave(ctx, 930, 119, '#244f80')
  ctx.textAlign = 'left'
  const { lines, step, block, size } = typeset(ctx, art.text, 882, 840, 76)
  const first = Math.round((H - block) / 2 + size / 2)
  ctx.fillStyle = '#163c66'
  ctx.strokeStyle = '#d2dce3'
  ctx.lineWidth = 2
  for (let y = first + step * 0.5; y > 180; y -= step) rule(ctx, y)
  for (let y = first + step * 1.5; y < H - 180; y += step) rule(ctx, y)
  lines.forEach((line, i) => ctx.fillText(line, 93, first + i * step))
  if (art.signature) sign(ctx, H - 112, '#244f80')
}

function rule(ctx: Pen, y: number) {
  ctx.beginPath()
  ctx.moveTo(90, y)
  ctx.lineTo(W - 90, y)
  ctx.stroke()
}

function landscape(ctx: Pen, image: HTMLImageElement, art: CardArt) {
  const night = art.theme === 'night'
  ctx.drawImage(image, 0, 0, W, H)
  const x = night ? W / 2 : 100
  const accent = night ? '#ffdc94' : '#1b5191'
  ctx.textAlign = night ? 'center' : 'left'
  const { lines, step, block, size } = typeset(ctx, art.text, night ? 854 : 880, 562, 74)
  const y = (night ? 453 : 431) - block / 2
  ctx.fillStyle = night ? '#fff4de' : '#132f50'
  lines.forEach((line, i) => ctx.fillText(line, x, y + size / 2 + i * step))
  ctx.fillStyle = accent
  if (night) {
    // Small four-point star and two satellites in the negative space.
    ctx.save()
    ctx.translate(x, y - 75)
    ctx.fill(new Path2D('M0 -26Q2 -2 21 0Q2 2 0 26Q-2 2 -21 0Q-2 -2 0 -26'))
    for (const dx of [-44, 44]) {
      ctx.beginPath()
      ctx.arc(dx, 0, 3, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  } else {
    ctx.font = 'bold 166px Georgia, serif'
    ctx.fillText('“', x - 6, y - 44)
  }
  const footerY = y + block + 88
  if (art.date) {
    ctx.font = '500 30px system-ui, sans-serif'
    if (!night) ctx.fillRect(x, footerY, 52, 3)
    ctx.fillText(art.date, night ? x : x + 76, footerY)
  }
  if (art.signature) {
    if (night) sign(ctx, H - 86, '#102046')
    else sign(ctx, 98, '#22588c')
  }
}

function floral(ctx: Pen, image: HTMLImageElement, art: CardArt) {
  ctx.fillStyle = '#ffefdd'
  ctx.fillRect(0, 0, W, H)
  const { lines, step, block, size } = typeset(ctx, art.text, 888, 690, 68)
  const h = Math.min(605, 1030 - block)
  const crop = image.width * h / 966
  ctx.drawImage(image, 0, (image.height - crop) / 2, image.width, crop, 57, 57, 966, h)
  ctx.fillStyle = '#612715'
  const first = (57 + h + 1160 - block + size) / 2
  lines.forEach((line, i) => ctx.fillText(line, 90, first + i * step))
  ctx.fillStyle = '#aa381a'
  ctx.fillRect(90, 1162, 900, 2)
  ctx.font = '500 30px system-ui, sans-serif'
  ctx.fillText(art.date, 90, 1238)
  if (art.signature) sign(ctx, 1238, '#aa381a')
}

// Preview and export both consume this file. No HTML captures or remote fonts.
export async function renderQuote(art: CardArt): Promise<File> {
  const [image] = await Promise.all([
    illustration(art.theme),
    document.fonts?.load('550 64px "AiJi Print"').catch(() => undefined),
  ])
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('NO_CANVAS')
  ctx.textBaseline = 'middle'
  if (!image) stationery(ctx, art)
  else if (art.theme === 'bloom') floral(ctx, image, art)
  else landscape(ctx, image, art)
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(value => value ? resolve(value) : reject(new Error('NO_PNG')), 'image/png')
  })
  return new File([blob], 'AiJi-' + Date.now() + '.png', { type: 'image/png' })
}
