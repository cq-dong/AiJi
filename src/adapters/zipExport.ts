// F2 · 可恢复 .zip 导出：手写 STORE method（无压缩）+ CRC32 + local/central/EOCD 头。
// 不引新 npm 依赖。读 store 快照（entries/aiByEntry/categories/tags）+ 每条 media blob
// （di.storage.getMedia），打 entries/<id>.md + media/<ref>.<ext> + ai.json + manifest.json。
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { t } from '@/app/i18n'
import { isPhotoPart } from '@/domain/mediaRef'
import { downloadMedia } from './syncHttp'
import { di } from '@/app/di'
import { useUiStore } from '@/app/store'
import type { Entry, EntryAi } from '@/domain/types'
import { saveBlob, type SaveResult } from '@/adapters/fileShare'

// CRC32 table (polynomial 0xEDB88320, standard zip CRC)
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1
    }
    table[i] = c
  }
  return table
})()

export function crc32(data: Uint8Array, table = CRC_TABLE): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ data[i]) & 0xff]
  }
  return (crc ^ 0xffffffff) >>> 0
}

// DOS date/time encoding for zip entries (2-byte time + 2-byte date)
function dosDateTime(d: Date): { time: number; date: number } {
  const time =
    (Math.floor(d.getSeconds() / 2) & 0x1f) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((d.getHours() & 0x1f) << 11)
  const date =
    (d.getDate() & 0x1f) |
    (((d.getMonth() + 1) & 0xf) << 5) |
    (((d.getFullYear() - 1980) & 0x7f) << 9)
  return { time, date }
}

interface ZipFile {
  name: string
  data: Uint8Array
}

// Build a zip archive using STORE method (no compression) with CRC32.
// Layout: [local file header + filename + data]... [central directory]... [EOCD]
function buildZip(files: ZipFile[]): Uint8Array {
  if (files.length > 0xffff) throw new Error(t('settings.zipTooLarge'))
  const enc = new TextEncoder()
  const { time, date } = dosDateTime(new Date())

  // Pre-encode filenames and compute per-file metadata
  const meta = files.map((f) => {
    const nameBytes = enc.encode(f.name)
    if (nameBytes.length > 0xffff) throw new Error(t('settings.zipTooLarge'))
    const crc = crc32(f.data)
    return {
      name: nameBytes,
      data: f.data,
      crc,
      size: f.data.length,
    }
  })

  // Local headers + file data
  const localChunks: Uint8Array[] = []
  let offset = 0
  const offsets: number[] = []
  for (const m of meta) {
    offsets.push(offset)
    const header = new Uint8Array(30)
    const dv = new DataView(header.buffer)
    dv.setUint32(0, 0x04034b50, true) // local file header signature
    dv.setUint16(4, 20, true) // version needed to extract (2.0)
    dv.setUint16(6, 0, true) // general purpose bit flag
    dv.setUint16(8, 0, true) // compression method: STORE (0)
    dv.setUint16(10, time, true) // last mod file time
    dv.setUint16(12, date, true) // last mod file date
    dv.setUint32(14, m.crc, true) // CRC-32
    dv.setUint32(18, m.size, true) // compressed size (= uncompressed for STORE)
    dv.setUint32(22, m.size, true) // uncompressed size
    dv.setUint16(26, m.name.length, true) // file name length
    dv.setUint16(28, 0, true) // extra field length
    const chunk = new Uint8Array(30 + m.name.length + m.data.length)
    chunk.set(header, 0)
    chunk.set(m.name, 30)
    chunk.set(m.data, 30 + m.name.length)
    localChunks.push(chunk)
    offset += chunk.length
  }

  // Central directory
  const cdChunks: Uint8Array[] = []
  let cdSize = 0
  for (let i = 0; i < meta.length; i++) {
    const m = meta[i]
    const entry = new Uint8Array(46 + m.name.length)
    const dv = new DataView(entry.buffer)
    dv.setUint32(0, 0x02014b50, true) // central file header signature
    dv.setUint16(4, 20, true) // version made by
    dv.setUint16(6, 20, true) // version needed to extract
    dv.setUint16(8, 0, true) // general purpose bit flag
    dv.setUint16(10, 0, true) // compression method: STORE (0)
    dv.setUint16(12, time, true) // last mod file time
    dv.setUint16(14, date, true) // last mod file date
    dv.setUint32(16, m.crc, true) // CRC-32
    dv.setUint32(20, m.size, true) // compressed size
    dv.setUint32(24, m.size, true) // uncompressed size
    dv.setUint16(28, m.name.length, true) // file name length
    dv.setUint16(30, 0, true) // extra field length
    dv.setUint16(32, 0, true) // file comment length
    dv.setUint16(34, 0, true) // disk number start
    dv.setUint16(36, 0, true) // internal file attributes
    dv.setUint32(38, 0, true) // external file attributes
    dv.setUint32(42, offsets[i], true) // relative offset of local header
    entry.set(m.name, 46)
    cdChunks.push(entry)
    cdSize += entry.length
  }

  // End of central directory record
  const eocd = new Uint8Array(22)
  const eocdDv = new DataView(eocd.buffer)
  eocdDv.setUint32(0, 0x06054b50, true) // EOCD signature
  eocdDv.setUint16(4, 0, true) // number of this disk
  eocdDv.setUint16(6, 0, true) // disk where central directory starts
  eocdDv.setUint16(8, files.length, true) // number of central directory records on this disk
  eocdDv.setUint16(10, files.length, true) // total number of central directory records
  eocdDv.setUint32(12, cdSize, true) // size of central directory
  eocdDv.setUint32(16, offset, true) // offset of start of central directory
  eocdDv.setUint16(20, 0, true) // comment length

  // Assemble all parts
  const localSize = localChunks.reduce((s, c) => s + c.length, 0)
  const total = localSize + cdSize + 22
  if (total > 0xffffffff) throw new Error(t('settings.zipTooLarge'))
  const out = new Uint8Array(total)
  let pos = 0
  for (const c of localChunks) {
    out.set(c, pos)
    pos += c.length
  }
  for (const c of cdChunks) {
    out.set(c, pos)
    pos += c.length
  }
  out.set(eocd, pos)
  return out
}

