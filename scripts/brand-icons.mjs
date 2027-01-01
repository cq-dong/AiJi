// Run from the project root with node scripts/brand-icons.mjs.
// Keep the silhouette identical on the web, legacy launcher and adaptive layers.
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'

const icon = await readFile('public/favicon.svg', 'utf8')
const bleed = icon.replace(' rx="23"', '')
const background = bleed.replace(/<g id="mark">[\s\S]*?<\/g>/, '')
const foreground = bleed.replace(/<rect [^>]*\/>/, '').replace('id="mark"', 'transform="translate(17 17) scale(.66)"')
const round = bleed.replace('<rect ', '<rect rx="50" ')
  .replace('id="mark"', 'transform="translate(4 4) scale(.92)"')
const png = (source, size, name) => sharp(Buffer.from(source), { density: 216 })
  .resize(size, size).png({ compressionLevel: 9 }).toFile(name)

await png(bleed, 1024, 'docs/design/icon-store-1024.png')
await png(bleed, 180, 'public/apple-touch-icon.png')
for (const size of [192, 512]) await png(bleed, size, 'public/icon-' + size + '.png')
for (const [density, scale] of Object.entries({ ldpi: .75, mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
  const base = 'android/app/src/main/res/mipmap-' + density + '/ic_launcher'
  await png(icon, 48 * scale, base + '.png')
  await png(round, 48 * scale, base + '_round.png')
  await png(background, 108 * scale, base + '_background.png')
  await png(foreground, 108 * scale, base + '_foreground.png')
}
