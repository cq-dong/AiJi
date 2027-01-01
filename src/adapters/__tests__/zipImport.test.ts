// PRD trust pack t1（2026-10-05）：zip 导入还原 + 导出 v2。
// 契约：docs/acceptance/prd-trust-pack.md §范围① / §测试要点 t1。
// - parseZip：STORE-only 读取器（EOCD→central→local），与 zipExport buildZip 镜像。
// - readBackup：entries.json 缺失抛 'invalid'；ai/categories/tags 可缺省。
// - restoreBackup：新 id 重映射 / processing→failed / slug 冲突保留 / 缺件原位标注 /
//   纯录音条目保留 / 日聚合置 stale。
// - exportZip v2：产物含 entries/categories/tags.json + manifest.version===2。
// 测试内 mini STORE builder 镜像 buildZip（~40 行），不依赖 zipExport 内部未导出函数。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Category, Entry, EntryAi, Tag } from '@/domain/types'

// ── di mock：捕获 save* 调用 ────────────────────────────────────────────────
const storeMocks = vi.hoisted(() => ({
  saveEntry: vi.fn(),
  saveEntryAi: vi.fn(),
  saveCategory: vi.fn(),
  saveTag: vi.fn(),
  saveMedia: vi.fn(),
  deleteMedia: vi.fn(),
  saveAggregate: vi.fn(),
  listCategories: vi.fn(),
  listTags: vi.fn(),
  listAggregates: vi.fn(),
  getMedia: vi.fn(),
}))

vi.mock('@/app/di', () => ({
  di: { storage: storeMocks, llm: {} },
}))

// ── fileShare mock：exportZip 落盘拦截，捕获 blob 供 parseZip 断言 ───────────
const shareMocks = vi.hoisted(() => ({ saved: [] as { blob: Blob; name: string }[] }))
vi.mock('@/adapters/fileShare', () => ({
  saveBlob: (blob: Blob, name: string) => {
    shareMocks.saved.push({ blob, name })
    return Promise.resolve({ ok: true, method: 'download' })
  },
  canShareFiles: () => false,
}))

import { parseZip, readBackup, restoreBackup } from '@/adapters/zipImport'
import { exportZip } from '@/adapters/zipExport'
import { setCurrentLang } from '@/app/currentLang'
import { setCurrentOwner } from '@/app/currentOwner'
import { useUiStore } from '@/app/store'

// ── mini STORE builder（镜像 zipExport buildZip；method 可参数化以测守卫） ────
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1
    table[i] = c
  }
  return table
})()
function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ data[i]) & 0xff]
  return (crc ^ 0xffffffff) >>> 0
}
function buildStoreZip(files: { name: string; data: Uint8Array; method?: number }[]): Uint8Array {
  const enc = new TextEncoder()
  const meta = files.map((f) => ({
    name: enc.encode(f.name),
    data: f.data,
    crc: crc32(f.data),
    method: f.method ?? 0,
  }))
  const localChunks: Uint8Array[] = []
  const offsets: number[] = []
  let offset = 0
  for (const m of meta) {
    offsets.push(offset)
    const header = new Uint8Array(30)
    const dv = new DataView(header.buffer)
    dv.setUint32(0, 0x04034b50, true)
    dv.setUint16(8, m.method, true)
    dv.setUint32(14, m.crc, true)
    dv.setUint32(18, m.data.length, true)
    dv.setUint32(22, m.data.length, true)
    dv.setUint16(26, m.name.length, true)
    const chunk = new Uint8Array(30 + m.name.length + m.data.length)
    chunk.set(header, 0)
    chunk.set(m.name, 30)
    chunk.set(m.data, 30 + m.name.length)
    localChunks.push(chunk)
    offset += chunk.length
  }
  const cdChunks: Uint8Array[] = []
  let cdSize = 0
  for (let i = 0; i < meta.length; i++) {
    const m = meta[i]
    const entry = new Uint8Array(46 + m.name.length)
    const dv = new DataView(entry.buffer)
    dv.setUint32(0, 0x02014b50, true)
    dv.setUint16(10, m.method, true)
    dv.setUint32(16, m.crc, true)
    dv.setUint32(20, m.data.length, true)
    dv.setUint32(24, m.data.length, true)
    dv.setUint16(28, m.name.length, true)
    dv.setUint32(42, offsets[i], true)
    entry.set(m.name, 46)
    cdChunks.push(entry)
    cdSize += entry.length
  }
  const eocd = new Uint8Array(22)
  const dv = new DataView(eocd.buffer)
  dv.setUint32(0, 0x06054b50, true)
  dv.setUint16(8, meta.length, true)
  dv.setUint16(10, meta.length, true)
  dv.setUint32(12, cdSize, true)
  dv.setUint32(16, offset, true)
  const out = new Uint8Array(offset + cdSize + 22)
  let pos = 0
  for (const c of [...localChunks, ...cdChunks]) {
    out.set(c, pos)
    pos += c.length
  }
  out.set(eocd, pos)
  return out
}