// Derive file extension from blob.type (MIME). Unknown → .bin
function extFromType(type: string): string {
  const t = type.toLowerCase()
  if (t.includes('png')) return 'png'
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg'
  if (t.includes('webp')) return 'webp'
  if (t.includes('gif')) return 'gif'
  if (t.includes('heic') || t.includes('heif')) return 'heic'
  if (t.includes('bmp')) return 'bmp'
  if (t.includes('webm')) return 'webm'
  if (t.includes('mp4')) return 'mp4'
  if (t.includes('mpeg')) return 'mp3'
  if (t.includes('ogg')) return 'ogg'
  if (t.includes('wav')) return 'wav'
  if (t.includes('flac')) return 'flac'
  if (t.includes('aac')) return 'aac'
  return 'bin'
}

// Single-entry markdown — mirrors settings buildExportMarkdown per-entry format.
function buildEntryMarkdown(
  entry: Entry,
  ai: EntryAi | undefined,
  catLabel: (slug: string) => string,
  tagLabel: (slug: string) => string,
  paths?: Map<string, string>,
): string {
  const firstText = entry.parts.find((p) => p.type === 'text')?.content
  const firstTranscript = entry.parts.find((p) => p.type !== 'text')?.transcript
  const fallbackTitle = (firstText ?? firstTranscript ?? '').slice(0, 16)
  const title = entry.title || ai?.titleSuggestion || fallbackTitle || '（无标题）'
  const lines: string[] = []
  lines.push(`## ${title}`)
  lines.push('')
  lines.push(`_${entry.createdAt}_`)
  lines.push('')
  const bodyLines: string[] = []
  for (const p of entry.parts) {
    if (p.type === 'text') bodyLines.push(p.content)
    else {
      if (paths) {
        const path = paths.get(p.ref)
        const photo = p.type === 'video' && isPhotoPart(p)
        const label = t(photo ? 'settings.zipPhoto' : p.type === 'audio' ? 'settings.zipAudio' : 'settings.zipVideo')
        bodyLines.push(path
          ? `${photo ? '!' : ''}[${label}](../media/${encodeURIComponent(path.slice('media/'.length))})`
          : t('settings.zipMissingPart', { label }))
      }
      if (p.type === 'video' && p.caption) bodyLines.push(p.caption)
      if (p.transcript) bodyLines.push(p.transcript)
    }
  }
  lines.push(bodyLines.join('\n\n') || '（无正文）')
  lines.push('')
  if (ai) {
    const bits: string[] = []
    if (ai.category) bits.push(`类别：${catLabel(ai.category)}`)
    if (ai.tags.length) bits.push(`标签：${ai.tags.map(tagLabel).join('、')}`)
    if (ai.summary) bits.push(`摘要：${ai.summary}`)
    if (bits.length) {
      lines.push(`> ${bits.join(' · ')}`)
      lines.push('')
    }
  }
  lines.push('---')
  lines.push('')
  return lines.join('\n')
}

