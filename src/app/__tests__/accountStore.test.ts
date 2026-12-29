import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { Account, AuthSession } from '@/domain/account'

// Mock di.auth / di.plan / di.storage；localAccount / localSession 走真实 localStorage（jsdom）。
const mocks = vi.hoisted(() => ({
  authLogin: vi.fn(),
  authRegister: vi.fn(),
  authRefresh: vi.fn(),
  authLogout: vi.fn(),
  authChangePassword: vi.fn(),
  authDeleteAccount: vi.fn(),
  planUpgrade: vi.fn(),
  planRedeem: vi.fn(),
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  adoptLocal: vi.fn(),
  storeRehydrate: vi.fn(),
  storeHydrated: false,
  quotaReset: vi.fn(),
}))

vi.mock('@/app/di', () => ({
  di: {
    auth: {
      login: (...a: unknown[]) => mocks.authLogin(...a),
      register: (...a: unknown[]) => mocks.authRegister(...a),
      refresh: () => mocks.authRefresh(),
      logout: () => mocks.authLogout(),
      changePassword: (...a: unknown[]) => mocks.authChangePassword(...a),
      deleteAccount: (...a: unknown[]) => mocks.authDeleteAccount(...a),
    },
    plan: {
      upgrade: (...a: unknown[]) => mocks.planUpgrade(...a),
      redeem: (...a: unknown[]) => mocks.planRedeem(...a),
    },
    storage: {
      getSettings: () => mocks.getSettings(),
      saveSettings: (...a: unknown[]) => mocks.saveSettings(...a),
      adoptLocal: (...a: unknown[]) => mocks.adoptLocal(...a),
    },
  },
}))

import { useAccountStore, registerStoreRehydrate, registerQuotaReset } from '@/app/accountStore'
import { SessionExpiredError } from '@/ports'
import { localAccount } from '@/adapters/localAccount'
import { localSession } from '@/app/session'
import { getCurrentOwner } from '@/app/currentOwner'

// 注册 rehydrate 回调（模拟 store.ts 模块加载时的注册）。回调含 `if (hydrated)` 守卫——
// storeHydrated=false 时跳过（模拟 boot 期 store 未 hydrated），=true 时调 rehydrate。
// login/logout/registerGuest 测试设 storeHydrated=true 断言 rehydrate 被调；
// hydrate（post-adopt）测试保持 storeHydrated=false 断言 rehydrate 不被调。
registerStoreRehydrate(async () => {
  if (mocks.storeHydrated) await mocks.storeRehydrate()
})

// 注册 quotaReset 回调（模拟 quotaStore.ts 模块加载时的注册）。accountStore 在
// postNetworkLogin（login/register/bindNetwork）与 logout 调用——清旧账号配额快照。
// 无 hydrated 守卫（quota reset 总是执行：reset 内存态 + refresh 拉新配额；logout 时
// refresh 无 session 静默失败 → quota 保持 null → UI skeleton，正确）。
registerQuotaReset(async () => {
  await mocks.quotaReset()
})

const networkAccount: Account = {
  id: 'net-1',
  type: 'network',
  nickname: 'alice',
  email: 'a@b.com',
  plan: 'free',
  createdAt: '2026-01-01T00:00:00.000Z',
}

const sess: AuthSession = { jwt: 'j', refreshToken: 'r', expiresAt: '2099-01-01T00:00:00.000Z' }

beforeEach(() => {
  localStorage.clear()
  mocks.authLogin.mockReset()
  mocks.authRegister.mockReset()
  mocks.authRefresh.mockReset()
  mocks.authLogout.mockReset()
  mocks.authChangePassword.mockReset()
  mocks.authDeleteAccount.mockReset()
  mocks.planUpgrade.mockReset()
  mocks.planRedeem.mockReset()
  mocks.getSettings.mockReset()
  mocks.saveSettings.mockReset()
  mocks.adoptLocal.mockReset()
  mocks.adoptLocal.mockResolvedValue(undefined)
  mocks.storeRehydrate.mockReset()
  mocks.storeRehydrate.mockResolvedValue(undefined)
  mocks.storeHydrated = false
  mocks.quotaReset.mockReset()
  mocks.quotaReset.mockResolvedValue(undefined)
  useAccountStore.setState({ account: null, session: null, sessionStale: false, sessionExpired: false, hydrated: false })
})

afterEach(() => vi.restoreAllMocks())