// ── 数据工厂 ────────────────────────────────────────────────────────────────
const enc = new TextEncoder()
const dec = new TextDecoder()

function makeEntry(over: Partial<Entry> & { id: string }): Entry {
  return {
    createdAt: '2026-09-01T08:00:00.000Z',
    updatedAt: '2026-09-01T08:00:00.000Z',
    parts: [{ type: 'text', content: 'hello' }],
    status: 'ready',
    ...over,
  }
}
function makeAi(entryId: string, over: Partial<EntryAi> = {}): EntryAi {
  return {
    id: `ai-${entryId}`,
    entryId,
    version: 1,
    category: 'idea',
    tags: ['t1'],
    facets: {},
    modelUsed: 'deepseek-v4-flash',
    createdAt: '2026-09-01T08:05:00.000Z',
    ...over,
  }
}
function makeCategory(slug: string): Category {
  return { slug, label: slug, aliases: [], usageCount: 7, createdAt: '2026-09-01T00:00:00.000Z' }
}
function makeTag(slug: string): Tag {
  return { slug, label: slug, usageCount: 3, createdAt: '2026-09-01T00:00:00.000Z' }
}

function backupZip(opts: {
  entries?: Entry[]
  ai?: Record<string, EntryAi>
  categories?: Category[]
  tags?: Tag[]
  media?: Record<string, Uint8Array>
  omitEntriesJson?: boolean
}): Blob {
  const files: { name: string; data: Uint8Array }[] = []
  if (!opts.omitEntriesJson) files.push({ name: 'entries.json', data: enc.encode(JSON.stringify(opts.entries ?? [])) })
  if (opts.ai) files.push({ name: 'ai.json', data: enc.encode(JSON.stringify(opts.ai)) })
  if (opts.categories) files.push({ name: 'categories.json', data: enc.encode(JSON.stringify(opts.categories)) })
  if (opts.tags) files.push({ name: 'tags.json', data: enc.encode(JSON.stringify(opts.tags)) })
  for (const [name, data] of Object.entries(opts.media ?? {})) files.push({ name, data })
  const zip = buildStoreZip(files)
  return new Blob([zip.buffer as ArrayBuffer], { type: 'application/zip' })
}

beforeEach(() => {
  setCurrentLang('zh')
  setCurrentOwner('local')
  for (const fn of Object.values(storeMocks)) fn.mockReset()
  storeMocks.listCategories.mockResolvedValue([])
  storeMocks.listTags.mockResolvedValue([])
  storeMocks.listAggregates.mockResolvedValue([])
  storeMocks.saveEntry.mockResolvedValue(undefined)
  storeMocks.saveEntryAi.mockResolvedValue(undefined)
  storeMocks.saveCategory.mockResolvedValue(undefined)
  storeMocks.saveTag.mockResolvedValue(undefined)
  storeMocks.saveMedia.mockResolvedValue(undefined)
  storeMocks.deleteMedia.mockResolvedValue(undefined)
  useUiStore.setState({ hydrated: true, entries: [], aiByEntry: {}, categories: [], tags: [] })
  storeMocks.saveAggregate.mockResolvedValue(undefined)
  shareMocks.saved.length = 0
})

// ── parseZip ────────────────────────────────────────────────────────────────
describe('parseZip', () => {
  it('STORE builder round-trip：文件名与内容还原', () => {
    const zip = buildStoreZip([
      { name: 'entries.json', data: enc.encode('[{"id":"a"}]') },
      { name: 'media/ref-1.webm', data: new Uint8Array([1, 2, 3, 255]) },
    ])
    const files = parseZip(zip)
    expect(files.size).toBe(2)
    expect(dec.decode(files.get('entries.json'))).toBe('[{"id":"a"}]')
    expect([...(files.get('media/ref-1.webm') ?? [])]).toEqual([1, 2, 3, 255])
  })

  it('method≠0（deflate）抛 invalid', () => {
    const zip = buildStoreZip([{ name: 'a.txt', data: enc.encode('x'), method: 8 }])
    expect(() => parseZip(zip)).toThrow('invalid')
  })

  it('非 zip 内容抛 invalid', () => {
    expect(() => parseZip(enc.encode('not a zip at all, no eocd here'))).toThrow('invalid')
  })
})

