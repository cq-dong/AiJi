import { libraryFields } from '@/domain/library'
// v2 ZIP 先校验、预览，再新增式恢复。文件名、旧 owner 和旧 ID 均不能成为写入目标。
import { getCurrentLang } from '@/app/currentLang'
import { getCurrentOwner, getOwnerRevision } from '@/app/currentOwner'
import { di } from '@/app/di'
import { t } from '@/app/i18n'
import { useUiStore } from '@/app/store'
import { db } from '@/data/db'
import { normalizeBookmarks } from '@/domain/audioBookmarks'
import { isPhotoPart } from '@/domain/mediaRef'
import { isPendingMeeting, meetingTranscript, normalizeMeeting } from '@/domain/meeting'
import type { Category, Entry, EntryAi, EntryPart, Tag } from '@/domain/types'
import { dexieStorage } from './dexieStorage'
import { crc32, readOwnedZipMedia } from './zipExport'

export interface ParsedBackup {
  entries: Entry[]
  aiByEntry: Record<string, EntryAi>
  categories: Category[]
  tags: Tag[]
  media: Map<string, Uint8Array>
  entryCount: number
  mediaCount: number
  missingMediaCount: number
  affectedEntryCount: number
  recoveredMediaCount: number
  ownerRevision: number
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('invalid')
}

// 早期版本的 CRC 表在低位为 0 时漏了右移，只兼容整包一致的旧算法。
function legacyTable() {
  const table = new Uint32Array(256)
  for (let i = 0; i < table.length; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c
    table[i] = c
  }
  return table
}

const decoder = new TextDecoder('utf-8', { fatal: true })

// 对照中央目录与本地文件头。只接受 AiJi 使用的单卷 STORE 格式。
export function parseZip(buf: Uint8Array): Map<string, Uint8Array> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const u16 = (offset: number) => dv.getUint16(offset, true)
  const u32 = (offset: number) => dv.getUint32(offset, true)
  let end = buf.length - 22
  const min = Math.max(0, end - 0xffff)
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== buf.length)) end--
  check(end >= min && !u32(end + 4))
  const count = u16(end + 10)
  const central = u32(end + 16)
  check(count === u16(end + 8) && central + u32(end + 12) === end)
  let pos = central
  const out = new Map<string, Uint8Array>()
  let legacy: Uint32Array | undefined
  let standard = false
  for (let n = 0; n < count; n++) {
    check(pos + 46 <= end && u32(pos) === 0x02014b50)
    const flags = u16(pos + 8)
    const expected = u32(pos + 16)
    const size = u32(pos + 24)
    const nameLen = u16(pos + 28)
    const local = u32(pos + 42)
    const next = pos + 46 + nameLen + u16(pos + 30) + u16(pos + 32)
    check(next <= end && nameLen && !(flags & ~0x0800) && u16(pos + 10) === 0)
    check(u32(pos + 20) === size && u16(pos + 34) === 0)
    const name = decoder.decode(buf.subarray(pos + 46, pos + 46 + nameLen))
    check(!out.has(name) && !name.includes('\\') && !name.includes('\0') &&
      !name.startsWith('/') && !name.split('/').includes('..'))
    check(local + 30 <= central && u32(local) === 0x04034b50)
    check(u16(local + 6) === flags && u16(local + 8) === 0 && u32(local + 14) === expected)
    check(u32(local + 18) === size && u32(local + 22) === size && u16(local + 26) === nameLen)
    const start = local + 30 + nameLen + u16(local + 28)
    check(start + size <= central && decoder.decode(buf.subarray(local + 30, local + 30 + nameLen)) === name)
    const data = buf.subarray(start, start + size)
    if (!legacy && crc32(data) === expected) {
      if (size) standard = true
    } else {
      check(!standard)
      legacy ??= legacyTable()
      check(crc32(data, legacy) === expected)
    }
    out.set(name, data)
    pos = next
  }
  check(pos === end)
  return out
}

