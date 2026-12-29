import { describe, expect, it } from 'vitest'
import type { ChatQuery, Entry, EntryAi, Tag } from '@/domain/types'
import { filterByScope, localRecall, toCite } from './helpers'

const noon = '2026-07-15T12:00:00'
const day = { type: 'day', range: '2026-07-15' } as const

function note(id: string, text = '', patch: Partial<Entry> = {}): Entry {
  return {
    id, createdAt: noon, updatedAt: noon, status: 'ready',
    parts: [{ type: 'text', content: text }], ...patch,
  }
}

function ai(entryId: string, patch: Partial<EntryAi> = {}): EntryAi {
  return {
    id: 'ai-' + entryId, entryId, version: 1, category: 'c1', tags: [], facets: {},
    modelUsed: 'test', createdAt: noon, ...patch,
  }
}

function ids(query: ChatQuery, entries: Entry[], byId: Record<string, EntryAi> = {}, tags: Tag[] = []) {
  return localRecall(query, entries, byId, tags).map(c => c.id)
}

describe('日期和类别限定候选集', () => {
  const entries = [
    note('wrong-day', '跑步', { createdAt: '2026-07-14T23:59:59' }),
    note('wrong-cat', '跑步'), note('no-ai', '跑步'), note('other', '游泳'), note('hit', '跑步'),
  ]
  const byId = {
    'wrong-day': ai('wrong-day'), 'wrong-cat': ai('wrong-cat', { category: 'c2' }),
    other: ai('other'), hit: ai('hit'),
  }
  const query = { scope: day, categorySlugs: ['c1'], keywords: ['跑步'] }

  it('时间、类别、关键词必须相交，任何一项无结果都不回退', () => {
    expect(ids(query, entries, byId)).toEqual(['hit'])
    expect(ids({ ...query, keywords: ['骑行'] }, entries, byId)).toEqual([])
    expect(ids({ ...query, categorySlugs: ['missing'] }, entries, byId)).toEqual([])
    expect(ids({ scope: { type: 'month', range: '2026-05' }, keywords: [] }, entries, byId)).toEqual([])
  })

  it('filterByScope 只按范围筛选，保留顺序、引用和无关键词命中的条目', () => {
    const scoped = filterByScope(query, entries, byId)
    expect(scoped).toEqual([entries[3], entries[4]])
    expect(scoped[0]).toBe(entries[3])
    expect(filterByScope({ ...query, categorySlugs: ['c1', 'c2'] }, entries, byId))
      .toEqual([entries[1], entries[3], entries[4]])
    expect(filterByScope({ ...query, categorySlugs: [] }, entries, byId)).toEqual(entries.slice(1))
  })

  it('按本地日期和跨年 ISO 周筛选，无效日期不进入时间范围', () => {
    const first = note('first', '', { createdAt: new Date(2025, 11, 29, 0, 0).toISOString() })
    const last = note('last', '', { createdAt: new Date(2026, 0, 4, 23, 59).toISOString() })
    const rows = [first, last, note('next', '', { createdAt: '2026-01-05T00:00:00' }),
      note('invalid', '', { createdAt: 'bad' })]
    expect(ids({ scope: { type: 'week', range: '2026-W01' }, keywords: [] }, rows)).toEqual(['last', 'first'])
    expect(ids({ scope: { type: 'month', range: '2025-12' }, keywords: [] }, rows)).toEqual(['first'])
  })
})

