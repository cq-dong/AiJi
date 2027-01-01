// @vitest-environment jsdom
// 可放入 src/app/__tests__。模拟旧客户端已转私密、但当周聚合及 v2 缓存未清理的升级现场。
// 验证真正渲染的文字，避免只断言 store 过滤成功而漏掉 localStorage 回退。
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { useUiStore as store } from '@/app/store'
import { db } from '@/data/db'
import { scopeRange, shiftRef } from '@/domain/dateRange'
import type { Aggregate, Entry } from '@/domain/types'
import Summary from '@/ui/screens/summary'

vi.mock('@/app/di', async () => ({ di: { storage: (await import('@/adapters/dexieStorage')).dexieStorage } }))
vi.mock('@/app/recordingRecovery', () => ({ recoverInterruptedRecordings: vi.fn() }))
vi.mock('@/data/seed', async () => ({
  seedEntries: [], seedEntryAi: [], seedCategories: [], seedTags: [], seedAggregates: [], seedReminders: [],
  seedSettings: { ...(await import('@/data/defaultSettings')).seedSettings, language: 'zh' },
}))

it.each([
  { label: '仅残留旧聚合', cached: false },
  { label: '旧聚合和 v2 缓存均残留', cached: true },
])('升级后打开周摘要（$label），已转私密的正文必须不可见', async ({ cached }) => {
  const previousOwner = getCurrentOwner()
  const previousLang = getCurrentLang()
  const ownerId = 'audit-legacy-summary'
  const now = new Date()
  const date = now.toISOString()
  const earlier = shiftRef('week', now, -1)
  const range = scopeRange('week', now)
  const marker = '旧摘要私密片段-7253'
  const control = '仍可见的上周摘要-3821'
  const cacheKey = 'aiji:summary:v2:' + encodeURIComponent(ownerId) + ':week:' + range + ':L3'
  const entry: Entry = {
    id: 'hidden', ownerId, createdAt: date, updatedAt: date, privateAt: date, status: 'ready',
    parts: [{ type: 'text', content: marker }],
  }
  const visible: Entry = { ...entry, id: 'public', privateAt: undefined, parts: [{ type: 'text', content: '本周普通笔记' }] }
  const previous: Entry = { ...visible, id: 'previous', createdAt: earlier.toISOString() }
  const old: Aggregate = {
    id: 'old', ownerId, scope: { type: 'week', range }, summary: marker, entryIds: [entry.id, visible.id],
    modelUsed: 'fixture', createdAt: date, detailLevel: 3, stale: false,
  }
  const safe: Aggregate = {
    ...old, id: 'safe', summary: control, scope: { type: 'week', range: scopeRange('week', earlier) },
    entryIds: [previous.id], createdAt: earlier.toISOString(),
  }

  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('禁止网络请求')))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    setCurrentOwner(ownerId)
    store.setState({
      ...store.getInitialState(), online: false, archiveStaleMemories: async () => 0,
      recomputeAggregate: async () => {}, // 离线首屏，不能靠下一次模型回复覆盖旧内容
    }, true)
    await db.open()
    await db.entries.bulkPut([entry, visible, previous])
    await db.aggregates.bulkPut([old, safe])
    if (cached) {
      localStorage.setItem(cacheKey, JSON.stringify({ content: marker, generatedAt: date, entryCount: 2, detailLevel: 3 }))
    }
    await store.getState().hydrate()
    expect(store.getState().entries.map(e => e.id).sort()).toEqual(['previous', 'public'])
    expect(JSON.stringify(store.getState().aggregates)).not.toContain(marker)
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(Summary))))
    expect(host.textContent).toContain(control)
    expect(host.textContent).not.toContain(marker)
  } finally {
    await act(async () => root.unmount())
    localStorage.clear()
    setCurrentOwner(previousOwner)
    setCurrentLang(previousLang)
    store.setState(store.getInitialState(), true)
    await db.delete()
    expect.soft(fetch).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  }
})