describe('identity operation boundaries', () => {
  it('does not switch identities when login cannot persist atomically', async () => {
    localAccount.set(networkAccount)
    localSession.set(sess)
    useAccountStore.getState().hydrate()
    const next = { ...networkAccount, id: 'net-2' }
    mocks.authLogin.mockResolvedValue({ account: next, session: { ...sess, jwt: 'j2', refreshToken: 'r2' } })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    await expect(useAccountStore.getState().login('b@b.com', 'password1')).rejects.toThrow()
    expect(getCurrentOwner()).toBe(networkAccount.id)
    expect(useAccountStore.getState().account?.id).toBe(networkAccount.id)
    expect(localSession.get()?.jwt).toBe(sess.jwt)
    expect(mocks.adoptLocal).not.toHaveBeenCalledWith(next.id)
  })

  it('ignores a boot refresh that finishes after another account logs in', async () => {
    let finish!: (value: AuthSession) => void
    mocks.authRefresh.mockImplementation(() => new Promise<AuthSession>((resolve) => { finish = resolve }))
    localAccount.set(networkAccount)
    localSession.set(sess)
    useAccountStore.getState().hydrate()
    const nextSession = { ...sess, jwt: 'j2', refreshToken: 'r2' }
    mocks.authLogin.mockResolvedValue({ account: { ...networkAccount, id: 'net-2' }, session: nextSession })
    await useAccountStore.getState().login('b@b.com', 'password1')
    finish({ ...sess, jwt: 'old-late', refreshToken: 'old-late' })
    await Promise.resolve()
    expect(localSession.get()).toEqual(nextSession)
    expect(useAccountStore.getState().session).toEqual(nextSession)
  })

  it('does not apply a late upgrade result to a newly logged-in account', async () => {
    let finish!: (value: unknown) => void
    mocks.planUpgrade.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    mocks.authLogin.mockResolvedValue({ account: networkAccount, session: sess })
    await useAccountStore.getState().login('a@b.com', 'password1')
    const pending = useAccountStore.getState().upgradePlan('monthly').catch((error: unknown) => error)
    const next = { ...networkAccount, id: 'net-2' }
    mocks.authLogin.mockResolvedValue({ account: next, session: { ...sess, jwt: 'j2', refreshToken: 'r2' } })
    await useAccountStore.getState().login('b@b.com', 'password1')
    finish({ account: { ...networkAccount, plan: 'paid' } })
    await pending
    expect(useAccountStore.getState().account).toEqual(next)
    expect(localAccount.get()).toEqual(next)
  })
})

describe('accountStore — register', () => {
  it('register(email,pw) → account.type=network + session.jwt 非空 + localSession 有值', async () => {
    mocks.authRegister.mockResolvedValue({ account: networkAccount, session: sess })
    await useAccountStore.getState().register('a@b.com', 'password1')
    const s = useAccountStore.getState()
    expect(s.account?.type).toBe('network')
    expect(s.session?.jwt).toBeTruthy()
    expect(localSession.get()).not.toBeNull()
    expect(s.sessionStale).toBe(false)
  })
})

describe('accountStore — login', () => {
  it('login AUTH_401 抛错 → account 不变', async () => {
    mocks.authLogin.mockRejectedValue(new Error('AUTH_401:邮箱或密码错误'))
    await expect(useAccountStore.getState().login('a@b.com', 'wrong')).rejects.toThrow('AUTH_401')
    const s = useAccountStore.getState()
    expect(s.account).toBeNull()
    expect(s.session).toBeNull()
  })

  it('login 成功 → keySource 写 builtin + 触发 store rehydrate', async () => {
    mocks.authLogin.mockResolvedValue({ account: networkAccount, session: sess })
    mocks.getSettings.mockResolvedValue({ keySource: 'byok' })
    mocks.saveSettings.mockResolvedValue(undefined)
    mocks.storeHydrated = true // login 在 boot 完成后发生，store 已 hydrated
    await useAccountStore.getState().login('a@b.com', 'password1')
    // keySource 被写 builtin
    await vi.waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ keySource: 'builtin' })))
    // store rehydrate 被触发（清旧 owner 快照）
    await vi.waitFor(() => expect(mocks.storeRehydrate).toHaveBeenCalledOnce())
    // quota reset 被触发（清旧账号配额快照，拉新账号配额）
    await vi.waitFor(() => expect(mocks.quotaReset).toHaveBeenCalledOnce())
  })
})

describe('accountStore — registerGuest', () => {
  it('从「登录已过期」引导切游客 → 复位 sessionExpired/sessionStale', () => {
    useAccountStore.setState({ sessionExpired: true, sessionStale: true })

    useAccountStore.getState().registerGuest('Nick')

    const s = useAccountStore.getState()
    expect(s.account?.type).toBe('guest')
    expect(s.sessionExpired).toBe(false)
    expect(s.sessionStale).toBe(false)
  })
})

