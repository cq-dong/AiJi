import { useRef, useState } from 'react'
import { getCurrentOwner } from '@/app/currentOwner'
import type { EntryPart } from '@/domain/types'
import { detailText } from './helpers'

export interface EditScope { ownerId: string; entryId: string }
export interface AiEditValue { title: string; summary: string; category: string; tagsText: string }
export interface PartEditValue { type: EntryPart['type']; text: string; caption?: string }
// The text fields stay keyed to the original part. Only a permutation is
// persisted on move, so even two photos with identical refs stay distinct.
export interface PartsEditValue { title: string; parts: PartEditValue[]; order?: number[] }
interface DraftValues { ai: AiEditValue; parts: PartsEditValue; source: PartsEditValue }
export type EditKind = keyof DraftValues

interface StoredEdit<K extends EditKind> {
  schema: 1
  ownerId: string
  entryId: string
  kind: K
  baseVersion: string
  token: string
  updatedAt: number
  value: DraftValues[K]
}

function key(scope: EditScope, kind: EditKind): string {
  return `aiji:detail-edit:v1:${JSON.stringify([scope.ownerId, scope.entryId, kind])}`
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validValue(kind: EditKind, value: unknown): boolean {
  if (!object(value) || typeof value.title !== 'string') return false
  if (kind === 'ai') return ['summary', 'category', 'tagsText'].every((field) => typeof value[field] === 'string')
  const { parts, order } = value
  if (!Array.isArray(parts) || !parts.every((part: unknown) => object(part)
    && (part.type === 'text' || part.type === 'audio' || part.type === 'video') && typeof part.text === 'string'
    && (part.caption === undefined || (part.type === 'video' && typeof part.caption === 'string')))) return false
  return order === undefined || (Array.isArray(order) && order.length === parts.length
    && new Set(order).size === parts.length
    && order.every((i) => Number.isInteger(i) && i >= 0 && i < parts.length))
}

export function readEditDraft<K extends EditKind>(scope: EditScope, kind: K): { draft?: StoredEdit<K>; error: boolean } {
  try {
    if (getCurrentOwner() !== scope.ownerId) return { error: false }
    const raw = sessionStorage.getItem(key(scope, kind))
    if (!raw) return { error: false }
    const value: unknown = JSON.parse(raw)
    if (!object(value) || value.schema !== 1 || value.ownerId !== scope.ownerId || value.entryId !== scope.entryId
      || value.kind !== kind || typeof value.baseVersion !== 'string' || typeof value.token !== 'string'
      || typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt) || !validValue(kind, value.value)) return { error: true }
    return { draft: value as unknown as StoredEdit<K>, error: false }
  } catch {
    return { error: true }
  }
}

export function latestEditDraft(scope: EditScope): { kind?: EditKind; error: boolean } {
  const ai = readEditDraft(scope, 'ai')
  const parts = readEditDraft(scope, 'parts')
  const source = readEditDraft(scope, 'source')
  const latest = [ai.draft, parts.draft, source.draft].filter((draft) => draft !== undefined)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]
  return { kind: latest?.kind, error: ai.error || parts.error || source.error }
}

export function partEditValues(parts: EntryPart[]): PartEditValue[] {
  return parts.map((part) => ({
    type: part.type,
    text: detailText(part),
    ...(part.type === 'video' && part.caption !== undefined ? { caption: part.caption } : {}),
  }))
}

// Only apply changed fields. A legacy draft without a caption must never
// clear one, or add a synthetic empty transcript to a photo.
export function applyPartEdits(parts: EntryPart[], draft: PartsEditValue): EntryPart[] {
  const order = draft.order ?? parts.map((_, i) => i)
  return order.map((i) => {
    const part = parts[i]
    const { text, caption } = draft.parts[i]
    if (part.type === 'text') return { ...part, content: text }
    const next = { ...part }
    if (text !== detailText(part)) {
      next.transcript = text
      // An empty meeting object means "transcribe again". A manual edit
      // must be authoritative even on a later AI retry.
      if (next.type === 'audio') delete next.meeting
    }
    if (next.type === 'video' && caption !== undefined) next.caption = caption || undefined
    return next
  })
}

// sessionStorage intentionally limits these recovery copies to this tab. Media
// blobs, refs, account credentials and complete Entry objects are never stored.
export function useEditRecovery<K extends EditKind>(scope: EditScope, kind: K, baseVersion: string, initialValue: DraftValues[K]) {
  const [initial] = useState(() => {
    const read = readEditDraft(scope, kind)
    return { value: read.draft?.value ?? initialValue, baseVersion: read.draft?.baseVersion ?? baseVersion, token: read.draft?.token ?? null, recovered: !!read.draft, error: read.error }
  })
  const [value, setValue] = useState(initial.value)
  const [storageError, setStorageError] = useState<'read' | 'write' | null>(initial.error ? 'read' : null)
  const token = useRef(initial.token)
  const startedAtVersion = useRef(initial.baseVersion)

  const change = (next: DraftValues[K]) => {
    setValue(next)
    try {
      if (getCurrentOwner() !== scope.ownerId) throw new Error('Owner changed')
      const nextToken = crypto.randomUUID()
      const record: StoredEdit<K> = { schema: 1, ...scope, kind, baseVersion: startedAtVersion.current, token: nextToken, updatedAt: Date.now(), value: next }
      // Persist in the input event, before a route transition or reload can run.
      sessionStorage.setItem(key(scope, kind), JSON.stringify(record))
      token.current = nextToken
      setStorageError(null)
    } catch {
      setStorageError('write')
    }
  }

  const checkpoint = () => token.current
  const begin = (version: string) => {
    startedAtVersion.current = version
    token.current = null
  }
  const clearSaved = (expectedToken: string | null): boolean => {
    if (!expectedToken) return true
    try {
      const raw = sessionStorage.getItem(key(scope, kind))
      if (!raw) return true
      const stored: unknown = JSON.parse(raw)
      // A save started by an older page instance must not clear newer input.
      if (!object(stored) || stored.token !== expectedToken) return true
      sessionStorage.removeItem(key(scope, kind))
      if (token.current === expectedToken) token.current = null
      return true
    } catch { return false }
  }
  const discard = (): boolean => {
    try {
      sessionStorage.removeItem(key(scope, kind))
      token.current = null
      return true
    } catch { return false }
  }
  return { value, change, baseVersion: initial.baseVersion, recovered: initial.recovered, storageError, begin, checkpoint, clearSaved, discard }
}
