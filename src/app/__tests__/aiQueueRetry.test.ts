// t3（2026-10-05 prd-trust-pack §④）：AI 失败队列自动补跑 + processing 尸体清扫。
// sweep——processing 尸体 → failed + processError + 落库；ready/failed 不动；无尸体零写零 set。
// retry——online 时 failed 条目逐个串行 processEntry(id, false)；autoRetried 会话级去重；
//         retrying 并发守卫；offline no-op。
// hydrate 集成——boot 链 sweep → retry：尸体转 failed 落库后被补跑一次。
//
// 模块级状态重置：store.ts 导出 __resetAiQueueRetryForTests（autoRetried/retrying 清零），
// beforeEach 必调——zustand store 是单例，会话级去重集合跨用例残留会污染后续断言。
import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { Entry, Settings } from '@/domain/types'

const mocks = vi.hoisted(() => ({
  saveEntry: vi.fn(),
  getEntry: vi.fn(),
  listEntries: vi.fn(),
  processEntry: vi.fn(),
  classify: vi.fn(),
}))

vi.mock('@/app/di', () => ({
  di: {
    storage: {
      noteTransaction: async (work: () => Promise<unknown>) => work(),
      purgeExpired: vi.fn().mockResolvedValue(0),
      getEntry: (id: string) => mocks.getEntry(id),
      listEntries: () => mocks.listEntries(),
      getSettings: vi.fn().mockResolvedValue({ language: 'zh' } as Settings),
      saveSettings: vi.fn().mockResolvedValue(undefined),
      listCategories: vi.fn().mockResolvedValue([]),
      listTags: vi.fn().mockResolvedValue([]),
      listAggregates: vi.fn().mockResolvedValue([]),
      listReminders: vi.fn().mockResolvedValue([]),
      listDrafts: vi.fn().mockResolvedValue([]),
      listTrashed: vi.fn().mockResolvedValue([]),
      listMemories: vi.fn().mockResolvedValue([]),
      listConversations: vi.fn().mockResolvedValue([]),
      getEntryAi: vi.fn().mockResolvedValue(undefined),
      saveEntryAi: vi.fn().mockResolvedValue(undefined),
      saveEntry: (e: Entry) => mocks.saveEntry(e),
      getAggregate: vi.fn().mockResolvedValue(undefined),
      saveAggregate: vi.fn().mockResolvedValue(undefined),
    },
    secrets: { get: vi.fn().mockResolvedValue(undefined) },
    stt: { transcribe: vi.fn().mockResolvedValue('') },
    llm: { classify: (id: string) => mocks.classify(id) },
    localNotifications: {
      schedule: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn().mockResolvedValue(undefined),
      notify: vi.fn(),
      requestPermission: vi.fn().mockResolvedValue(true),
    },
  },
}))

vi.mock('@/app/accountStore', () => ({
  useAccountStore: {
    getState: () => ({ account: null, session: null }),
  },
  // store.ts 模块加载时调用 registerStoreRehydrate 注册回调；mock 必须提供该导出。
  registerStoreRehydrate: () => {},
  registerQuotaReset: () => {},
}))

import { useUiStore, __resetAiQueueRetryForTests } from '@/app/store'

// fire-and-forget 链（sweep → retry → processEntry await 链）排空：宏任务边界保证微任务全清。
function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0))
}

function mkEntry(id: string, status: Entry['status'], over: Partial<Entry> = {}): Entry {
  return {
    id,
    createdAt: '2026-10-05T00:00:00.000Z',
    updatedAt: '2026-10-05T00:00:00.000Z',
    status,
    parts: [{ type: 'text', content: 'text-' + id }],
    ...over,
  }
}

// 真实 processEntry 备份——retry 相关用例会 setState 替换成 spy，beforeEach 必须还原，
// 否则单例 store 残留 spy 污染 sweep / hydrate 用例。
const realProcessEntry = useUiStore.getState().processEntry

beforeEach(() => {
  vi.clearAllMocks()
  __resetAiQueueRetryForTests()
  mocks.listEntries.mockResolvedValue([])
  mocks.getEntry.mockImplementation(async (id: string) => useUiStore.getState().entries.find(e => e.id === id))
  mocks.saveEntry.mockResolvedValue(undefined)
  mocks.processEntry.mockReset().mockResolvedValue(undefined)
  useUiStore.setState({
    entries: [],
    online: true,
    hydrated: true,
    processEntry: realProcessEntry,
  })
})

