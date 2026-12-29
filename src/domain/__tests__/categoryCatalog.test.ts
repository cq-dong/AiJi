import { describe, expect, it } from 'vitest'
import type { Category } from '@/domain/types'
import {
  ALL_PRESET_CATEGORIES,
  CORE_PRESET_CATEGORIES,
  EXTENDED_PRESET_CATEGORIES,
  formatPresetCatalogForPrompt,
  resolveClassificationCategory,
} from '@/domain/categoryCatalog'

const now = '2026-12-29T12:00:00.000Z'

describe('categoryCatalog', () => {
  it('包含 18 个核心参考分类且显式覆盖灵感、思考与日常，另有 5 个扩展分类且 slug 唯一', () => {
    expect(CORE_PRESET_CATEGORIES).toHaveLength(18)
    expect(EXTENDED_PRESET_CATEGORIES).toHaveLength(5)
    const slugs = ALL_PRESET_CATEGORIES.map((item) => item.slug)
    expect(new Set(slugs).size).toBe(slugs.length)
    expect(slugs).toEqual(expect.arrayContaining(['idea', 'reflection', 'life', 'work', 'creation', 'reading']))
  })

  it('优先复用用户已有分类（含改名后的别名），不会创建重复分类', () => {
    const renamed: Category = {
      slug: 'creation',
      label: '我的画室',
      aliases: ['创作与表达', '插画'],
      usageCount: 3,
      createdAt: now,
    }
    expect(resolveClassificationCategory('creation', '创作与表达', [renamed], new Set(), 'zh', now)).toEqual({
      slug: 'creation',
    })
    expect(resolveClassificationCategory('illustration', '插画进展', [renamed], new Set(), 'zh', now)).toEqual({
      slug: 'creation',
    })
  })

  it('按需激活预定义参考分类，且支持中英文与近义词折叠', () => {
    const res = resolveClassificationCategory('work-plan', '工作安排', [], new Set(), 'zh', now)
    expect(res.slug).toBe('work')
    expect(res.toSave).toMatchObject({ slug: 'work', label: '工作事务' })

    const refl = resolveClassificationCategory('thoughts', '深度思考记录', [], new Set(), 'zh', now)
    expect(refl.slug).toBe('reflection')
    expect(refl.toSave?.label).toBe('思考与复盘')

    const daily = resolveClassificationCategory('daily', '日常', [], new Set(), 'en', now)
    expect(daily.slug).toBe('life')
    expect(daily.toSave?.label).toBe('Daily Life')
  })

  it('用户删除过的预设分类被屏蔽后，AI 不会再自动复活', () => {
    const suppressed = new Set(['investing'])
    expect(resolveClassificationCategory('investing', '投资与资产', [], suppressed, 'zh', now)).toEqual({
      slug: '',
    })
    const prompt = formatPresetCatalogForPrompt([], suppressed, 'zh')
    expect(prompt).not.toContain('- investing:')
    expect(prompt).toContain('- idea:')
    expect(prompt).toContain('- reflection:')
    expect(prompt).toContain('- life:')
  })

  it('拦截泛化黑洞词与纯模态词，同时保留真正独特主题的自由涌现', () => {
    for (const bad of ['其他', '待办', '语音', '截图', 'misc', 'todo']) {
      expect(resolveClassificationCategory(bad, bad, [], new Set(), 'zh', now)).toEqual({ slug: '' })
    }
    const custom = resolveClassificationCategory('guqin', '古琴习练', [], new Set(), 'zh', now)
    expect(custom.slug).toBe('guqin')
    expect(custom.toSave).toMatchObject({ slug: 'guqin', label: '古琴习练' })
  })
})