describe('一般召回', () => {
  const rows = Array.from({ length: 18 }, (_, i) =>
    note(String(i), '跑步', { createdAt: new Date(2026, 6, 1 + i).toISOString() }))

  it('显式词无关时返回空，即使同时出现最近、记录等泛词', () => {
    const entries = [note('a', '我最近记录了慢跑的想法')]
    for (const keywords of [['南极考察'], ['最近', '记录', '南极考察'], ['南极考察', '想法'], ['最近的南极考察记录'],
      ['我', '的', '南极考察'], ['最近', '学习']]) {
      expect(ids({ scope: null, keywords }, entries)).toEqual([])
    }
    expect(ids({ scope: day, keywords: ['学习'] }, entries)).toEqual([])
  })

  it('最近回顾和有具体主题的回顾分开处理，泛词不替代主题', () => {
    const entries = [note('a', '昨天学习了折纸'), note('b', '晨跑')]
    expect(ids({ scope: day, keywords: ['今天', '记录'] }, entries)).toEqual(['a', 'b'])
    expect(ids({ scope: null, keywords: ['最近', '学习'] }, entries)).toEqual(['a'])
    expect(ids({ scope: day, keywords: ['今天的那条关于折纸的记录'] }, entries)).toEqual(['a'])
    expect(ids({ scope: day, keywords: ['记录', '月球'] }, entries)).toEqual([])
  })

  it('带时间范围的检索仍保留姓周的人名和以“的”开头的名词', () => {
    const entries = [note('a', '周杰伦的演唱会'), note('b', '杰伦'), note('c', '的士'), note('d', '战士')]
    expect(ids({ scope: day, keywords: ['周杰伦'] }, entries)).toEqual(['a'])
    expect(ids({ scope: day, keywords: ['的士'] }, entries)).toEqual(['c'])
  })

  it('普通问题中的操作名可以是检索主题，不应放宽为整个时间范围', () => {
    const entries = [note('a', '修复了批量删除功能'), note('b', '无关')]
    expect(ids({ scope: day, keywords: ['删除'] }, entries)).toEqual(['a'])
    expect(ids({ scope: day, keywords: ['标签'] }, entries)).toEqual([])
  })

  it('同名时用户标题优先于建议标题；回收站条目不进入检索和语义候选', () => {
    const entries = [
      note('ai'), note('old', '', { title: '展会', createdAt: '2020-01-01T12:00:00' }),
      note('trash', '', { title: '展会', deletedAt: noon }),
    ]
    const query = { scope: null, keywords: ['展会'] }
    expect(ids(query, entries, { ai: ai('ai', { titleSuggestion: '展会' }) })).toEqual(['old', 'ai'])
    expect(filterByScope(query, entries, {})).toEqual(entries.slice(0, 2))
  })

  it('空查询和明确最近回顾按新到旧，普通检索仍最多 15 条，范围过滤本身不截断', () => {
    for (const keywords of [[], ['  '], ['最近', '记录'], ['最近记了什么'], ['跑步']]) {
      const query = { scope: null, keywords }
      const result = ids(query, rows)
      expect(result).toHaveLength(15)
      expect([result[0], result.at(-1)]).toEqual(['17', '3'])
      expect(filterByScope(query, rows, {})).toHaveLength(18)
    }
    expect(rows[0].id).toBe('0')
  })

  it('标题精确命中优先于标题包含、摘要和更新的原文，重复词不改变排名', () => {
    const entries = [
      note('recent', '昨天喝了桂花拿铁', { createdAt: new Date().toISOString() }),
      note('summary'), note('partial', '', { title: '桂花拿铁配方' }),
      note('exact', '', { title: '桂花拿铁', createdAt: '2020-01-01T00:00:00' }),
    ]
    const byId = { summary: ai('summary', { summary: '尝试桂花拿铁' }) }
    expect(ids({ scope: null, keywords: [' 桂花拿铁 ', '桂花拿铁'] }, entries, byId))
      .toEqual(['exact', 'partial', 'summary', 'recent'])
  })

  it('多词跨字段覆盖优先，保留短实体，匹配标签、人物、地点和媒体转写', () => {
    const entries = [
      note('title', '', { title: '工作安排' }), note('voice', '', {
        parts: [{ type: 'audio', ref: 'ref', durationSec: 1, transcript: '拜访小林' }],
        location: { lat: 0, lng: 0, label: '科技馆', address: '合肥市' },
      }), note('other', '无关'),
    ]
    const byId = {
      title: ai('title', { titleSuggestion: '野餐', tags: ['outdoors'], summary: '吃饭',
        facets: { person: ['小林'], place: '西湖', event: '团建', project: '项目乙', mood: '开心' } }),
    }
    const tags = [{ slug: 'outdoors', label: '户外', usageCount: 1, createdAt: noon }]
    for (const keyword of ['野餐', '户外', 'OUTDOORS', '西湖', '吃饭', '团建', '项目乙', '开心']) {
      expect(ids({ scope: null, keywords: [keyword] }, entries, byId, tags)).toEqual(['title'])
    }
    for (const keyword of ['科技馆', '合肥', '拜访']) {
      expect(ids({ scope: null, keywords: [keyword] }, entries, byId)).toEqual(['voice'])
    }
    expect(ids({ scope: null, keywords: ['小林', '合肥'] }, entries, byId)).toEqual(['voice', 'title'])
  })

  it('全半角和大小写兼容，英文短词不误中单词内部，中文短词不能跨 part 拼接', () => {
    const split = note('split', '', { parts: [{ type: 'text', content: '桂花' }, { type: 'text', content: '拿铁' }] })
    expect(ids({ scope: null, keywords: ['AI'] }, [note('x', 'paid'), note('y', '用ＡＩ记')])).toEqual(['y'])
    expect(ids({ scope: null, keywords: ['桂花拿铁'] }, [split, note('x', '桂花乌龙茶')])).toEqual([])
    expect(ids({ scope: null, keywords: ['C++'] }, [note('x', 'C++ 开发'), note('y', 'C 开发')])).toEqual(['x'])
  })

  it('连续中文优先于转写空白隔开的同一句，动作不使用放宽匹配', () => {
    const entries = [note('stt', '昨晚喝了桂花 拿铁'), note('literal', '桂花拿铁'), note('partial', '桂花味道')]
    const query = { scope: null, keywords: ['桂花拿铁'] }
    expect(ids(query, entries)).toEqual(['literal', 'stt'])
    expect(ids({ ...query, kind: 'action' }, entries)).toEqual(['literal'])
  })
})

