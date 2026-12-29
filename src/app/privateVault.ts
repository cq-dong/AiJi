import { db } from '@/data/db'
import { getCurrentOwner, getOwnerRevision, onOwnerChange } from './currentOwner'

const ITERATIONS = 100_000
const KEY_PREFIX = 'privateVaultHash:'

export interface VaultRecord {
  version: 1
  salt: string
  hash: string
  updatedAt: string
}

export const vaultKey = (owner: string) => `${KEY_PREFIX}${owner}`

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function fromBase64(value: string): Uint8Array {
  const bin = atob(value)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

async function deriveHash(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(password)
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error('Crypto unavailable')
  }
  const baseKey = await subtle.importKey('raw', encoded, 'PBKDF2', false, ['deriveBits'])
  const saltBuffer = new ArrayBuffer(salt.byteLength)
  new Uint8Array(saltBuffer).set(salt)
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBuffer, iterations: ITERATIONS, hash: 'SHA-256' },
    baseKey,
    256,
  )
  return new Uint8Array(bits)
}

function readRecord(value: unknown): VaultRecord | null {
  if (!value || typeof value !== 'object') return null
  const rec = value as Partial<VaultRecord>
  if (rec.version !== 1 || typeof rec.salt !== 'string' || typeof rec.hash !== 'string') return null
  return rec as VaultRecord
}

export async function hasPrivatePasscode(owner: string = getCurrentOwner()): Promise<boolean> {
  const row = await db.syncState.get(vaultKey(owner))
  return readRecord(row?.value) !== null
}

export async function setPrivatePasscode(password: string): Promise<void> {
  const normalized = password.trim()
  if (normalized.length < 4) throw new Error('PASSCODE_TOO_SHORT')
  const owner = getCurrentOwner()
  const revision = getOwnerRevision()
  const salt = new Uint8Array(16)
  crypto.getRandomValues(salt)
  const derived = await deriveHash(normalized, salt)
  if (revision !== getOwnerRevision()) throw new DOMException('Account changed', 'AbortError')
  const record: VaultRecord = {
    version: 1,
    salt: toBase64(salt),
    hash: toBase64(derived),
    updatedAt: new Date().toISOString(),
  }
  await db.syncState.put({ key: vaultKey(owner), value: record })
}

export async function verifyPrivatePasscode(password: string): Promise<boolean> {
  const normalized = password.trim()
  if (!normalized) return false
  const owner = getCurrentOwner()
  const revision = getOwnerRevision()
  const row = await db.syncState.get(vaultKey(owner))
  const record = readRecord(row?.value)
  if (!record) return false
  const derived = await deriveHash(normalized, fromBase64(record.salt))
  if (revision !== getOwnerRevision()) return false
  return constantTimeEqual(derived, fromBase64(record.hash))
}

// Auto-lock listeners when the app goes to background or account switches.
const lockListeners = new Set<() => void>()

export function subscribePrivateAutoLock(listener: () => void): () => void {
  lockListeners.add(listener)
  return () => lockListeners.delete(listener)
}

function notifyLock(): void {
  for (const listener of lockListeners) listener()
}

onOwnerChange(() => {
  notifyLock()
})

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) notifyLock()
  })
}
