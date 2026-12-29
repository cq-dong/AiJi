import { afterEach, describe, expect, it } from 'vitest'
import { buildIntentPrompt, parseIntentJson } from '@/adapters/llmShared'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { localRecall } from '@/ui/screens/chat/helpers'

const originalLang = getCurrentLang()
afterEach(() => setCurrentLang(originalLang))

const now = '2026-07-17T10:30:00+08:00'
function parse(action: unknown, fields: Record<string, unknown> = {}) {
  return parseIntentJson(JSON.stringify({ kind: 'action', scope: null, keywords: [], action, ...fields }))
}

describe('笔记操作的字段边界', () => {
  it.each([
    { entryHint: '桂花拿铁那条', categoryLabel: '饮品' },
    { op: 'changeCategory', entryHint: '桂花拿铁那条', categorySlug: 'drinks' },
    { op: 'deleteEntry', entryHint: '桂花拿铁那条' },
    { op: 'renameEntry', entryHint: '桂花拿铁那条', text: '秋天的第一杯' },
    { op: 'appendText', entryHint: '桂花拿铁那条', text: '\n少糖  多冰。' },
    { op: 'replaceText', entryHint: '桂花拿铁那条', oldText: ' 12.5 元\n', text: ' 13 元\n' },
  ])('保留原始内容 $op', action => {
    expect(parse(action).action).toEqual(action)
  })

  it('只传本次操作的字段，模型不能指定 ID、候选或确认状态', () => {
    const action = { op: 'appendText', entryHint: '展览', text: '下午三点' }
    expect(parse({ ...action, entryId: 'other', status: 'done', candidates: ['other'],
      oldText: '旧', categoryLabel: '新', dueAt: now }).action).toEqual(action)
  })

  it.each(['unknown', 'deleteAll', '', null, 1, true, {}])('显式非法 op %j 不能回退到改分类', op => {
    const q = parse({ op, entryHint: '展览', categoryLabel: '出行' })
    expect(q.kind).toBe('action')
    expect(q.action).toBeUndefined()
  })

  it.each([
    { entryHint: '展览', categoryLabel: '  ' },
    { entryHint: '展览', text: 'new', categoryLabel: '出行' },
    { op: 'changeCategory', entryHint: '展览', categorySlug: 2 },
    { op: 'deleteEntry', entryHint: '  ' },
    { op: 'deleteEntry', entryHint: '展览', oldText: '只删除这一句' },
    { op: 'createReminder', reminderLabel: ' ' },
    { op: 'renameEntry', entryHint: '展览', text: '\t' },
    { op: 'appendText', entryHint: '展览', text: ['新'] },
    { op: 'appendText', text: '补充' },
    { op: 'replaceText', entryHint: '展览', oldText: '北门' },
    { op: 'replaceText', entryHint: '展览', text: '南门' },
    { op: 'replaceText', entryHint: '展览', oldText: '  ', text: '南门' },
    { op: 'replaceText', entryHint: '展览', oldText: '南门', text: '南门' },
  ])('缺少定位依据或明确变更时不生成动作 %j', action => {
    expect(parse(action).action).toBeUndefined()
  })

  it('提醒沿用旧主题，缺时间不补时间，独立提醒无需笔记定位', () => {
    const legacy = { op: 'createReminder', entryHint: '交稿' }
    expect(parse(legacy).action).toEqual(legacy)
    const reminder = { op: 'createReminder', reminderLabel: '交稿', dueAt: now }
    expect(parse(reminder).action).toEqual({ ...reminder, entryHint: '' })
  })

  it.each([{ kind: 'recall' }, { kind: 'search' }, { kind: 'weather' },
    { mode: 'conversation' }, { mode: 'analysis' }, { clarification: '你想改哪条？' }])(
    '咨询、检索、追问里的 action 不可执行 %j', fields => {
      expect(parse({ op: 'deleteEntry', entryHint: '展览' }, fields).action).toBeUndefined()
    })

  it('不能从引文、示例或列表中提取操作，完整 JSON 代码块仍可用', () => {
    const action = { op: 'deleteEntry', entryHint: '展览' }
    const json = JSON.stringify({ kind: 'action', action })
    const fenced = '```json\n' + json + '\n```'
    expect(parseIntentJson(fenced).action).toEqual(action)
    for (const raw of [`“${json}”`, `[${json}]`, `Example: ${fenced}`]) {
      const q = parseIntentJson(raw)
      expect(q.kind).not.toBe('action')
      expect(q.action).toBeUndefined()
    }
  })

  it('保存用户要求追加的代码块，不把正文中的围栏当成模型的 JSON 外壳', () => {
    const action = { op: 'appendText', entryHint: '格式示例', text: '```json\n{"a":1}\n```' }
    expect(parse(action).action).toEqual(action)
  })
})