describe('动作仅凭具体条目线索召回', () => {
  const entries = [note('broad', '最近这条记录是昨天的想法，项目工作笔记'), note('hit', '', { title: '桂花拿铁' })]
  const byId = { broad: ai('broad'), hit: ai('hit') }

  it.each(['deleteEntry', 'changeCategory', undefined] as const)('%s 不凭时间、类别、指代或泛词定位', op => {
    for (const hint of ['', '昨天的那条', '最近一条记录', '这条笔记', '想法', '项目', '记录', 'c1', '2026-07-15', '的',
      '昨天上午那条', '上周五', '昨天写的那条记录', '今天的记录', '最近那一条', '这一条', '删除', '改分类', '2026年7月15日',
      '我昨天记的那条', '昨天下午三点', '2026', '那篇笔记', '这一条记忆', '上一条', '上次', '标签', '最新一条']) {
      const query: ChatQuery = {
        kind: 'action', scope: day, categorySlugs: ['c1'], keywords: hint ? [hint] : [],
        action: { op, entryHint: hint },
      }
      expect(ids(query, [...entries, note('same', hint)], { ...byId, same: ai('same') }), hint).toEqual([])
    }
  })

  it('非 action 忽略残余操作字段，创建提醒不定位条目', () => {
    const query: ChatQuery = {
      scope: null, kind: 'action', keywords: ['桂花拿铁'],
      action: { op: 'createReminder', entryHint: '送咖啡' },
    }
    expect(ids(query, [...entries, note('x', '送咖啡和桂花拿铁')], byId)).toEqual([])
    expect(ids({ ...query, kind: 'recall' }, entries, byId)).toEqual(['hit'])
  })

  it('删除支持只给标题线索，去掉指代词后仍须完整命中，不接受相似片段', () => {
    const query: ChatQuery = {
      scope: null, kind: 'action', keywords: ['桂花', '那条'],
      action: { op: 'deleteEntry', entryHint: '「桂花拿铁」那条' },
    }
    expect(ids(query, [...entries, note('tea', '桂花乌龙茶')], byId)).toEqual(['hit'])
    expect(ids({ ...query, keywords: [] }, entries, byId)).toEqual(['hit'])
    expect(ids(query, [note('tea', '桂花乌龙茶')])).toEqual([])
    expect(ids({ ...query, scope: day, action: { op: 'deleteEntry', entryHint: '今天记录的桂花拿铁那条记忆' } }, entries, byId))
      .toEqual(['hit'])
  })

  it('改分类可由建议标题命中，分类目标本身不可充当线索', () => {
    const query: ChatQuery = {
      kind: 'action', scope: null, keywords: ['美食', '桂花拿铁'],
      action: { op: 'changeCategory', entryHint: '桂花拿铁那条', categoryLabel: '美食', categorySlug: 'food' },
    }
    const target = note('target', '美食清单')
    expect(ids(query, [target, note('x')], { x: ai('x', { titleSuggestion: '桂花拿铁试喝' }) })).toEqual(['x'])
    expect(ids({ ...query, keywords: ['美食'], action: { ...query.action!, entryHint: '美食' } }, [target])).toEqual([])
  })

  it('动作有多个具体词时不能只中一个，也不能跳出日期范围', () => {
    const query: ChatQuery = { kind: 'action', scope: day, keywords: ['小林', '报销'] }
    expect(ids(query, [note('first', '小林'), note('second', '报销'),
      note('outside', '小林报销', { createdAt: '2026-07-13T12:00:00' }), note('both', '小林的报销单')]))
      .toEqual(['both'])
  })
})