function parseJson<T>(raw: Uint8Array | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(decoder.decode(raw)) as T
  } catch {
    throw new Error('invalid')
  }
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\\/\0]/.test(value) && value !== '..' && value !== '.'
}

function checkEntries(entries: Entry[]) {
  check(Array.isArray(entries) && entries.length)
  const ids = new Set<string>()
  const pendingRefs = new Set<string>()
  for (const e of entries) {
    check(e && validName(e.id) && !ids.has(e.id) && Array.isArray(e.parts))
    check(typeof e.createdAt === 'string' && Number.isFinite(Date.parse(e.createdAt)) &&
      typeof e.updatedAt === 'string' && Number.isFinite(Date.parse(e.updatedAt)))
    check(['idle', 'processing', 'ready', 'failed', 'offline-pending'].includes(e.status))
    check(e.title === undefined || typeof e.title === 'string')
    // A malformed optional collection must not prevent recovery of the original notes.
    Object.assign(e, libraryFields(e))
    ids.add(e.id)
    for (const p of e.parts) {
      check(p && ['text', 'video', 'audio'].includes(p.type))
      if (p.type === 'text') {
        check(typeof p.content === 'string')
      } else {
        check(validName(p.ref) && Number.isFinite(p.durationSec) && p.durationSec >= 0)
        check(p.mime === undefined || typeof p.mime === 'string')
        check(p.transcript === undefined || typeof p.transcript === 'string')
        if (p.type === 'video') {
          check(p.caption === undefined || typeof p.caption === 'string')
          for (const v of [p.width, p.height]) check(v === undefined || (Number.isFinite(v) && v >= 0))
        }
      }
      // 可选书签损坏时仍可恢复原音频和转写。预览与落库共用清理后的 parts。
      if ('bookmarks' in p) {
        const bookmarks = p.type === 'audio' ? normalizeBookmarks(p.bookmarks, p.durationSec) : []
        if (bookmarks.length) p.bookmarks = bookmarks
        else delete p.bookmarks
      }
      if ('meeting' in p) {
        const meeting = p.type === 'audio' ? normalizeMeeting(p.meeting, p.durationSec) : undefined
        if (p.type === 'audio' && !meeting?.turns) pendingRefs.add(p.ref)
        if (meeting) p.meeting = meeting
        else delete p.meeting
      }
    }
  }
  return pendingRefs
}

function checkOwner(revision: number) {
  if (revision !== getOwnerRevision()) throw new Error(t('settings.zipOwnerChanged'))
}

// 按最后一个扩展名精确匹配，避免 x 误取 x.poster.jpg，兼容 e1.opus.bin。
function indexMedia(media: Map<string, Uint8Array>) {
  const byRef = new Map<string, Uint8Array>()
  for (const [name, data] of media) {
    const dot = name.lastIndexOf('.')
    if (dot <= 'media/'.length || dot === name.length - 1) continue
    const ref = name.slice('media/'.length, dot)
    check(validName(ref) && !byRef.has(ref))
    byRef.set(ref, data)
  }
  return byRef
}

