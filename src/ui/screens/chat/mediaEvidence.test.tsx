import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { sourceExcerpts } from '@/app/chatEvidence'
import { useUiStore } from '@/app/store'
import { buildAnswerPrompt } from '@/adapters/llmShared'
import { buildEmbeddingText, EMBEDDING_TEXT_CAP, textHash } from '@/data/embeddings'
import { detailPath } from '@/domain/mediaEvidence'
import type { ChatMessage, Entry, EntryAi, VideoPart } from '@/domain/types'
import Search from '@/ui/screens/search'
import { buildSearchIndex, EMPTY_FILTERS, filterResults, previewText, searchPattern } from '@/ui/screens/search/helpers'
import { AiBubble } from './AiBubble'
import { noteSources } from './bubbleContent'
import { localRecall, toCite } from './helpers'

vi.mock('@/app/di', () => ({ di: { storage: {}, llm: {} } }))
vi.mock('@/ui/quoteCard', () => ({ QuoteCard: () => null }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const date = '2026-05-06T08:20:00Z'
const first: VideoPart = { type: 'video', ref: 'left', durationSec: 0, caption: '白帆靠岸' }
const second: VideoPart = { type: 'video', ref: '图/2 +?&#%', mime: 'image/png', durationSec: 1, caption: '蓝窗旁的纸鹤' }
const video: VideoPart = { type: 'video', ref: 'film', mediaType: 'video', durationSec: 0, transcript: '绕过浅滩' }
const body = { type: 'text', content: '无关正文' } as const
const album: Entry = {
  id: 'album', createdAt: date, updatedAt: date, status: 'ready', parts: [body, first, video, second],
}
const ai: EntryAi = {
  id: 'ai', entryId: album.id, version: 1, category: 'field', tags: [], facets: {}, modelUsed: 'test', createdAt: date,
  summary: '无关摘要', mediaDescription: { images: '海面漂浮一只橙色浮标。', videos: '一艘绿色小艇正在转弯。' },
}

function lookup(entry: Entry, key: string, data = ai) {
  const [cite] = localRecall({ scope: null, keywords: [key] }, [entry], { album: data }, [])
  const [source] = sourceExcerpts([cite], ['album', 'album', 'fake'], [key])
  return { cite, source }
}

const language = getCurrentLang()
beforeEach(() => setCurrentLang('zh'))
afterEach(() => setCurrentLang(language))

describe('同一媒体的全文、语义、引用证据', () => {
  it('正文和图注各自可检索，AI 说明优先于重复的摘要，不能跨多个附件拼接', () => {
    const index = buildSearchIndex([album, { ...album, id: 'deleted', deletedAt: date }], [], [], { album: ai })
    expect(index).toHaveLength(1)
    const [row] = index
    for (const word of ['白帆', '纸鹤', '橙色浮标', '绿色小艇', '浅滩', '无关正文']) {
      expect(searchPattern(word).test(row.searchText)).toBe(true)
    }
    expect(searchPattern('靠岸绕过').test(row.searchText)).toBe(false)
    expect(previewText(album, { ...ai, summary: '浮标的摘要' }, '浮标')).toContain('AI 图组说明 · 海面漂浮')
    expect(previewText(album, ai, '纸鹤')).toContain('手写图注 · 蓝窗')
    setCurrentLang('en')
    expect(previewText(album, ai, '浮标')).toContain('AI photo group description')
    expect(lookup(album, '浅滩').source.media).toEqual({ kind: 'transcript', group: 'videos', ref: 'film' })
    expect(lookup(album, '无关正文').source).toEqual({ id: 'album', excerpt: '无关正文' })
  })

  it('长转写和首张超长图注不能淹没后图、两种说明，换图注会使向量指纹失效', () => {
    const entry = { ...album, parts: [{ ...body, content: '记录'.repeat(800) }, { ...first, caption: '海'.repeat(900) }, second, video] }
    const text = buildEmbeddingText(entry, ai)
    expect(text.length).toBeLessThanOrEqual(EMBEDDING_TEXT_CAP)
    for (const word of ['记录', '纸鹤', '橙色浮标', '绿色小艇']) expect(text).toContain(word)
    expect(text).not.toContain(second.ref)
    expect(textHash(text)).not.toBe(textHash(buildEmbeddingText({ ...entry, parts: [...entry.parts.slice(0, 2), { ...second, caption: '新图注' }, video] }, ai)))
    expect(textHash(text)).not.toBe(textHash(buildEmbeddingText(entry, { ...ai, mediaDescription: { images: '新说明' } })))
  })

  it('旧照片无 mediaType，照片与视频各一份时分别按 ref 定位，空组不带入残留说明', () => {
    const entry = { ...album, parts: [body, first, video] }
    const { source, cite } = lookup(entry, '橙色浮标')
    expect(source).toEqual({ id: 'album', excerpt: ai.mediaDescription?.images, media: { kind: 'ai', group: 'images', ref: 'left' } })
    expect(cite.textExcerpt).not.toContain('浮标')
    expect(lookup(entry, '绿色小艇').source.media?.ref).toBe('film')
    const removed = { ...album, parts: [body, video] }
    expect(buildEmbeddingText(removed, ai)).not.toContain('浮标')
    expect(localRecall({ scope: null, keywords: ['浮标'] }, [removed], { album: ai }, [])).toHaveLength(0)
    expect(toCite(removed, ai).mediaDescription?.images).toBeUndefined()
    const rows = buildSearchIndex([removed, { ...album, id: 'old', parts: [first] }], [], [], { album: ai })
    for (const [modality, id] of [['image', 'old'], ['video', 'album']]) {
      expect(filterResults(rows, { ...EMPTY_FILTERS, modality }, { album: ai }, new Date()).map(r => r.entry.id)).toEqual([id])
    }
  })

  it('整组说明不借用图注 ref，超过 600 字的命中仍传给模型，不传本地路径', () => {
    const images = '远处是一座山。'.repeat(150) + '灯塔写着ＡＢＣ 123。'
    const { source, cite } = lookup(album, 'abc', { ...ai, mediaDescription: { images } })
    expect(source.excerpt).toContain('ＡＢＣ')
    expect(source.media).toEqual({ kind: 'ai', group: 'images' })
    const prompt = buildAnswerPrompt('灯塔上是什么？', [cite], [])[0].content
    expect(prompt).toContain('图片识别（AI）（整组')
    expect(prompt).toContain('ＡＢＣ')
    expect(prompt).not.toContain(second.ref)
    expect(prompt).not.toContain('原文摘录：灯塔')
    const caption = buildAnswerPrompt('哪张图有纸鹤？', [lookup(album, '纸鹤').cite], [])[0].content
    expect(caption).toContain('第2张图片用户手写图注：蓝窗旁的纸鹤')
    const reordered = { ...album, parts: [body, video, second, first] }
    const after = buildAnswerPrompt('哪张图有纸鹤？', [lookup(reordered, '纸鹤').cite], [])[0].content
    expect(after).toContain('第1张图片用户手写图注：蓝窗旁的纸鹤')
    expect(caption).toContain('图片识别（AI）（整组')
    expect(caption).not.toContain(second.ref)
  })

  it('不把失效的组、删掉的图注或其他账号的片段改指到剩下的图片或正文', () => {
    for (const key of ['橙色浮标', '纸鹤']) {
      const { source } = lookup(album, key)
      const [note] = noteSources(new Set(['album']), [source], [{ ...album, parts: [body, first] }], { album: ai })
      expect(note.excerpt).toBe('')
      expect(note.media).toBeUndefined()
      expect(noteSources(new Set(['album']), [source], [{ ...album, ownerId: 'someone-else' }], { album: ai })).toEqual([])
    }
  })

  it('只有旧的首段引用时依据关键词重新定位，重新排序不会改变图片身份', () => {
    const [note] = noteSources(new Set(['album']), [{ id: 'album', excerpt: body.content }],
      [{ ...album, parts: [second, body, first] }], { album: ai }, ['纸鹤'])
    expect(note.excerpt).toBe(second.caption)
    expect(note.media?.ref).toBe(second.ref)
    const [legacy] = noteSources(new Set(['album']), undefined, [{ ...album, parts: [{ ...first, caption: undefined }] }], { album: ai })
    expect(legacy.media?.ref).toBe(first.ref)
    expect(legacy.excerpt).toBe(ai.mediaDescription?.images)
    const [fromHint] = noteSources(new Set(['album']), [{ id: 'album', excerpt: '蓝窗旁' }], [album], { album: ai })
    expect(fromHint.media?.ref).toBe(second.ref)
  })

  it('多张图有近似图注时选精确匹配，不能让正文里的“照片”一词截走引用', () => {
    const entry = { ...album, parts: [
      { ...body, content: '照片整理完成。' }, { ...first, caption: '橙色 浮标' }, { ...second, caption: '橙色浮标' },
    ] }
    const [cite] = localRecall({ scope: null, keywords: ['照片', '橙色浮标'] }, [entry], { album: ai }, [], '橙色浮标在哪张照片里？')
    expect(cite.mediaExcerpt?.media.ref).toBe(second.ref)
    expect(previewText(entry, ai, '橙色浮标')).toBe('手写图注 · 橙色浮标')
    expect(toCite(entry, ai, ['照片', '浮标'], '哪张照片里有浮标？').mediaExcerpt?.media.kind).toBe('caption')
  })
})

function Destination() {
  const { search, pathname, state } = useLocation()
  return <output>{JSON.stringify({ url: pathname + search, state })}</output>
}

describe('搜索卡和问答引用进入同一详情位置', () => {
  const initial = useUiStore.getState()
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    useUiStore.setState(initial, true)
  })

  it.each([
    ['纸鹤', '手写图注', '?media=' + encodeURIComponent(second.ref), album],
    ['橙色浮标', 'AI 图组说明', '?mediaGroup=images', album],
    ['橙色浮标', 'AI 图片说明', '?media=left', { ...album, parts: [body, first, video] }],
    ['绿色小艇', 'AI 视频说明', '?media=film', album],
    ['绿色小艇', 'AI 视频组说明', '?mediaGroup=videos', { ...album, parts: [video, body, { ...video, ref: 'extra' }] }],
  ] satisfies [string, string, string, Entry][])('%s 显示 %s 并跳到 %s', async (word, label, suffix, entry) => {
    useUiStore.setState({ entries: [entry], aiByEntry: { album: ai }, categories: [], tags: [] })
    const { source } = lookup(entry, word)
    expect(detailPath(source.id, source.media)).toBe('/detail/album' + suffix)
    const msg: ChatMessage = { id: 'answer', role: 'assistant', content: '请查看这条记录。', createdAt: date, sources: [source] }
    for (const view of ['search', 'chat']) {
      await act(async () => root.render(
        <MemoryRouter key={view}>
          <Routes>
            <Route path="/" element={view === 'search' ? <Search /> : <AiBubble msg={msg} fresh={false} isLatest onSuggest={() => {}} />} />
            <Route path="/detail/:id" element={<Destination />} />
          </Routes>
        </MemoryRouter>,
      ))
      if (view === 'search') {
        const input = container.querySelector<HTMLInputElement>('input[type=text]')!
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, word)
          input.dispatchEvent(new Event('input', { bubbles: true }))
        })
        expect(container.querySelector('mark')?.textContent).toBe(word)
      }
      const card = [...container.querySelectorAll('button')].find(el => el.textContent?.includes(label))!
      expect(card.textContent).toContain(word)
      expect(card.textContent).not.toContain(body.content)
      expect(card.textContent).not.toContain(ai.summary)
      await act(async () => card.click())
      expect(JSON.parse(container.querySelector('output')!.textContent!)).toEqual({ url: '/detail/album' + suffix, state: null })
    }
  })
})