describe('accountStore — bindNetwork', () => {
  it('registerGuest → bindNetwork → account.id 用服务器 id + type=network + plan=free + nickname 保留', async () => {
    useAccountStore.getState().registerGuest('MyNick')
    mocks.authRegister.mockResolvedValue({
      // owner key 必须是服务器 account.id——否则 logout 后 login（服务器 id）看不到收养数据
      account: { ...networkAccount, id: 'server-id' },
      session: sess,
    })
    await useAccountStore.getState().bindNetwork('a@b.com', 'password1')
    const s = useAccountStore.getState()
    expect(s.account?.id).toBe('server-id')
    expect(s.account?.type).toBe('network')
    expect(s.account?.plan).toBe('free')
    expect(s.account?.nickname).toBe('MyNick')
    expect(s.session?.jwt).toBe('j')
    expect(localSession.get()).not.toBeNull()
  })

  it('bindNetwork AUTH_409 抛错 → account 仍 guest（不变）', async () => {
    const guest = useAccountStore.getState().registerGuest('MyNick')
    mocks.authRegister.mockRejectedValue(new Error('AUTH_409:该邮箱已注册'))
    await expect(useAccountStore.getState().bindNetwork('a@b.com', 'password1')).rejects.toThrow('AUTH_409')
    const s = useAccountStore.getState()
    expect(s.account?.type).toBe('guest')
    expect(s.account?.id).toBe(guest.id)
    expect(s.session).toBeNull()
  })
})

describe('accountStore — upgradePlan', () => {
  it("upgradePlan('monthly') → account.plan=paid + paidPlanId=monthly + paidExpiresAt 未来", async () => {
    useAccountStore.setState({ account: { ...networkAccount, id: 'u1' } })
    const future = new Date(Date.now() + 30 * 86400_000).toISOString()
    mocks.planUpgrade.mockResolvedValue({
      orderId: 'o',
      paidPlanId: 'monthly',
      paidExpiresAt: future,
      payUrl: undefined,
    })
    await useAccountStore.getState().upgradePlan('monthly')
    const s = useAccountStore.getState()
    expect(s.account?.plan).toBe('paid')
    expect(s.account?.paidPlanId).toBe('monthly')
    expect(s.account?.paidExpiresAt).toBeTruthy()
    expect(new Date(s.account!.paidExpiresAt!).getTime()).toBeGreaterThan(Date.now())
  })
})

describe('accountStore — logout', () => {
  it('logout → account/session null + saveSettings 被调且 keySource=byok + 触发 rehydrate', async () => {
    useAccountStore.setState({ account: networkAccount, session: sess })
    mocks.getSettings.mockResolvedValue({ keySource: 'builtin' })
    mocks.saveSettings.mockResolvedValue(undefined)
    mocks.storeHydrated = true // logout 在 boot 完成后发生，store 已 hydrated
    useAccountStore.getState().logout()
    await vi.waitFor(() => expect(mocks.saveSettings).toHaveBeenCalledOnce())
    const s = useAccountStore.getState()
    expect(s.account).toBeNull()
    expect(s.session).toBeNull()
    expect(s.sessionStale).toBe(false)
    expect(localAccount.get()).toBeNull()
    expect(localSession.get()).toBeNull()
    expect(mocks.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ keySource: 'byok' }))
    // 切回 'local' 视图也触发 rehydrate
    await vi.waitFor(() => expect(mocks.storeRehydrate).toHaveBeenCalledOnce())
    // 登出也清配额快照（无 session refresh 静默失败 → quota 保持 null → UI skeleton）
    await vi.waitFor(() => expect(mocks.quotaReset).toHaveBeenCalledOnce())
  })
})