export async function readBackup(file: Blob): Promise<ParsedBackup> {
  const ownerRevision = getOwnerRevision()
  const files = parseZip(new Uint8Array(await file.arrayBuffer()))
  // 旧版单条/类别 v1 只有有损 Markdown，没有可安全重建条目的结构化数据。
  check(files.has('entries.json'))
  const entries = parseJson<Entry[]>(files.get('entries.json'), [])
  const pendingRefs = checkEntries(entries)
  if (files.has('manifest.json')) {
    const manifest = parseJson<{ version?: number; entryCount?: number }>(files.get('manifest.json'), {})
    check(manifest?.version === 2 && (manifest.entryCount === undefined || manifest.entryCount === entries.length))
  }
  const aiByEntry = parseJson<Record<string, EntryAi>>(files.get('ai.json'), {})
  const categories = parseJson<Category[]>(files.get('categories.json'), [])
  const tags = parseJson<Tag[]>(files.get('tags.json'), [])
  check(aiByEntry && typeof aiByEntry === 'object' && !Array.isArray(aiByEntry))
  for (const [id, ai] of Object.entries(aiByEntry)) {
    check(ai && ai.entryId === id && typeof ai.category === 'string' && Array.isArray(ai.tags) &&
      ai.tags.every(s => typeof s === 'string') && ai.facets && typeof ai.facets === 'object')
  }
  check(Array.isArray(categories) && Array.isArray(tags))
  for (const item of [...categories, ...tags]) {
    check(item && typeof item.slug === 'string' && item.slug && typeof item.label === 'string')
  }
  for (const c of categories) check(Array.isArray(c.aliases) && c.aliases.every(s => typeof s === 'string'))

  const media = new Map<string, Uint8Array>()
  for (const [name, data] of files) {
    if (name.startsWith('media/') && data.length) media.set(name, data)
  }
  const byRef = indexMedia(media)
  const required = new Set<string>()
  const trusted = new Set<string>()
  // 不能用外部 ZIP 中的 ref 任意读取共享 OPFS。只补当前账号同一条记录引用的同一原件。
  const current = new Map(useUiStore.getState().entries.filter(e => e.ownerId === getCurrentOwner()).map(e => [e.id, e]))
  for (const entry of entries) {
    for (const part of entry.parts) {
      if (part.type === 'text') continue
      required.add(part.ref)
      if (byRef.has(part.ref)) continue
      const original = current.get(entry.id)?.parts.find(p => p.type === part.type && p.ref === part.ref)
      if (!original) continue
      trusted.add(part.ref)
      // 旧包可能没有标记，但补回的本机原件仍是待识别的会议。
      if (isPendingMeeting(original)) pendingRefs.add(part.ref)
    }
  }
  let recoveredMediaCount = 0
  for (const ref of trusted) {
    const original = await readOwnedZipMedia(ref, ownerRevision)
    if (!original) continue
    media.set(`media/${ref}.bin`, original.data)
    byRef.set(ref, original.data)
    recoveredMediaCount++
  }
  checkOwner(ownerRevision)
  // 损坏的会议字段、缺件转文字、同一原件的其他引用都可能绕过待识别检查。
  // 在改写 ref 前退出自动重试队列，避免恢复操作触发后台语音请求。
  for (const entry of entries) {
    if (entry.status !== 'processing' && entry.status !== 'failed' && entry.status !== 'offline-pending') continue
    if (!entry.parts.some(p => p.type !== 'text' && pendingRefs.has(p.ref))) continue
    entry.status = 'idle'
    delete entry.processError
  }
  const missingMediaCount = [...required].filter(ref => !byRef.has(ref)).length
  const affectedEntryCount = entries.filter(e => e.parts.some(p => p.type !== 'text' && !byRef.has(p.ref))).length
  return {
    entries, aiByEntry, categories, tags, media, ownerRevision, entryCount: entries.length,
    mediaCount: required.size - missingMediaCount, missingMediaCount, affectedEntryCount, recoveredMediaCount,
  }
}

// 缺原件的位置保留文字说明，避免空壳或无效 ref 被同步引擎永久排队上传。
function missingPart(part: Exclude<EntryPart, { type: 'text' }>): EntryPart {
  const photo = part.type === 'video' && isPhotoPart(part)
  const label = t(photo ? 'settings.zipPhoto' : part.type === 'audio' ? 'settings.zipAudio' : 'settings.zipVideo')
  const lines = [t('settings.zipMissingPart', { label })]
  if (part.durationSec) lines.push(t('settings.zipDuration', { seconds: part.durationSec }))
  if (part.type === 'video') {
    if (part.width && part.height) lines.push(`${part.width} × ${part.height}`)
    if (part.caption) lines.push(part.caption)
  }
  if (part.transcript?.trim()) lines.push(part.transcript)
  else if (part.type === 'audio' && part.meeting?.turns) {
    lines.push(meetingTranscript(part.meeting, getCurrentLang()))
  }
  return { type: 'text', content: lines.join('\n') }
}