// ── readBackup ──────────────────────────────────────────────────────────────
describe('readBackup', () => {
  it('清理非法书签，保留转写、原音频和不含书签的旧格式', async () => {
    const audio = { type: 'audio' as const, ref: 'clip.opus', durationSec: 3, transcript: '原始转写' }
    const parts = [
      { ...audio, bookmarks: [2, 3, -1, 1.2, 0, 2, '1', null] },
      { ...audio, bookmarks: 'invalid' },
      audio,
      { type: 'text', content: '正文', bookmarks: [0] },
      { ...audio, type: 'video', durationSec: 0, caption: '图注', bookmarks: [0] },
    ]
    const parsed = await readBackup(backupZip({
      entries: [makeEntry({ id: 'e1', parts: parts as Entry['parts'] })],
      media: { 'media/clip.opus.bin': enc.encode('recording') },
    }))
    expect(parsed.entries[0].parts).toEqual([
      { ...audio, bookmarks: [0, 2] }, audio, audio, { type: 'text', content: '正文' },
      { ...audio, type: 'video', durationSec: 0, caption: '图注' },
    ])
    await restoreBackup(parsed)
    const saved = storeMocks.saveEntry.mock.calls[0][0] as Entry
    const [ref, blob] = storeMocks.saveMedia.mock.calls[0] as [string, Blob]
    expect(saved.parts[0]).toEqual({ ...audio, ref, bookmarks: [0, 2] })
    expect(await blob.text()).toBe('recording')
  })

  it('只保留前 60 个不同的有效整秒并按时间排序', async () => {
    const seconds = Array.from({ length: 60 }, (_, i) => i)
    const part = { type: 'audio' as const, ref: 'clip', durationSec: 70,
      bookmarks: [-1, 59, ...seconds.toReversed(), 60] }
    const parsed = await readBackup(backupZip({ entries: [makeEntry({ id: 'e1', parts: [part] })] }))
    expect(parsed.entries[0].parts[0]).toEqual({ ...part, bookmarks: seconds })
  })

  it('entries.json 缺失 → 抛 invalid（不是有效备份或版本过旧）', async () => {
    await expect(readBackup(backupZip({ omitEntriesJson: true }))).rejects.toThrow('invalid')
  })

  it('ai/categories/tags 可缺省 → {} / [] / []，计数正确', async () => {
    const parsed = await readBackup(
      backupZip({
        entries: [makeEntry({ id: 'e1' })],
        media: { 'media/r1.webm': new Uint8Array([9]) },
      }),
    )
    expect(parsed.entries).toHaveLength(1)
    expect(parsed.aiByEntry).toEqual({})
    expect(parsed.categories).toEqual([])
    expect(parsed.tags).toEqual([])
    expect(parsed.entryCount).toBe(1)
    expect(parsed.mediaCount).toBe(0) // 游离文件不能算作可还原的媒体
    expect(parsed.media.has('media/r1.webm')).toBe(true)
  })
})

