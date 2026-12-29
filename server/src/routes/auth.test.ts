// @vitest-environment node
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppEnv } from '../lib/http.js'

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('../db/index.js', () => ({ getDb }))
vi.mock('../lib/rateLimit.js', () => ({ rateLimit: () => true }))
vi.mock('../lib/jwt.js', () => ({ signAccessToken: async () => ({ jwt: 'test', expiresAt: 'test' }) }))
vi.mock('../lib/password.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/password.js')>(),
  hashPassword: async () => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    return 'test-hash'
  },
}))
import auth from './auth.js'

let db: Database.Database
beforeEach(() => {
  db = new Database(':memory:')
  db.exec(readFileSync(new URL('../../db/schema.sql', import.meta.url), 'utf8'))
  db.exec('ALTER TABLE users ADD COLUMN trial_expires_at TEXT')
  getDb.mockReturnValue(db)
})
afterEach(() => db.close())

function request(path: string, data: unknown) {
  const app = new Hono<AppEnv>().route('/auth', auth)
  return app.request('/auth/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
}

describe('auth input and concurrent signup', () => {
  it.each([
    ['register', { email: {}, password: 'password1' }, 400],
    ['register', { email: 'a@example.test', password: ['password1'] }, 400],
    ['login', { email: 123, password: 'password1' }, 400],
    ['change-password', { oldPassword: {}, newPassword: 'password1' }, 400],
    ['refresh', { refreshToken: ['invalid'] }, 401],
    ['logout', { refreshToken: ['invalid'] }, 400],
  ] as const)('rejects invalid field types in %s', async (path, data, status) => {
    expect((await request(path, data)).status).toBe(status)
  })

  it('registers one account and returns a conflict for the concurrent duplicate', async () => {
    const data = { email: 'duplicate@example.test', password: 'password1' }
    const responses = await Promise.all([request('register', data), request('register', data)])
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409])
    expect(db.prepare('SELECT COUNT(*) as n FROM users').get()).toEqual({ n: 1 })
  })
})