function entryContext(id: string) {
  const { entries, aiByEntry, categories, tags } = useUiStore.getState()
  const entry = entries.find((e) => e.id === id)
  if (!entry) return undefined
  const catLabel = (slug: string) => categories.find((c) => c.slug === slug)?.label ?? slug
  const tagLabel = (slug: string) => tags.find((t) => t.slug === slug)?.label ?? slug
  return { entry, ai: aiByEntry[id], catLabel, tagLabel }
}

// 仅从当前账号已有记录引用的本地文件或同步端补齐，不覆盖本机原件。
export async function readOwnedZipMedia(ref: string, revision: number) {
  async function read(blob: Blob | null | undefined) {
    if (!blob?.size) return
    const data = new Uint8Array(await blob.arrayBuffer())
    if (data.length === blob.size) return { data, type: blob.type }
  }
  if (revision !== getOwnerRevision()) return
  try {
    const local = await read(await di.storage.getMedia(ref))
    if (local) return local
  } catch {
    // 本地文件不可读或在读取过程中被删除，继续尝试当前账号同步副本。
  }
  if (revision !== getOwnerRevision() || getCurrentOwner() === 'local' ||
      !useUiStore.getState().settings.syncEnabled || navigator.onLine === false) return

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    return await read(await downloadMedia(ref, controller.signal))
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

export interface PartialZip {
  filename: string
  entryCount: number
  mediaCount: number
  missingMediaCount: number
  affectedEntryCount: number
  save: () => Promise<SaveResult>
}

interface ZipResult extends SaveResult {
  partial?: PartialZip
}

function failure(error: string): ZipResult {
  return { ok: false, method: 'none', error }
}

// 三个入口使用同一份 v2 格式。局部导出只取所选条目及其关联信息。
async function exportScope(scope: { entryId?: string; categorySlug?: string }): Promise<ZipResult> {
  const revision = getOwnerRevision()
  if (!useUiStore.getState().hydrated) await useUiStore.getState().hydrate()
  const state = useUiStore.getState()
  const { entryId, categorySlug } = scope
  const scoped = entryId !== undefined || categorySlug !== undefined
  const entries = state.entries.filter(e =>
    (entryId === undefined || e.id === entryId) &&
    (categorySlug === undefined || state.aiByEntry[e.id]?.category === categorySlug))
  if (!entries.length) return failure(t('settings.noEntriesToExport'))
  if (revision !== getOwnerRevision() || entries.some(e => e.ownerId && e.ownerId !== getCurrentOwner())) {
    return failure(t('settings.zipOwnerChanged'))
  }
  const aiByEntry = Object.fromEntries(entries.filter(e => state.aiByEntry[e.id]).map(e => [e.id, state.aiByEntry[e.id]]))
  const usedCategories = new Set(Object.values(aiByEntry).map(ai => ai.category))
  const usedTags = new Set(Object.values(aiByEntry).flatMap(ai => ai.tags))
  const categories = state.categories.filter(c => !scoped || usedCategories.has(c.slug))
  const tags = state.tags.filter(tag => !scoped || usedTags.has(tag.slug))
  const catLabel = (slug: string) => categories.find(c => c.slug === slug)?.label ?? slug
  const tagLabel = (slug: string) => tags.find(tag => tag.slug === slug)?.label ?? slug
  const filename = entryId !== undefined ? `aiji-entry-${entryId}.zip`
    : categorySlug !== undefined ? `aiji-category-${categorySlug}.zip` : 'aiji-export.zip'

  const mimes = new Map<string, string>()
  for (const entry of entries) {
    for (const part of entry.parts) {
      if (part.type !== 'text' && !mimes.get(part.ref)) mimes.set(part.ref, part.mime ?? '')
    }
  }
  const media: ZipFile[] = []
  const paths = new Map<string, string>()
  const missing = new Set<string>()
  for (const [ref, mime] of mimes) {
    const file = await readOwnedZipMedia(ref, revision)
    if (revision !== getOwnerRevision()) return failure(t('settings.zipOwnerChanged'))
    if (!file) {
      missing.add(ref)
      continue
    }
    const name = `media/${ref}.${extFromType(mime || file.type)}`
    media.push({ name, data: file.data })
    paths.set(ref, name)
  }

  async function save(): Promise<SaveResult> {
    if (revision !== getOwnerRevision()) return failure(t('settings.zipOwnerChanged'))
    const enc = new TextEncoder()
    const files: ZipFile[] = []
    for (const entry of entries) {
      const md = buildEntryMarkdown(entry, aiByEntry[entry.id], catLabel, tagLabel, paths)
      files.push({ name: `entries/${entry.id}.md`, data: enc.encode(md) })
    }
    for (const file of media) files.push(file)
    function json(name: string, value: unknown) {
      files.push({ name, data: enc.encode(JSON.stringify(value, null, 2)) })
    }
    // 单条和分类包可用于分享，不额外带出定位、账号及内部报错。
    const included = new Set(entries.map(e => e.id))
    json('entries.json', entries.map(entry => {
      const { reflectionOf, ...item } = entry
      if (scoped) {
        const { ownerId: _o, location: _l, processError: _e, favoriteAt: _f, projects: _p, ...shared } = item
        return shared
      }
      return reflectionOf && included.has(reflectionOf) ? entry : item
    }))
    json('ai.json', aiByEntry)
    json('categories.json', scoped ? categories.map(({ ownerId: _o, ...c }) => c) : categories)
    json('tags.json', scoped ? tags.map(({ ownerId: _o, ...tag }) => tag) : tags)
    json('manifest.json', {
      version: 2, exportedAt: new Date().toISOString(), ...scope,
      categoryLabel: categorySlug === undefined ? undefined : catLabel(categorySlug),
      entryCount: entries.length, mediaCount: media.length, missingMediaRefs: [...missing],
      schema: {
        entries: 'Entry[] as markdown in entries/<id>.md (human-readable, lossy)',
        entriesJson: 'Raw Entry[] in entries.json (machine-restorable source of truth)',
        categoriesJson: 'Category[] in categories.json',
        tagsJson: 'Tag[] in tags.json',
        media: 'Binary media blobs in media/<ref>.<ext>',
        ai: 'EntryAi map (entryId -> EntryAi) in ai.json',
      },
    })
    const zip = buildZip(files)
    const blob = new Blob([zip.buffer as ArrayBuffer], { type: 'application/zip' })
    return saveBlob(blob, missing.size ? partialFilename : filename)
  }

  // 只允许在设置页明确二次确认后另存不完整备份，不能覆盖上次的完整 ZIP。
  const partialFilename = 'aiji-export-incomplete.zip'
  if (!missing.size) return save()
  const affectedEntryCount = entries.filter(e => e.parts.some(p => p.type !== 'text' && missing.has(p.ref))).length
  const result = failure(t('settings.zipMissing', { count: missing.size, entries: affectedEntryCount }))
  if (!scoped) {
    result.partial = {
      filename: partialFilename, entryCount: entries.length, mediaCount: media.length,
      missingMediaCount: missing.size, affectedEntryCount, save,
    }
  }
  return result
}

export function exportZip() {
  return exportScope({})
}

export function exportEntryZip(entryId: string) {
  return exportScope({ entryId })
}

export function exportCategoryZip(categorySlug: string) {
  return exportScope({ categorySlug })
}

// Web Share API available (mobile share sheet). UI gates the 分享 button on this.
export function canShareEntry(): boolean {
  return typeof (navigator as unknown as { share?: unknown }).share === 'function'
}

// Share a single entry as text (markdown). navigator.share → system share sheet;
// clipboard.writeText fallback (desktop / unsupported). Returns how it was shared.
export async function shareEntry(id: string): Promise<{ shared: boolean; method: 'share' | 'clipboard' | 'none' }> {
  const ctx = entryContext(id)
  if (!ctx) return { shared: false, method: 'none' }
  const { entry, ai, catLabel, tagLabel } = ctx
  const md = buildEntryMarkdown(entry, ai, catLabel, tagLabel)
  const fallbackTitle = (entry.parts.find((p) => p.type === 'text')?.content ?? '').slice(0, 16)
  const title = entry.title || ai?.titleSuggestion || fallbackTitle || 'AiJi 条目'
  const nav = navigator as unknown as { share?: (opts: { title: string; text: string }) => Promise<void> }
  if (typeof nav.share === 'function') {
    try {
      await nav.share({ title, text: md })
      return { shared: true, method: 'share' }
    } catch {
      // user dismissed the share sheet — fall through to clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(md)
    return { shared: true, method: 'clipboard' }
  } catch {
    return { shared: false, method: 'none' }
  }
}