async function persist(parsed: ParsedBackup, entries: Entry[]) {
  const { storage } = di
  const cats = new Set((await storage.listCategories()).map(c => c.slug))
  const tags = new Set((await storage.listTags()).map(tag => tag.slug))
  for (const { ownerId: _o, ...c } of parsed.categories) {
    if (cats.has(c.slug)) continue
    checkOwner(parsed.ownerRevision)
    await storage.saveCategory({ ...c, usageCount: 0 })
    cats.add(c.slug)
  }
  for (const { ownerId: _o, ...tag } of parsed.tags) {
    if (tags.has(tag.slug)) continue
    checkOwner(parsed.ownerRevision)
    await storage.saveTag({ ...tag, usageCount: 0 })
    tags.add(tag.slug)
  }
  const restoredIds = new Map(entries.map(e => [e.id, crypto.randomUUID()]))
  for (const { ownerId: _o, deletedAt: _d, ...e } of entries) {
    const ai = Object.hasOwn(parsed.aiByEntry, e.id) ? parsed.aiByEntry[e.id] : undefined
    const id = restoredIds.get(e.id)!
    const reflectionOf = e.reflectionOf && e.reflectionOf !== e.id ? restoredIds.get(e.reflectionOf) : undefined
    const aiId = ai ? crypto.randomUUID() : undefined
    checkOwner(parsed.ownerRevision)
    await storage.saveEntry({
      ...e, id, aiId, reflectionOf, status: e.status === 'processing' ? 'failed' : e.status,
      processError: e.status === 'processing' ? t('settings.zipProcessingInterrupted') : e.processError,
    })
    if (ai && aiId) {
      checkOwner(parsed.ownerRevision)
      await storage.saveEntryAi({ ...ai, id: aiId, entryId: id })
    }
  }
  for (const ag of await storage.listAggregates()) {
    if (ag.scope.type === 'day' && !ag.stale) {
      checkOwner(parsed.ownerRevision)
      await storage.saveAggregate({ ...ag, stale: true })
    }
  }
  checkOwner(parsed.ownerRevision)
}

export async function restoreBackup(parsed: ParsedBackup) {
  checkOwner(parsed.ownerRevision)
  const byRef = indexMedia(parsed.media)
  const entries: Entry[] = []
  const staged: string[] = []
  let skippedParts = 0
  try {
    // 先把原件写到新 ref，再提交记录。不同条目不能复用 ref，硬删除会级联删文件。
    for (const entry of parsed.entries) {
      const parts: EntryPart[] = []
      for (const p of entry.parts) {
        if (p.type === 'text') {
          parts.push({ ...p })
          continue
        }
        const bytes = byRef.get(p.ref)
        if (!bytes?.length) {
          skippedParts++
          parts.push(missingPart(p))
          continue
        }
        checkOwner(parsed.ownerRevision)
        const ref = crypto.randomUUID()
        staged.push(ref)
        try {
          await di.storage.saveMedia(ref, new Blob([new Uint8Array(bytes)], { type: p.mime }))
        } catch {
          throw new Error(t('settings.zipWriteFailed'))
        }
        parts.push({ ...p, ref })
      }
      entries.push({ ...entry, parts })
    }
    checkOwner(parsed.ownerRevision)
    // 普通 noteTransaction 不含 tagsScoped。备份需把标签、分类、记录、AI、摘要和 outbox 一起提交。
    const commit = async () => { await persist(parsed, entries) }
    if (di.storage === dexieStorage) {
      await db.transaction('rw', [
        db.entries, db.entryAi, db.categoriesScoped, db.tagsScoped, db.aggregates, db.syncOutbox, db.syncState,
      ], commit)
    } else {
      await commit()
    }
  } catch (error) {
    for (const ref of staged) await di.storage.deleteMedia(ref).catch(() => {})
    throw error
  }
  return { entries: entries.length, media: staged.length, skippedParts, skippedEntries: 0 }
}