describe('sweepProcessingCorpses 尸体清扫', () => {
  it('processing 条目 → failed + processError + 落库 + 内存态更新；ready 条目不动', async () => {
    const corpse = mkEntry('c1', 'processing')
    const ready = mkEntry('r1', 'ready')
    useUiStore.setState({ entries: [corpse, ready] })

    await useUiStore.getState().sweepProcessingCorpses()

    expect(mocks.saveEntry).toHaveBeenCalledTimes(1)
    const saved = mocks.saveEntry.mock.calls[0][0] as Entry
    expect(saved.id).toBe('c1')
    expect(saved.status).toBe('failed')
    expect(saved.processError).toBe('应用中断，处理未完成，可重试')
    expect(saved.updatedAt).not.toBe(corpse.updatedAt)
    const entries = useUiStore.getState().entries
    expect(entries.find((e) => e.id === 'c1')).toMatchObject({
      status: 'failed',
      processError: '应用中断，处理未完成，可重试',
    })
    expect(entries.find((e) => e.id === 'r1')).toMatchObject({ status: 'ready' })
  })

  it('多条尸体全部清扫（按序落库）', async () => {
    useUiStore.setState({ entries: [mkEntry('c1', 'processing'), mkEntry('c2', 'processing')] })

    await useUiStore.getState().sweepProcessingCorpses()

    expect(mocks.saveEntry).toHaveBeenCalledTimes(2)
    expect(useUiStore.getState().entries.every((e) => e.status === 'failed')).toBe(true)
  })

  it('无尸体 → 零写零 set（saveEntry 不调、entries 引用不变）', async () => {
    const ready = mkEntry('r1', 'ready')
    const failed = mkEntry('f1', 'failed', { processError: 'x' })
    useUiStore.setState({ entries: [ready, failed] })
    const before = useUiStore.getState().entries

    await useUiStore.getState().sweepProcessingCorpses()

    expect(mocks.saveEntry).not.toHaveBeenCalled()
    expect(useUiStore.getState().entries).toBe(before)
  })
})

describe('retryFailedEntries 失败队列自动补跑', () => {
  it('online：failed 条目按序串行补跑（D11 禁并发），isFresh=false；ready/processing 跳过', async () => {
    const order: string[] = []
    let inFlight = 0
    let maxInFlight = 0
    mocks.processEntry.mockImplementation(async (id: string) => {
      order.push(id)
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await flush()
      inFlight--
    })
    useUiStore.setState({
      processEntry: mocks.processEntry as (id: string, isFresh?: boolean) => Promise<void>,
      entries: [
        mkEntry('f1', 'failed'),
        mkEntry('r1', 'ready'),
        mkEntry('f2', 'failed'),
        mkEntry('p1', 'processing'),
      ],
    })

    await useUiStore.getState().retryFailedEntries()

    expect(order).toEqual(['f1', 'f2'])
    expect(maxInFlight).toBe(1) // 串行证据：Promise.all 并发实现会冲到 2
    expect(mocks.processEntry.mock.calls[0]).toEqual(['f1', false])
    expect(mocks.processEntry.mock.calls[1]).toEqual(['f2', false])
  })

  it('autoRetried 会话级去重：同条目二次调用不再补跑；新 failed 条目仍会补跑', async () => {
    useUiStore.setState({
      processEntry: mocks.processEntry as (id: string, isFresh?: boolean) => Promise<void>,
      entries: [mkEntry('f1', 'failed')],
    })

    await useUiStore.getState().retryFailedEntries()
    await useUiStore.getState().retryFailedEntries()
    expect(mocks.processEntry).toHaveBeenCalledTimes(1)

    // 新出现的 failed 条目不受去重影响（f1 已在 set，只补 f2）
    useUiStore.setState({ entries: [mkEntry('f1', 'failed'), mkEntry('f2', 'failed')] })
    await useUiStore.getState().retryFailedEntries()
    expect(mocks.processEntry).toHaveBeenCalledTimes(2)
    expect(mocks.processEntry.mock.calls[1][0]).toBe('f2')
  })

  it('retrying 并发守卫：首轮未 resolve 时二次调用不重复进入', async () => {
    const gates: Array<() => void> = []
    mocks.processEntry.mockImplementation(
      () =>
        new Promise<void>((r) => {
          gates.push(r)
        }),
    )
    useUiStore.setState({
      processEntry: mocks.processEntry as (id: string, isFresh?: boolean) => Promise<void>,
      entries: [mkEntry('f1', 'failed'), mkEntry('f2', 'failed')],
    })

    const first = useUiStore.getState().retryFailedEntries()
    // 首轮同步进入 f1 的 await（processEntry 已被调一次）；二次调用应被守卫立即挡回
    expect(mocks.processEntry).toHaveBeenCalledTimes(1)
    await useUiStore.getState().retryFailedEntries()
    expect(mocks.processEntry).toHaveBeenCalledTimes(1) // f2 未被二次进入触发

    gates[0]!() // f1 完成 → 首轮继续 f2
    await flush()
    expect(mocks.processEntry).toHaveBeenCalledTimes(2)
    gates[1]!()
    await first
    expect(mocks.processEntry.mock.calls.map((c) => c[0])).toEqual(['f1', 'f2'])
  })

  it('offline → no-op：processEntry 零调用', async () => {
    useUiStore.setState({
      processEntry: mocks.processEntry as (id: string, isFresh?: boolean) => Promise<void>,
      entries: [mkEntry('f1', 'failed')],
      online: false,
    })

    await useUiStore.getState().retryFailedEntries()

    expect(mocks.processEntry).not.toHaveBeenCalled()
  })
})