describe('引用原文窗口', () => {
  it('保留用户标题，空白时取 AI 建议，只有原文时仍兼容两参数调用', () => {
    const metadata = ai('a', { titleSuggestion: '建议标题' })
    expect(toCite(note('a', '', { title: ' 用户标题 ' }), metadata)).toMatchObject({ title: '用户标题' })
    expect(toCite(note('a', '', { title: '  ' }), metadata)).toMatchObject({ title: '建议标题' })
    expect(toCite(note('a', '内容'), undefined).textExcerpt).toBe('内容')
    expect(toCite(note('a', '', { parts: [
      { type: 'text', content: '一段' }, { type: 'audio', ref: 'a', durationSec: 2, transcript: '二段' },
    ] }), undefined).textExcerpt).toBe('一段\n二段')
  })

  it('长文后段的具体词优先于开头泛词，窗口是同一段转写里的连续原文，保留换行和前后文', () => {
    const transcript = '😀'.repeat(250) + '左边\nＡＩ助手在这里\n右边' + '🌙'.repeat(250)
    const entry = note('a', '', { parts: [
      { type: 'text', content: '记录'.repeat(300) },
      { type: 'video', ref: 'v', durationSec: 8, transcript },
    ] })
    const keywords = ['记录', 'ai助手']
    const cite = localRecall({ scope: null, keywords }, [entry], {}, [])[0]
    for (const { textExcerpt } of [cite, toCite(entry, undefined, keywords)]) {
      expect(textExcerpt).toContain('左边\nＡＩ助手在这里\n右边')
      expect(transcript).toContain(textExcerpt)
      expect(textExcerpt.length).toBeLessThanOrEqual(240)
      expect(textExcerpt).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
    }
  })

  it('命中末尾时向前补足上下文，不跨块、不插入省略号', () => {
    const text = '甲'.repeat(500) + '命中词'
    const entry = note('e', '', { parts: [
      { type: 'text', content: text }, { type: 'text', content: '下一段' },
    ] })
    expect(toCite(entry, undefined, ['命中词']).textExcerpt).toBe(text.slice(-240))
  })

  it('同一地点多次出现时优先引用多个关键词聚集的窗口', () => {
    const text = '上海的天气不错' + '甲'.repeat(500) + '上海的马拉松训练' + '乙'.repeat(500)
    const result = toCite(note('e', text), undefined, ['上海', '训练']).textExcerpt
    expect(result).toContain('上海的马拉松训练')
    expect(text).toContain(result)
  })

  it('长转写有额外空白时，截取仍保留原始字符', () => {
    const transcript = '嗯'.repeat(600) + '说到桂花  拿铁的配方'
    const entry = note('voice', '', { parts: [{ type: 'audio', ref: 'a', durationSec: 30, transcript }] })
    expect(toCite(entry, undefined, ['桂花拿铁']).textExcerpt).toContain('说到桂花  拿铁的配方')
  })

  it('多段均命中时优先原词连续出现的段落', () => {
    const entry = note('a', '', { parts: [
      { type: 'audio', ref: 'a', durationSec: 10, transcript: '今天喝了桂花 拿铁' },
      { type: 'text', content: '桂花拿铁的配方' },
    ] })
    expect(toCite(entry, undefined, ['桂花拿铁']).textExcerpt).toBe('桂花拿铁的配方')
  })
})

it('一般检索允许复合词中间的“的”，删除和改分类仍要求原词命中', () => {
  const entries = [note('a', '背景资料。'.repeat(80) + '海鸥计划的验收时间已改到周四。'), note('b', '海鸥计划审核通过')]
  const query = { keywords: ['海鸥计划验收'], scope: null }
  const found = localRecall(query, entries, {}, [])
  expect(found.map(c => c.id)).toEqual(['a'])
  expect(found[0].textExcerpt).toContain('周四')
  expect(ids({ ...query, kind: 'action' }, entries)).toEqual([])
})

it('图片详细描述可供搜索和追问，不冒充用户原文', () => {
  const entry = note('photo', '', { parts: [{ type: 'video', ref: 'photo.jpg', durationSec: 0 }] })
  const mediaDescription = { images: '左侧为红色方块，右侧为蓝色圆形。' }
  const [cite] = localRecall({ scope: null, keywords: ['蓝色圆形'] }, [entry],
    { photo: ai('photo', { summary: '一组几何图案', mediaDescription }) }, [])
  expect(cite.id).toBe('photo')
  expect(cite.mediaDescription).toEqual(mediaDescription)
  expect(cite.textExcerpt).toBe('')
})
