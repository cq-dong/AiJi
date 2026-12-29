import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCurrentLang, setCurrentLang } from '@/app/currentLang'
import { useAccountStore } from '@/app/accountStore'
import { useQuotaStore } from '@/app/quotaStore'
import type { Account } from '@/domain/account'
import type { Quota } from '@/domain/quota'
import { PlansSheet } from './PlansSheet'
import { QuotaSheet } from './QuotaSheet'

vi.mock('@/app/di', () => ({ di: { llm: {}, storage: {} } }))
;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const account: Account = {
  id: 'test', nickname: 'Test', type: 'network', plan: 'free', createdAt: '2026-01-01T00:00:00Z',
}
const quota: Quota = {
  llmUsed: 4, llmLimit: 20, sttUsedSec: 0, sttLimitSec: 120, aggUsed: 5, aggLimit: 5,
  resetAt: '2030-01-01T16:00:00Z',
}
const upgradePlan = vi.fn<(id: string) => Promise<void>>()
const redeemCode = vi.fn<(code: string) => Promise<void>>()
const refresh = vi.fn<() => Promise<void>>()
const onClose = vi.fn()
const lang = getCurrentLang()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.resetAllMocks()
  setCurrentLang('zh')
  useAccountStore.setState({ account, upgradePlan, redeemCode })
  useQuotaStore.setState({ quota, refresh })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  useAccountStore.setState(useAccountStore.getInitialState(), true)
  useQuotaStore.setState(useQuotaStore.getInitialState(), true)
  setCurrentLang(lang)
})

async function mount(Component: typeof QuotaSheet, open = true) {
  await act(async () => root.render(<Component open={open} onClose={onClose} />))
}

async function typeCode(value: string) {
  const input = container.querySelector('input')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return input
}