describe('定位线索与变更内容分离', () => {
  it.each([
    { op: 'changeCategory', entryHint: '周末展览那条', categorySlug: 'trips', categoryLabel: '出行' },
    { op: 'renameEntry', entryHint: '周末展览那条', text: '版画展' },
    { op: 'appendText', entryHint: '周末展览那条', text: '南门集合' },
    { op: 'replaceText', entryHint: '周末展览那条', oldText: '北门', text: '南门' },
  ])('仅保留定位原记录的词 $op', action => {
    const q = parse(action, { keywords: ['展览', '出行', 'trips', '版画展', '北门', '南门', '集合'],
      categorySlugs: ['trips'] })
    expect(q.action).toEqual(action)
    expect(q.keywords).toEqual(['展览'])
    expect(q.categorySlugs).toBeUndefined()
  })

  it.each([
    { op: 'changeCategory', entryHint: '把展览归到出行', categoryLabel: '出行' },
    { op: 'renameEntry', entryHint: '展览标题改成版画展', text: '版画展' },
    { op: 'appendText', entryHint: 'append Bring tickets to the museum note', text: 'Bring tickets' },
    { op: 'replaceText', entryHint: 'West Gate', oldText: 'North Gate', text: 'West Gate' },
  ])('不能用目标值或整段指令猜笔记 $op', action => {
    expect(parse(action).action).toBeUndefined()
  })

  it('改短标题允许新旧名称重叠，检索需要命中原线索', () => {
    const q = parse({ op: 'renameEntry', entryHint: 'Museum tickets', text: 'Museum' },
      { keywords: ['Museum', 'tickets'] })
    expect(q.action?.text).toBe('Museum')
    expect(q.keywords).toEqual(['tickets'])
    const hits = localRecall(q, ['Museum', 'Museum tickets'].map(content => ({
      id: content, createdAt: now, updatedAt: now, status: 'ready', parts: [{ type: 'text', content }],
    })), {}, [])
    expect(hits.map(hit => hit.id)).toEqual(['Museum tickets'])
  })

  it.each(['它', '刚才那条', '刚才提到的那条', '第二条', '第 2 条', 'it', 'that note', 'the second one', 'the second result'])(
    '保留字面指代「%s」，不推测上次引用', entryHint => {
      const action = { op: 'renameEntry', entryHint, text: '出行' }
      const q = parse(action, { followUp: false, keywords: [entryHint, '动物园'], standalone: '动物园',
        scope: { type: 'day', range: '2026-07-16' } })
      expect(q.action).toEqual(action)
      expect(q.followUp).toBe(true)
      expect(q.keywords).toEqual([])
      expect(q.standalone).toBeUndefined()
      expect(q.scope).toBeNull()
    })

  it('带名字的“那条”仍按具体线索查找', () => {
    const scope = { type: 'day', range: '2026-07-16' }
    const q = parse({ op: 'deleteEntry', entryHint: '第二条街那条' }, { scope, keywords: ['第二条街'] })
    expect(q.followUp).not.toBe(true)
    expect(q.scope).toEqual(scope)
    expect(q.keywords).toEqual(['第二条街'])
  })

  it('普通追问保留前文实体、独立检索句及筛选', () => {
    const recall = { mode: 'lookup', followUp: true, standalone: '版画展几点集合？', keywords: ['版画展', '时间'],
      scope: { type: 'month', range: '2026-07' }, categorySlugs: ['trips'] }
    expect(parseIntentJson(JSON.stringify({ ...recall, kind: 'recall' }))).toMatchObject(recall)
  })
})

describe('双语意图提示', () => {
  it.each(['zh', 'en'] as const)('%s 的六种示例都可以解析，并明确拒绝暗示性操作', lang => {
    setCurrentLang(lang)
    const [system, user] = buildIntentPrompt('test', now)
    const examples = system.content.split('\n').filter(line => line.includes(' → {'))
      .map(line => parseIntentJson(line.split(' → ')[1]))
    const actions = examples.filter(q => q.kind === 'action')
    expect([...new Set(actions.map(q => q.action?.op))].sort()).toEqual([
      'appendText', 'changeCategory', 'createReminder', 'deleteEntry', 'renameEntry', 'replaceText',
    ])
    expect(examples.some(q => q.clarification && !q.action)).toBe(true)
    expect(actions.some(q => q.followUp && q.keywords.length === 0)).toBe(true)
    for (const needle of lang === 'zh'
      ? ['归到', '改成', '咨询', '否定', '引文', '刚才那条', '第二条', '精确', '不编造']
      : ['negation', 'quoted', 'the second one', 'exact', 'never invent']) {
      expect(system.content.toLowerCase()).toContain(needle)
    }
    expect(user.content).toBe(`问句：test\n当前时间：${now}\n输出 JSON。`)
  })

  it('上下文仍只携带提供的摘要和最近六条消息，用户原句与分类独立', () => {
    const history = Array.from({ length: 7 }, (_, i) => ({ role: 'user' as const, content: `history-${i}` }))
    const [, user] = buildIntentPrompt('把它放到出行', now, [{ slug: 'trip', label: '出行' }],
      { history, summary: '上次聊到展览' })
    expect(user.content).toContain(JSON.stringify({ priorSummary: '上次聊到展览', recentDialogue: history.slice(-6) }))
    expect(user.content).toContain(`问句：把它放到出行\n当前时间：${now}\n现有类别：trip:出行`)
  })
})