describe('accountStore — hydrate', () => {
  it('hydrate network 用户 refresh 失败 → sessionStale=true', async () => {
    localAccount.set(networkAccount)
    localSession.set(sess)
    mocks.authRefresh.mockRejectedValue(new Error('AUTH_401:refresh token 已失效'))
    mocks.getSettings.mockResolvedValue({ keySource: 'byok' })
    mocks.saveSettings.mockResolvedValue(undefined)
    useAccountStore.getState().hydrate()
    // hydrate 同步设 hydrated + 载入 local；fire-and-forget refresh 异步落定
    await vi.waitFor(() => expect(useAccountStore.getState().sessionStale).toBe(true))
    const s = useAccountStore.getState()
    expect(s.hydrated).toBe(true)
    expect(s.account?.type).toBe('network')
    expect(s.session).not.toBeNull() // 载入的 local session 仍在（refresh 失败不清空）
  })

  it('hydrate 持久化 network 账号 → adoptLocal 被调，不覆盖已选的个人密钥', async () => {
    localAccount.set(networkAccount)
    localSession.set(sess)
    mocks.authRefresh.mockResolvedValue(sess)
    mocks.getSettings.mockResolvedValue({ keySource: 'byok' })
    mocks.saveSettings.mockResolvedValue(undefined)
    useAccountStore.getState().hydrate()
    // 幂等补 adopt（修升级用户开机空库）
    await vi.waitFor(() => expect(mocks.adoptLocal).toHaveBeenCalledWith(networkAccount.id))
    expect(mocks.saveSettings).not.toHaveBeenCalled()
    // store 未 hydrated（mock hydrated=false）→ post-adopt rehydrate 守卫跳过，不调 rehydrate
    expect(mocks.storeRehydrate).not.toHaveBeenCalled()
  })

  it('hydrate 持久化 network 账号 + store 已 hydrated → post-adopt 触发 rehydrate', async () => {
    localAccount.set(networkAccount)
    localSession.set(sess)
    mocks.authRefresh.mockResolvedValue(sess)
    mocks.getSettings.mockResolvedValue({ keySource: 'builtin' })
    mocks.saveSettings.mockResolvedValue(undefined)
    mocks.storeHydrated = true // store 已 hydrated（adopt 完成时 store 早载完）
    useAccountStore.getState().hydrate()
    await vi.waitFor(() => expect(mocks.adoptLocal).toHaveBeenCalledWith(networkAccount.id))
    // store 已 hydrated → post-adopt rehydrate 被调（兜底重读 adopt 后数据）
    await vi.waitFor(() => expect(mocks.storeRehydrate).toHaveBeenCalledOnce())
  })
})

describe('accountStore — redeem 会话失效', () => {
  it('redeemCode SessionExpiredError → 清 session + sessionExpired=true + rethrow', async () => {
    localSession.set(sess)
    useAccountStore.setState({ account: networkAccount, session: sess, sessionExpired: false })
    mocks.planRedeem.mockRejectedValueOnce(new SessionExpiredError('AUTH_401:登录已过期'))

    await expect(useAccountStore.getState().redeemCode('AIJI-AAAA-BBBB-CCCC'))
      .rejects.toBeInstanceOf(SessionExpiredError)

    const s = useAccountStore.getState()
    expect(s.session).toBeNull()
    expect(s.sessionExpired).toBe(true)
    expect(localSession.get()).toBeNull()
  })

  it('redeemCode 普通业务错误 → 不改会话状态', async () => {
    localSession.set(sess)
    useAccountStore.setState({ account: networkAccount, session: sess, sessionExpired: false })
    mocks.planRedeem.mockRejectedValueOnce(new Error('兑换码无效或已过期'))

    await expect(useAccountStore.getState().redeemCode('AIJI-BAD')).rejects.toThrow('兑换码无效或已过期')

    const s = useAccountStore.getState()
    expect(s.session).not.toBeNull()
    expect(s.sessionExpired).toBe(false)
    expect(localSession.get()).not.toBeNull()
  })
})

describe('accountStore — 改密/注销会话失效', () => {
  it('changePassword SessionExpiredError → 清 session + sessionExpired=true + rethrow', async () => {
    localSession.set(sess)
    useAccountStore.setState({ account: networkAccount, session: sess, sessionExpired: false })
    mocks.authChangePassword.mockRejectedValueOnce(new SessionExpiredError())

    await expect(useAccountStore.getState().changePassword('oldpassword1', 'newpassword1'))
      .rejects.toBeInstanceOf(SessionExpiredError)

    const s = useAccountStore.getState()
    expect(s.session).toBeNull()
    expect(s.sessionExpired).toBe(true)
    expect(localSession.get()).toBeNull()
  })

  it('changePassword 业务错误（旧密码错误）→ 不改会话状态', async () => {
    localSession.set(sess)
    useAccountStore.setState({ account: networkAccount, session: sess, sessionExpired: false })
    mocks.authChangePassword.mockRejectedValueOnce(new Error('旧密码错误'))

    await expect(useAccountStore.getState().changePassword('wrong', 'newpassword1'))
      .rejects.toThrow('旧密码错误')

    const s = useAccountStore.getState()
    expect(s.session).not.toBeNull()
    expect(s.sessionExpired).toBe(false)
  })

  it('deleteAccount SessionExpiredError → 清 session + sessionExpired=true + rethrow', async () => {
    localSession.set(sess)
    useAccountStore.setState({ account: networkAccount, session: sess, sessionExpired: false })
    mocks.authDeleteAccount.mockRejectedValueOnce(new SessionExpiredError())

    await expect(useAccountStore.getState().deleteAccount('pw')).rejects.toBeInstanceOf(SessionExpiredError)

    const s = useAccountStore.getState()
    expect(s.session).toBeNull()
    expect(s.sessionExpired).toBe(true)
  })
})