// ── restoreBackup ───────────────────────────────────────────────────────────
describe('会议录音备份', () => {
  const audio = { type: 'audio' as const, ref: 'voice', durationSec: 3, transcript: '原始转写' }
  const turn = { speaker: 1, startMs: 0, endMs: 5000, text: '结论' }
  const media = { 'media/voice.webm': enc.encode('audio') }

  it('预览和恢复只保留合法的整组发言、对应姓名和音频书签', async () => {
    const parts = [
      { ...audio, bookmarks: [1, 3], meeting: { speakerCount: 2, turns: [{ ...turn, extra: true }],
        names: { 1: ' 张\n三 ', 2: '未出现' }, extra: true } },
      { ...audio, meeting: { turns: [turn, { ...turn, endMs: 5001 }] } },
      { ...audio, meeting: { speakerCount: 1 } },
      { ...audio, meeting: [] },
      { type: 'text', content: '备注', meeting: {} },
      { type: 'video', ref: 'video', durationSec: 2, meeting: {} },
    ]
    const parsed = await readBackup(backupZip({
      entries: [makeEntry({ id: 'meeting', parts: parts as Entry['parts'] })], media,
    }))
    const valid = { ...audio, bookmarks: [1], meeting: { speakerCount: 2, turns: [turn], names: { 1: '张 三' } } }
    expect(parsed.entries[0].parts).toEqual([
      valid, audio, audio, audio, { type: 'text', content: '备注' }, { type: 'video', ref: 'video', durationSec: 2 },
    ])
    await restoreBackup(parsed)
    const [saved] = storeMocks.saveEntry.mock.calls[0] as [Entry]
    expect(saved.parts[0]).toEqual({ ...valid, ref: storeMocks.saveMedia.mock.calls[0][0] })
    expect(saved.parts[1]).toEqual({ ...audio, ref: storeMocks.saveMedia.mock.calls[1][0] })
    expect(saved.status).toBe('ready')
  })

  it('待识别、损坏、缺件会议均不进入启动或回网的自动重试队列', async () => {
    const pending = { ...audio, transcript: '', meeting: {} }
    const entries = [
      makeEntry({ id: 'shared', status: 'failed', parts: [{ ...audio, transcript: '' }] }),
      makeEntry({ id: 'a', status: 'processing', parts: [pending] }),
      makeEntry({ id: 'b', status: 'failed', processError: '上次失败', parts: [
        { type: 'text', content: '一并保留' }, { ...audio, meeting: { speakerCount: 5 } },
      ] }),
      makeEntry({ id: 'c', status: 'offline-pending', parts: [{ ...pending, ref: 'missing' }] }),
      makeEntry({ id: 'd', status: 'failed', parts: [{ ...pending, ref: 'bad', meeting: { turns: [turn, { ...turn, speaker: 0 }] } }] }),
    ]
    await restoreBackup(await readBackup(backupZip({ entries, media: { ...media, 'media/bad.webm': enc.encode('bad') } })))
    const saved = storeMocks.saveEntry.mock.calls.map(([row]) => row as Entry)
    expect(saved.map(e => e.status)).toEqual(['idle', 'idle', 'idle', 'idle', 'idle'])
    expect(saved.every(e => e.processError === undefined)).toBe(true)
    expect(saved[1].parts[0]).toHaveProperty('meeting', {})
    expect(saved[2].parts[1]).toMatchObject({ meeting: { speakerCount: 5 }, transcript: '原始转写' })
    expect(saved[3].parts[0].type).toBe('text')
    expect(saved[4].parts[0]).not.toHaveProperty('meeting')
    const before = useUiStore.getState()
    const processEntry = vi.fn()
    try {
      useUiStore.setState({ entries: saved, online: true, processEntry })
      await useUiStore.getState().sweepProcessingCorpses()
      await useUiStore.getState().retryFailedEntries()
      expect(processEntry).not.toHaveBeenCalled()
    } finally {
      useUiStore.setState(before)
    }
  })

  it('缺少原件和纯文本时用有效发言保留可读内容', async () => {
    const part = { ...audio, transcript: '', meeting: { turns: [turn], names: { 1: '小林' } } }
    await restoreBackup(await readBackup(backupZip({ entries: [makeEntry({ id: 'a', parts: [part] })] })))
    expect(storeMocks.saveEntry.mock.calls[0][0].parts).toEqual([
      { type: 'text', content: expect.stringContaining('小林：结论') },
    ])
  })

  it('旧包从本机补回待识别会议时也不自动发送', async () => {
    const entry = makeEntry({ id: 'old', ownerId: 'local', status: 'failed', parts: [{ ...audio, transcript: '' }] })
    useUiStore.setState({ entries: [{ ...entry, parts: [{ ...audio, meeting: {} }] }] })
    storeMocks.getMedia.mockResolvedValue(new Blob(['local-meeting']))
    const parsed = await readBackup(backupZip({ entries: [entry] }))
    expect(parsed.recoveredMediaCount).toBe(1)
    await restoreBackup(parsed)
    expect(storeMocks.saveEntry.mock.calls[0][0]).toMatchObject({ status: 'idle' })
    expect(await storeMocks.saveMedia.mock.calls[0][1].text()).toBe('local-meeting')
  })

  it('实际导出再导入保留发言、姓名、手工原文与书签，只重建媒体引用', async () => {
    const part = { ...audio, mime: 'audio/webm', bookmarks: [0, 2],
      meeting: { speakerCount: 2, turns: [turn], names: { 1: '林' } } }
    useUiStore.setState({ entries: [makeEntry({ id: 'roundtrip', parts: [part] })] })
    storeMocks.getMedia.mockResolvedValue(new Blob(['meeting'], { type: part.mime }))
    expect((await exportZip()).ok).toBe(true)
    const parsed = await readBackup(shareMocks.saved[0].blob)
    expect(parsed.entries[0].parts).toEqual([part])
    await restoreBackup(parsed)
    const [ref, blob] = storeMocks.saveMedia.mock.calls[0] as [string, Blob]
    expect(ref).not.toBe(part.ref)
    expect(await blob.text()).toBe('meeting')
    expect(storeMocks.saveEntry.mock.calls[0][0].parts).toEqual([{ ...part, ref }])
  })
})