describe('hydrate 集成：boot 链 sweep → retry', () => {
  it('processing 尸体 hydrate 后转 failed 落库，并被自动补跑一次（isFresh=false）', async () => {
    const corpse = mkEntry('c1', 'processing')
    mocks.listEntries.mockResolvedValue([corpse])
    useUiStore.setState({
      hydrated: false,
      entries: [],
      online: true,
      processEntry: mocks.processEntry as (id: string, isFresh?: boolean) => Promise<void>,
    })

    await useUiStore.getState().hydrate()
    await flush() // boot 链是 fire-and-forget：sweep 落库 → retry 补跑，等链排空

    // sweep：尸体 → failed + 落库
    expect(useUiStore.getState().entries.find((e) => e.id === 'c1')).toMatchObject({
      status: 'failed',
      processError: '应用中断，处理未完成，可重试',
    })
    expect(mocks.saveEntry).toHaveBeenCalledTimes(1)
    expect((mocks.saveEntry.mock.calls[0][0] as Entry).status).toBe('failed')
    // retry：补跑发生且 isFresh=false（防 boot 弹窗风暴）
    expect(mocks.processEntry).toHaveBeenCalledTimes(1)
    expect(mocks.processEntry.mock.calls[0]).toEqual(['c1', false])
  })

  it('offline boot：sweep 照跑（尸体转 failed），retry 不补跑', async () => {
    const corpse = mkEntry('c1', 'processing')
    mocks.listEntries.mockResolvedValue([corpse])
    useUiStore.setState({
      hydrated: false,
      entries: [],
      online: false,
      processEntry: mocks.processEntry as (id: string, isFresh?: boolean) => Promise<void>,
    })

    await useUiStore.getState().hydrate()
    await flush()

    expect(useUiStore.getState().entries.find((e) => e.id === 'c1')).toMatchObject({ status: 'failed' })
    expect(mocks.processEntry).not.toHaveBeenCalled()
  })

  it('正在执行 processEntry 的活跃条目在 rehydrate 期间不会被误判为尸体', async () => {
    const live = mkEntry('live-1', 'processing')
    mocks.getEntry.mockResolvedValue(live)
    mocks.listEntries.mockResolvedValue([live])
    let releaseClassify!: (ai: { id: string; entryId: string; version: number; category: string; tags: string[]; facets: Record<string, never>; modelUsed: string; createdAt: string }) => void
    mocks.classify.mockReturnValue(new Promise((resolve) => { releaseClassify = resolve }))

    useUiStore.setState({ entries: [live], online: true, hydrated: true })
    const job = useUiStore.getState().processEntry('live-1', true)
    await flush()

    await useUiStore.getState().rehydrate()
    await flush()

    expect(mocks.saveEntry).not.toHaveBeenCalled()
    expect(useUiStore.getState().entries.find((e) => e.id === 'live-1')?.status).toBe('processing')

    releaseClassify({
      id: 'ai-live',
      entryId: 'live-1',
      version: 1,
      category: 'idea',
      tags: [],
      facets: {},
      modelUsed: 'test',
      createdAt: '2026-10-05T00:00:01.000Z',
    })
    await job
    expect(useUiStore.getState().entries.find((e) => e.id === 'live-1')?.status).toBe('ready')
  })
})

it('收藏和项目整理不打断正在进行的分类，也不被分类覆盖', async () => {
  let current = mkEntry('live-curation', 'processing')
  mocks.getEntry.mockImplementation(async () => current)
  mocks.listEntries.mockImplementation(async () => [current])
  mocks.saveEntry.mockImplementation(async (entry: Entry) => { current = entry })
  let finish!: () => void
  mocks.classify.mockReturnValue(new Promise<void>(resolve => { finish = resolve }).then(() => ({
    id: 'result', entryId: current.id, version: 1, category: 'ideas', tags: [], facets: {},
    modelUsed: 'fixture', createdAt: new Date().toISOString(),
  })))
  useUiStore.setState({ entries: [current] })
  const job = realProcessEntry(current.id, true)
  await flush()
  expect(mocks.classify).toHaveBeenCalledOnce()
  await useUiStore.getState().setFavorite(current.id, true)
  await useUiStore.getState().editProject({ type: 'create', name: '新书', ids: [current.id] })
  finish()
  await job
  expect(current).toMatchObject({ status: 'ready', aiId: 'result', favoriteAt: expect.any(String), projects: ['新书'] })
})