describe('QuotaSheet', () => {
  it('未加载时不猜测任何额度，快照到达后显示用量、单位和重置时间', async () => {
    useQuotaStore.setState({ quota: null })
    await mount(QuotaSheet)
    expect(container.textContent).toContain('加载中')
    expect(container.querySelector('[role="meter"]')).toBeNull()
    await act(async () => useQuotaStore.setState({ quota }))
    const meters = Array.from(container.querySelectorAll<HTMLElement>('[role="meter"]'))
    expect(meters.map((m) => m.querySelector('div')?.style.width)).toEqual(['20%', '0%', '100%'])
    expect(meters[1].getAttribute('aria-valuetext')).toContain('0 / 120 秒')
    expect(meters[2].getAttribute('aria-valuetext')).toContain('已用完')
    expect(container.querySelector('time')?.dateTime).toBe(quota.resetAt)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('加载结束仍无快照时显示缺省态，不自行重试', async () => {
    useQuotaStore.setState({ quota: null, hydrated: true })
    await mount(QuotaSheet)
    expect(container.querySelector('[role="status"]')?.textContent).toBe('暂无数据')
    expect(refresh).not.toHaveBeenCalled()
  })

  it('区分不限量、零额度和超额，仅对有效上限绘图，保留实际用量', async () => {
    useQuotaStore.setState({ quota: { ...quota, llmLimit: -1, sttLimitSec: 0, aggUsed: 9 } })
    await mount(QuotaSheet)
    expect(container.textContent).toContain('不限量4 / ∞ 次')
    expect(container.textContent).toContain('无额度0 / 0 秒')
    const meter = container.querySelector('[role="meter"]')!
    expect(container.querySelectorAll('[role="meter"]')).toHaveLength(1)
    expect(meter.getAttribute('aria-valuenow')).toBe('5')
    expect(meter.getAttribute('aria-valuemax')).toBe('5')
    expect(meter.getAttribute('aria-valuetext')).toBe('已超额 9 / 5 次')
    expect(meter.querySelector('div')?.style.width).toBe('100%')
  })

  it('全部无限时显示英文用量与单位，不画百分比', async () => {
    setCurrentLang('en')
    useQuotaStore.setState({ quota: { ...quota, llmLimit: -1, sttLimitSec: -1, aggLimit: -1 } })
    await mount(QuotaSheet)
    expect(container.textContent?.match(/Unlimited/g)).toHaveLength(3)
    expect(container.textContent).toContain('0 / ∞ s')
    expect(container.textContent).toContain('4 / ∞ calls')
    expect(container.querySelector('[role="meter"]')).toBeNull()
  })

  it('给异常用量、上限和时间留出缺省态，不输出非法数字或日期', async () => {
    setCurrentLang('en')
    useQuotaStore.setState({ quota: { ...quota, llmUsed: -1, sttLimitSec: Infinity, aggUsed: NaN, resetAt: 'bad' } })
    await mount(QuotaSheet)
    expect(container.textContent).toContain('Unavailable')
    expect(container.textContent).not.toMatch(/NaN|Infinity|Invalid Date|∞|-1|settings\./)
    expect(container.querySelector('time, [role="meter"]')).toBeNull()
  })
})

describe('PlansSheet', () => {
  it('关闭时不挂载，保留三档全部原权益和两个升级入口，试用无限量不改变当前方案', async () => {
    useQuotaStore.setState({ quota: { ...quota, llmLimit: -1, sttLimitSec: -1, aggLimit: -1 } })
    await mount(PlansSheet, false)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    await mount(PlansSheet)
    expect(container.querySelector('[aria-current] h3')?.textContent).toBe('当前：免费')
    expect(Array.from(container.querySelectorAll('li'), (li) => li.textContent)).toEqual([
      '每日 20 次 LLM', '每日 120 秒 STT', '内置 Key', '图片理解',
      '每日 300 次 LLM', '每日 30 分钟 STT', '图片/视频理解',
      'LLM 无限', 'STT 无限', '所有付费功能',
    ])
    expect(container.querySelectorAll('section button')).toHaveLength(2)
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(onClose).toHaveBeenCalledOnce()
    expect(upgradePlan).not.toHaveBeenCalled()
    expect(redeemCode).not.toHaveBeenCalled()
  })

  it('选择方案后可以取消，不能误提交', async () => {
    await mount(PlansSheet)
    await act(async () => container.querySelector<HTMLButtonElement>('section button')!.click())
    expect(container.textContent).toContain('原方案的剩余天数不会叠加')
    await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '取消')!.click())
    expect(container.textContent).toContain('权益方案')
    expect(upgradePlan).not.toHaveBeenCalled()
  })

  it.each(['monthly', 'yearly'])('升级 %s 传递原方案 id，成功后刷新一次', async (id) => {
    upgradePlan.mockImplementation(async (paidPlanId) => {
      useAccountStore.setState({ account: { ...account, plan: 'paid', paidPlanId } })
    })
    await mount(PlansSheet)
    const buttons = container.querySelectorAll<HTMLButtonElement>('section button')
    await act(async () => buttons[id === 'monthly' ? 0 : 1].click())
    expect(upgradePlan).not.toHaveBeenCalled()
    await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '确认变更')!.click())
    expect(upgradePlan).toHaveBeenCalledWith(id)
    expect(refresh).toHaveBeenCalledOnce()
    expect(container.querySelector('[aria-current] h3')?.textContent).toBe(
      id === 'monthly' ? '当前：月度会员' : '当前：年度会员',
    )
    expect(container.querySelector('[role="status"]')?.textContent).toContain('方案已更新')
  })

  it('英文兑换会去空白、转大写，等待期间禁止重复提交，成功取更新后的方案和日期', async () => {
    setCurrentLang('en')
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    redeemCode.mockImplementation(async () => {
      await pending
      useAccountStore.setState({ account: {
        ...account, plan: 'paid', paidPlanId: 'yearly', paidExpiresAt: '2099-03-02T00:00:00Z',
      } })
    })
    await mount(PlansSheet)
    const submit = container.querySelector<HTMLButtonElement>('form button')!
    expect(submit.textContent).toBe('Redeem')
    await typeCode('  ')
    expect(submit.disabled).toBe(true)
    const input = await typeCode('  test-only  ')
    expect(input.labels?.[0].textContent).toBe('Enter redemption code')
    await act(async () => submit.click())
    expect(redeemCode).toHaveBeenCalledWith('TEST-ONLY')
    expect(submit.disabled).toBe(true)
    expect(container.querySelector('section button:enabled')).toBeNull()
    await act(async () => submit.click())
    expect(redeemCode).toHaveBeenCalledOnce()
    expect(refresh).not.toHaveBeenCalled()
    await act(async () => finish())
    expect(refresh).toHaveBeenCalledOnce()
    expect(input.value).toBe('')
    expect(container.querySelector('form [role="status"]')?.textContent).toBe('Yearly plan activated until 2099-03-02')
    expect(container.querySelector('[aria-current] h3')?.textContent).toBe('Current: Yearly plan')
    expect(container.querySelector('[aria-current] time')?.textContent).toBe('2099-03-02')
  })

  it('到期日异常时仍标记已知方案，兑换结果不拼接无效日期', async () => {
    useAccountStore.setState({ account: { ...account, plan: 'paid', paidPlanId: 'monthly', paidExpiresAt: 'bad' } })
    await mount(PlansSheet)
    expect(container.querySelector('[aria-current] h3')?.textContent).toBe('当前：月度会员')
    expect(container.querySelector('time')).toBeNull()
    await typeCode('test')
    await act(async () => container.querySelector<HTMLFormElement>('form')!.requestSubmit())
    expect(container.querySelector('form [role="status"]')?.textContent).toBe('兑换成功')
  })

  it('失败时保留输入，可重新操作，错误就近显示且不刷新额度', async () => {
    redeemCode.mockRejectedValue(new Error('network'))
    upgradePlan.mockRejectedValue(new Error('network'))
    await mount(PlansSheet)
    const input = await typeCode('invalid')
    const submit = container.querySelector<HTMLButtonElement>('form button')!
    await act(async () => submit.click())
    expect(input.value).toBe('INVALID')
    expect(submit.disabled).toBe(false)
    expect(container.querySelector('form [role="alert"]')?.textContent).toContain('网络不可用')
    expect(input.getAttribute('aria-describedby')).toBe(container.querySelector('form [role="alert"]')?.id)
    await act(async () => container.querySelector<HTMLButtonElement>('section button')!.click())
    expect(upgradePlan).not.toHaveBeenCalled()
    await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === '确认变更')!.click())
    expect(container.querySelector('form [role="alert"]')).toBeNull()
    expect(container.querySelector('section [role="alert"]')?.textContent).toContain('网络不可用')
    expect(refresh).not.toHaveBeenCalled()
  })
})