describe('restoreBackup', () => {
  it('round-trip：新 id / aiId·entryId 重映射 / ref 重写且媒体落新 ref / version·modelUsed 原样', async () => {
    const entry = makeEntry({
      id: 'old-e1',
      parts: [
        { type: 'text', content: 'hello' },
        { type: 'audio', ref: 'old-ref', durationSec: 3, mime: 'audio/webm' },
      ],
    })
    const parsed = await readBackup(
      backupZip({
        entries: [entry],
        ai: { 'old-e1': makeAi('old-e1', { version: 3, modelUsed: 'qwen3.5-flash' }) },
        media: { 'media/old-ref.webm': new Uint8Array([7, 7, 7]) },
      }),
    )
    const r = await restoreBackup(parsed)
    expect(r).toEqual({ entries: 1, media: 1, skippedParts: 0, skippedEntries: 0 })

    expect(storeMocks.saveEntry).toHaveBeenCalledTimes(1)
    const saved = storeMocks.saveEntry.mock.calls[0][0] as Entry
    expect(saved.id).not.toBe('old-e1')
    expect(saved.parts).toHaveLength(2)
    const audio = saved.parts[1] as { ref: string }
    expect(audio.ref).not.toBe('old-ref')

    // 媒体落新 ref，内容与 zip 内一致
    expect(storeMocks.saveMedia).toHaveBeenCalledTimes(1)
    const [mediaRef, mediaBlob] = storeMocks.saveMedia.mock.calls[0] as [string, Blob]
    expect(mediaRef).toBe(audio.ref)
    expect(new Uint8Array(await mediaBlob.arrayBuffer())).toEqual(new Uint8Array([7, 7, 7]))

    // EntryAi：id/entryId 重映射，version/modelUsed 原样，entry.aiId 同步改指
    expect(storeMocks.saveEntryAi).toHaveBeenCalledTimes(1)
    const savedAi = storeMocks.saveEntryAi.mock.calls[0][0] as EntryAi
    expect(savedAi.entryId).toBe(saved.id)
    expect(savedAi.id).not.toBe('ai-old-e1')
    expect(saved.aiId).toBe(savedAi.id)
    expect(savedAi.version).toBe(3)
    expect(savedAi.modelUsed).toBe('qwen3.5-flash')
  })

  it("status 'processing' → 'failed' + processError 补还原说明；其余 status 原样", async () => {
    const parsed = await readBackup(
      backupZip({
        entries: [
          makeEntry({ id: 'p1', status: 'processing' }),
          makeEntry({ id: 'p2', status: 'failed', processError: '原错误' }),
          makeEntry({ id: 'p3', status: 'idle' }),
        ],
      }),
    )
    await restoreBackup(parsed)
    const saved = storeMocks.saveEntry.mock.calls.map((c) => c[0] as Entry)
    expect(saved[0].status).toBe('failed')
    expect(saved[0].processError).toBe('备份还原时原处理未完成，可重试')
    expect(saved[1].status).toBe('failed')
    expect(saved[1].processError).toBe('原错误')
    expect(saved[2].status).toBe('idle')
    expect(saved[2].processError).toBeUndefined()
  })

  it('slug 冲突保留现有类别/标签；新增插入 usageCount=0', async () => {
    storeMocks.listCategories.mockResolvedValue([makeCategory('idea')])
    storeMocks.listTags.mockResolvedValue([makeTag('t1')])
    const parsed = await readBackup(
      backupZip({
        entries: [makeEntry({ id: 'e1' })],
        categories: [makeCategory('idea'), makeCategory('project')],
        tags: [makeTag('t1'), makeTag('t2')],
      }),
    )
    await restoreBackup(parsed)
    expect(storeMocks.saveCategory).toHaveBeenCalledTimes(1)
    expect((storeMocks.saveCategory.mock.calls[0][0] as Category).slug).toBe('project')
    expect((storeMocks.saveCategory.mock.calls[0][0] as Category).usageCount).toBe(0)
    expect(storeMocks.saveTag).toHaveBeenCalledTimes(1)
    expect((storeMocks.saveTag.mock.calls[0][0] as Tag).slug).toBe('t2')
    expect((storeMocks.saveTag.mock.calls[0][0] as Tag).usageCount).toBe(0)
  })

  it('缺件按文件去重，保留原位图注和转写，纯录音即使没有转写也能恢复', async () => {
    const parsed = await readBackup(backupZip({
      entries: [
        makeEntry({ id: 'mixed', parts: [
          { type: 'text', content: '前' },
          { type: 'video', ref: 'photo', durationSec: 0, caption: '散步', width: 320, height: 240 },
          { type: 'audio', ref: 'voice', durationSec: 7, transcript: '一段转写' },
          { type: 'text', content: '后' },
        ] }),
        makeEntry({ id: 'voice-only', parts: [{ type: 'audio', ref: 'voice', durationSec: 7 }] }),
      ],
      media: { 'media/photo.jpg': new Uint8Array(), 'media/voice.poster.png': enc.encode('poster') },
    }))
    expect(parsed).toMatchObject({ missingMediaCount: 2, affectedEntryCount: 2, mediaCount: 0 })
    const r = await restoreBackup(parsed)
    expect(r).toMatchObject({ entries: 2, media: 0, skippedParts: 3, skippedEntries: 0 })
    const [mixed, recording] = storeMocks.saveEntry.mock.calls.map(([e]) => e as Entry)
    expect(mixed.parts).toMatchObject([
      { content: '前' }, { content: expect.stringContaining('散步') },
      { content: expect.stringContaining('一段转写') }, { content: '后' },
    ])
    expect(recording.parts).toMatchObject([{ type: 'text', content: expect.stringContaining('7') }])
    expect(storeMocks.saveMedia).not.toHaveBeenCalled()
  })

  it('写媒体失败先中止并清理本次文件，已有记录和分类不动', async () => {
    const parsed = await readBackup(backupZip({
      entries: [makeEntry({ id: 'a' }), makeEntry({ id: 'b', parts: [
        { type: 'audio', ref: 'r', durationSec: 1 },
        { type: 'video', ref: 's', durationSec: 0 },
      ] })],
      categories: [makeCategory('new')],
      media: { 'media/r.bin': enc.encode('a'), 'media/s.jpg': enc.encode('b') },
    }))
    storeMocks.saveMedia.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('quota'))
    await expect(restoreBackup(parsed)).rejects.toThrow()
    expect(storeMocks.saveEntry).not.toHaveBeenCalled()
    expect(storeMocks.saveCategory).not.toHaveBeenCalled()
    expect(storeMocks.deleteMedia).toHaveBeenCalledWith(storeMocks.saveMedia.mock.calls[0][0])
    expect(storeMocks.deleteMedia).not.toHaveBeenCalledWith('r')
  })

  it('日聚合全部置 stale 落库；周/月不动', async () => {
    const day = { id: 'a1', scope: { type: 'day', range: '2026-09-01' }, summary: 's', entryIds: [], modelUsed: 'm', createdAt: '2026-09-01', stale: false }
    const dayStale = { ...day, id: 'a2', stale: true }
    const week = { ...day, id: 'a3', scope: { type: 'week', range: '2026-W36' } }
    storeMocks.listAggregates.mockResolvedValue([day, dayStale, week])
    const parsed = await readBackup(backupZip({ entries: [makeEntry({ id: 'e1' })] }))
    await restoreBackup(parsed)
    expect(storeMocks.saveAggregate).toHaveBeenCalledTimes(1)
    const savedAg = storeMocks.saveAggregate.mock.calls[0][0] as typeof day
    expect(savedAg.id).toBe('a1')
    expect(savedAg.stale).toBe(true)
  })
})

// ── exportZip v2 ────────────────────────────────────────────────────────────
describe('exportZip v2', () => {
  it('产物含 entries/categories/tags.json + manifest.version===2，可读回还原', async () => {
    const entry = makeEntry({
      id: 'ex1', projects: ['书摘'], favoriteAt: '2026-12-30T11:20:00Z',
      parts: [
        { type: 'text', content: 'hi' },
        { type: 'audio', ref: 'r1', durationSec: 2, mime: 'audio/webm' },
      ],
    })
    storeMocks.getMedia.mockResolvedValue(new Blob([new Uint8Array([5, 5])], { type: 'audio/webm' }))
    useUiStore.setState({
      hydrated: true,
      entries: [entry],
      aiByEntry: { ex1: makeAi('ex1') },
      categories: [makeCategory('idea')],
      tags: [makeTag('t1')],
    })

    const result = await exportZip()
    expect(result.ok).toBe(true)
    expect(shareMocks.saved).toHaveLength(1)

    const zip = new Uint8Array(await shareMocks.saved[0].blob.arrayBuffer())
    const files = parseZip(zip)
    // v2 三个新文件
    const entriesJson = JSON.parse(dec.decode(files.get('entries.json'))) as Entry[]
    expect(entriesJson).toHaveLength(1)
    expect(entriesJson[0].id).toBe('ex1')
    expect(JSON.parse(dec.decode(files.get('categories.json')))).toHaveLength(1)
    expect(JSON.parse(dec.decode(files.get('tags.json')))).toHaveLength(1)
    // markdown / ai.json / media 布局不变
    expect(files.has('entries/ex1.md')).toBe(true)
    expect(files.has('ai.json')).toBe(true)
    expect(files.has('media/r1.webm')).toBe(true)
    // manifest v2
    const manifest = JSON.parse(dec.decode(files.get('manifest.json'))) as { version: number }
    expect(manifest.version).toBe(2)

    // 真·round-trip：导出包喂回 readBackup → restoreBackup
    const parsed = await readBackup(shareMocks.saved[0].blob)
    expect(parsed.entryCount).toBe(1)
    expect(parsed.mediaCount).toBe(1)
    const r = await restoreBackup(parsed)
    expect(r).toEqual({ entries: 1, media: 1, skippedParts: 0, skippedEntries: 0 })
    const saved = storeMocks.saveEntry.mock.calls[0][0] as Entry
    expect(saved.id).not.toBe('ex1')
    expect(saved).toMatchObject({ projects: ['书摘'], favoriteAt: '2026-12-30T11:20:00Z' })
  })
})

describe('备份完整性', () => {
  it('旧 v2 无 manifest 可还原，重复导入不复用记录 ID、媒体 ref 或旧 owner', async () => {
    const parsed = await readBackup(backupZip({
      entries: [makeEntry({ id: 'old', ownerId: 'other', parts: [{ type: 'audio', ref: 'x.opus', durationSec: 2 }] })],
      media: { 'media/x.opus.bin': enc.encode('abc') },
    }))
    await restoreBackup(parsed)
    await restoreBackup(parsed)
    expect(new Set(storeMocks.saveEntry.mock.calls.map(([e]) => e.id)).size).toBe(2)
    expect(new Set(storeMocks.saveMedia.mock.calls.map(([ref]) => ref)).size).toBe(2)
    for (const [e] of storeMocks.saveEntry.mock.calls) expect(e.ownerId).toBeUndefined()
  })

  it('损坏 JSON 或条目结构不可当作空库导入', async () => {
    for (const data of ['[', '[null]', '[{"id":"x","parts":"text"}]', '{}']) {
      const zip = buildStoreZip([{ name: 'entries.json', data: enc.encode(data) }])
      await expect(readBackup(new Blob([new Uint8Array(zip)]))).rejects.toThrow('invalid')
    }
    await expect(readBackup(backupZip({ entries: [makeEntry({ id: 'a' })], media: {
      'ai.json': enc.encode('oops'),
    } }))).rejects.toThrow('invalid')
    expect(storeMocks.saveEntry).not.toHaveBeenCalled()
  })

  it('拒绝损坏的媒体、截断包、重名文件及同一 ref 多扩展名', async () => {
    const file = { name: 'media/x.jpg', data: enc.encode('abcd') }
    const zip = buildStoreZip([file])
    expect(() => parseZip(zip.subarray(0, -1))).toThrow('invalid')
    zip[30 + file.name.length] ^= 1
    expect(() => parseZip(zip)).toThrow('invalid')
    expect(() => parseZip(buildStoreZip([file, file]))).toThrow('invalid')
    await expect(readBackup(backupZip({
      entries: [makeEntry({ id: 'e', parts: [{ type: 'video', ref: 'x', durationSec: 0 }] })],
      media: { 'media/x.jpg': enc.encode('one'), 'media/x.png': enc.encode('two') },
    }))).rejects.toThrow('invalid')
  })

  it('新包图文交错、图注、尺寸和录音经过 ZIP 完整往返', async () => {
    const parts: Entry['parts'] = [
      { type: 'text', content: '前段' },
      { type: 'video', ref: 'pic', durationSec: 0, mime: 'image/png', caption: '雨后', width: 1080, height: 810 },
      { type: 'text', content: '后段' },
      { type: 'audio', ref: 'voice', durationSec: 1, mime: 'audio/webm' },
    ]
    useUiStore.setState({ entries: [makeEntry({ id: 'mix', parts })] })
    storeMocks.getMedia.mockImplementation(async (ref: string) => new Blob([ref]))
    expect((await exportZip()).ok).toBe(true)
    const blob = shareMocks.saved[0].blob
    const md = dec.decode(parseZip(new Uint8Array(await blob.arrayBuffer())).get('entries/mix.md'))
    expect(md).toMatch(/前段[\s\S]*media\/pic.png[\s\S]*雨后[\s\S]*后段[\s\S]*media\/voice.webm/)
    const parsed = await readBackup(blob)
    expect(parsed.entries[0].parts).toEqual(parts)
    await restoreBackup(parsed)
    expect(storeMocks.saveEntry.mock.calls[0][0].parts).toEqual(parts.map(p => p.type === 'text' ? p : { ...p, ref: expect.any(String) }))
  })
})

describe('导入补件和旧包兼容', () => {
  const original = makeEntry({ id: 'old', ownerId: 'local', parts: [
    { type: 'audio', ref: 'voice', durationSec: 3, mime: 'audio/webm' },
  ] })

  it('仅从当前账号同条记录补齐，外部包不能指定任意本机文件', async () => {
    useUiStore.setState({ entries: [original] })
    storeMocks.getMedia.mockResolvedValue(new Blob(['audio']))
    const parsed = await readBackup(backupZip({ entries: [
      original, makeEntry({ id: 'alien', parts: [{ type: 'video', ref: 'private', durationSec: 0 }] }),
    ] }))
    expect(storeMocks.getMedia).toHaveBeenCalledExactlyOnceWith('voice')
    expect(parsed).toMatchObject({ mediaCount: 1, recoveredMediaCount: 1, missingMediaCount: 1 })
    expect(storeMocks.saveEntry).not.toHaveBeenCalled()
    await restoreBackup(parsed)
    expect(storeMocks.saveMedia).toHaveBeenCalledTimes(1)
    expect(await storeMocks.saveMedia.mock.calls[0][1].text()).toBe('audio')
  })

  it('预览后切换账号中止恢复，原账号换回也不能继续', async () => {
    const parsed = await readBackup(backupZip({ entries: [original] }))
    setCurrentOwner('other')
    setCurrentOwner('local')
    await expect(restoreBackup(parsed)).rejects.toThrow('账号已切换')
    expect(storeMocks.saveEntry).not.toHaveBeenCalled()
  })

  it('早期 CRC 表写出的 v2 可读，篡改后拒绝', async () => {
    const data = enc.encode(JSON.stringify([original]))
    const zip = buildStoreZip([{ name: 'entries.json', data }])
    const view = new DataView(zip.buffer)
    const central = view.getUint32(zip.length - 6, true)
    let crc = 0xffffffff
    for (const byte of data) {
      let c = (crc ^ byte) & 255
      for (let i = 0; i < 8; i++) if (c & 1) c = (c >>> 1) ^ 0xedb88320
      crc = (crc >>> 8) ^ c
    }
    view.setUint32(14, ~crc, true)
    view.setUint32(central + 16, ~crc, true)
    expect((await readBackup(new Blob([new Uint8Array(zip)]))).entries).toEqual([original])
    zip[central - 2] ^= 1
    expect(() => parseZip(zip)).toThrow('invalid')
  })

  it('无结构数据的旧单条 v1 包不能显示恢复成功', async () => {
    await expect(readBackup(backupZip({ omitEntriesJson: true, media: {
      'entries/old.md': enc.encode('hello'), 'manifest.json': enc.encode('{"version":1}'),
    } }))).rejects.toThrow('invalid')
  })
})

it('remaps reflection links on import and drops malformed optional metadata without losing the notes', async () => {
  const imported = await readBackup(backupZip({ entries: [
    makeEntry({ id: 'new', reflectionOf: 'old', projects: ['  Zine', 'zine', '  '], favoriteAt: '1' }),
    makeEntry({ id: 'old', reflectionOf: 'missing' }),
  ] }))
  await restoreBackup(imported)
  const [reflection, original] = storeMocks.saveEntry.mock.calls.map(call => call[0] as Entry)
  expect(reflection.reflectionOf).toBe(original.id)
  expect(original.reflectionOf).toBeUndefined()
  expect(reflection.projects).toEqual(['Zine'])
  expect(reflection.favoriteAt).toBeUndefined()
})
