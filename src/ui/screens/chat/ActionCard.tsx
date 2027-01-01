import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import {
  ArrowUpRight, BellPlus, Check, CircleAlert, FolderInput, ListPlus, Pencil, Replace, Trash2, Type, Undo2,
} from 'lucide-react'
import { getCurrentOwner } from '@/app/currentOwner'
import { useT } from '@/app/i18n/useT'
import { useUiStore } from '@/app/store'
import { detailPath } from '@/domain/mediaEvidence'
import type { ChatMessage, Entry, EntryAi } from '@/domain/types'
import { Button, Spinner, cn } from '@/ui/components'
import { dateKey } from '@/ui/screens/home/helpers'
import './actionCard.css'

type Action = NonNullable<ChatMessage['action']>
type Candidate = Action['candidates'][number]
type Choice = Parameters<ReturnType<typeof useUiStore.getState>['resolveChatAction']>[1]
const knownErrors = [
  'chat.flow.invalidReminder', 'chat.edit.busy', 'chat.edit.noChange', 'chat.edit.unsafe', 'chat.actionCard.stale',
] as const
type Failure = 'chat.shell.actionFailed' | typeof knownErrors[number]
type Controls = {
  busy: boolean
  failure: Failure | null
  submit: (choice: Choice) => void
}

const headings = {
  changeCategory: [FolderInput, 'chat.actionCard.category'],
  renameEntry: [Type, 'chat.actionCard.rename'],
  appendText: [ListPlus, 'chat.actionCard.append'],
  replaceText: [Replace, 'chat.actionCard.replace'],
  createReminder: [BellPlus, 'chat.action.reminder.title'],
  deleteEntry: [Trash2, 'chat.action.delete.title'],
} as const

// 仅在手动改动时间后才转回 ISO，保留原有时区和秒。
function localMinute(iso?: string) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return ''
  const d = new Date(iso)
  return `${dateKey(iso)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function dueText(iso: string | undefined, fallback: string) {
  const minute = localMinute(iso)
  if (!minute) return fallback
  const date = new Date(minute)
  return `${date.getMonth() + 1}/${date.getDate()} ${minute.slice(-5)}`
}

type NoteTime = Pick<Candidate, 'createdAt' | 'updatedAt'>

function noteMinute(note: NoteTime) {
  return localMinute(note.createdAt) || localMinute(note.updatedAt)
}

function NoteDate({ note }: { note: NoteTime }) {
  const date = noteMinute(note)
  return date ? <time dateTime={date} className="tabular-nums">{date.replace('T', ' ')}</time> : null
}

function Heading({ op, editing, onEdit, busy }: {
  op: NonNullable<Action['op']>
  editing: boolean
  onEdit: () => void
  busy: boolean
}) {
  const t = useT()
  const [Icon, title] = headings[op]
  const header = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (editing) header.current?.parentElement?.scrollIntoView?.({ block: 'nearest' })
  }, [editing])
  return (
    <div ref={header} className="flex min-h-11 items-center gap-2">
      <h3 className={cn('flex flex-1 items-center gap-2 text-[16px] font-semibold', op === 'deleteEntry' && 'text-catFail dark:text-red-300')}>
        {busy ? <Spinner size={17} /> : <Icon aria-hidden size={18} className={op === 'deleteEntry' ? undefined : 'text-pri'} />}
        {t(title)}
      </h3>
      {op !== 'deleteEntry' && (
        <button className="action-link" type="button" disabled={busy} aria-expanded={editing} onClick={onEdit}>
          {!editing && <Pencil aria-hidden size={14} />}
          {editing ? t('chat.shell.restore') : t('common.edit')}
        </button>
      )}
    </div>
  )
}

function Decision({ busy, failure, submit, choice, destructive }: Controls & {
  choice: Choice | null
  destructive?: boolean
}) {
  const t = useT()
  return (
    <>
      {failure && <p role="alert" className="action-error">{t(failure)}</p>}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button type="button" variant="secondary" size="lg" className="px-2" disabled={busy} onClick={() => submit('cancel')}>
          {t('chat.action.cancel')}
        </Button>
        <Button type="button" size="lg" className={cn('px-2', destructive && 'bg-catFail text-white shadow-none')}
          disabled={busy || !choice} onClick={() => choice && submit(choice)}>
          {t('chat.action.confirm')}
        </Button>
      </div>
    </>
  )
}

function ReminderProposal({ action, controls }: { action: Action; controls: Controls }) {
  const t = useT()
  const original = { label: action.reminderLabel ?? action.entryHint, time: localMinute(action.reminderDueAt) }
  const [edit, setEdit] = useState<typeof original | null>(null)
  const { label, time } = edit ?? original
  const invalid = !label.trim() || !time || localMinute(time) !== time
  const changed = time !== original.time || label.trim() !== original.label.trim()
  const choice = invalid ? null : changed ? {
    reminderLabel: label.trim(),
    reminderDueAt: time === original.time && action.reminderDueAt ? action.reminderDueAt : new Date(time).toISOString(),
  } : 'confirm'

  return (
    <>
      <Heading op="createReminder" editing={!!edit} busy={controls.busy} onEdit={() => setEdit(edit ? null : original)} />
      {edit ? (
        <fieldset className="min-w-0 space-y-2 text-[13px] text-t2" disabled={controls.busy}>
          <label className="block">
            {t('chat.shell.reminderLabel')}
            <input type="text" value={label} required onChange={e => setEdit({ ...edit, label: e.target.value })} />
          </label>
          <label className="block">
            {t('chat.shell.reminderTime')}
            <input type="datetime-local" value={time} required onChange={e => setEdit({ ...edit, time: e.target.value })} />
          </label>
          {invalid && <p role="alert" className="action-error">{t('chat.shell.reminderInvalid')}</p>}
        </fieldset>
      ) : (
        <p>{label}<span className="text-t2"> · {dueText(action.reminderDueAt, t('chat.action.reminder.unknownTime'))}</span></p>
      )}
      <Decision {...controls} choice={choice} />
    </>
  )
}

function NoteOption({ note, category, selected, busy, onSelect, showExcerpt }: {
  note: Candidate
  category: string
  selected: boolean
  busy: boolean
  onSelect?: () => void
  showExcerpt: boolean
}) {
  const navigate = useNavigate()
  const t = useT()
  const label = note.label || note.title || t('chat.entryFallback')
  const open = () => navigate(detailPath(note.entryId))
  const content = (
    <span className="min-w-0 flex-1">
      <span className="block text-[15px] font-semibold">{label}</span>
      <span className="flex flex-wrap gap-x-2 text-[12px] text-t2">
        <NoteDate note={note} />
        {category && <span>{category}</span>}
      </span>
      {showExcerpt && note.excerpt && <span className="action-excerpt"><span className="whitespace-pre-wrap">{note.excerpt}</span></span>}
    </span>
  )
  return (
    <li className="action-note" data-selected={selected && !!onSelect}>
      {onSelect ? (
        <>
          <button type="button" disabled={busy} aria-pressed={selected} className="action-option" onClick={onSelect}>
            <span className="action-radio">{selected && <Check aria-hidden size={13} strokeWidth={3} />}</span>
            {content}
          </button>
          <button type="button" className="action-open" disabled={busy} onClick={open}
            aria-label={`${t('chat.actionCard.view')} · ${label} ${noteMinute(note).replace('T', ' ')}`}>
            <ArrowUpRight aria-hidden size={17} />
          </button>
        </>
      ) : (
        <button type="button" className="action-option" disabled={busy} onClick={open}>
          {content}
          <ArrowUpRight aria-hidden size={17} className="text-pri" />
          <span className="sr-only">{t('chat.actionCard.view')}</span>
        </button>
      )}
    </li>
  )
}

const categoryKey = (label: string) => label.trim().toLowerCase()

function useCategoryOptions() {
  const categories = useUiStore(s => s.categories)
  const owner = getCurrentOwner()
  return useMemo(() => {
    const owned = categories.filter(c => (!c.ownerId || c.ownerId === owner) && c.label.trim())
    const names = new Set<string>()
    const duplicates = new Set<string>()
    for (const c of owned) {
      const name = categoryKey(c.label)
      if (names.has(name)) duplicates.add(name)
      names.add(name)
    }
    // 同一列表只用一种键，避免某个 slug 恰好是另一个分类的显示名。
    const options = owned.map(({ slug, label }) => ({
      slug, label, value: duplicates.size ? slug : label,
    }))
    return { options, duplicates }
  }, [categories, owner])
}

function EntryProposal({ action, candidates, controls, selected, onSelect }: {
  action: Action
  candidates: Candidate[]
  controls: Controls
  selected: string | null
  onSelect: (id: string) => void
}) {
  const t = useT()
  const { options, duplicates } = useCategoryOptions()
  const display = (label: string, slug: string) => slug && duplicates.has(categoryKey(label))
    ? t('chat.actionCard.distinct', { label, slug }) : label
  const source = (note: Candidate) =>
    note.fromCategoryLabel || options.find(c => c.slug === note.fromCategory)?.label || note.fromCategory
  const op = action.op ?? 'changeCategory'
  const deleting = op === 'deleteEntry'
  const category = op === 'changeCategory'
  const append = op === 'appendText'
  // 即使失败后退回 pending，或过滤后只剩一条，也不能代替用户选中。
  const ambiguous = action.status === 'ambiguous' || action.candidates.length > 1
  const target = ambiguous ? candidates.find(note => note.entryId === selected) : candidates[0]
  const proposed = category ? action.toCategoryLabel : action.text ?? ''
  const [draft, setDraft] = useState<{ value: string; create: boolean; slug?: string } | null>(null)
  const value = draft?.value ?? proposed
  // 正文的空格、缩进和换行属于写入内容；仅判空时忽略空白。
  const text = category || op === 'renameEntry' ? value.trim() : value
  const slug = draft ? draft.slug : action.toCategorySlug
  const picked = category ? options.find(c => c.slug === slug && c.label.trim() === text) : undefined
  const duplicate = category && duplicates.has(categoryKey(text))
  const unresolved = category && !action.toCategorySlug && action.isNewCategory === false && text === proposed.trim()
  const needsPick = !picked && (duplicate || unresolved || (category && draft?.create === false))
  const limit = category || op === 'renameEntry' ? 60 : 4000
  const before = op === 'replaceText' ? action.oldText
    : !target ? t('chat.actionCard.pick')
    : category ? display(source(target), target.fromCategory) || t('detail.uncategorized')
    : append ? target.excerpt || t('chat.actionCard.original')
    : target.title || t('detail.noTitle')
  const unchanged = op === 'replaceText' ? text === action.oldText
    : category && target ? (picked ? picked.slug === target.fromCategory : text === source(target))
    : op === 'renameEntry' && text === target?.title
  const error = deleting ? null
    : op === 'replaceText' && !action.oldText?.trim() ? 'chat.actionCard.missing'
    : !text.trim() ? 'chat.actionCard.empty'
    : needsPick ? (draft ? 'chat.actionCard.choose' : 'chat.actionCard.duplicate')
    : text.length > limit ? 'chat.actionCard.tooLong'
    : unchanged ? 'chat.actionCard.unchanged' : null
  const changes = duplicate && picked ? { categoryLabel: text, categorySlug: picked.slug }
    : !draft || (text === proposed && !unresolved) ? {}
    : category ? { categoryLabel: text } : { text }
  const choice = target?.entryId && !error ? { entryId: target.entryId, ...changes } : null

  return (
    <>
      <Heading op={op} editing={!!draft} busy={controls.busy} onEdit={() => setDraft(draft ? null : {
        value: proposed, slug: picked?.slug, create: category && !picked && !needsPick,
      })} />
      {ambiguous && <p className="mb-2 text-t2">{t('chat.action.whichOne')}</p>}
      <ul className="space-y-2">
        {candidates.map(note => (
          <NoteOption key={note.entryId} note={note} category={display(source(note), note.fromCategory)} busy={controls.busy}
            selected={note === target} onSelect={ambiguous ? () => onSelect(note.entryId) : undefined}
            showExcerpt={!append || ambiguous} />
        ))}
      </ul>
      {ambiguous && target && (
        <p role="status" className="mt-2 text-[13px] text-pri">
          {t('chat.actionCard.selected')}《{target.label}》 <NoteDate note={target} />
        </p>
      )}
      {deleting ? (
        <p className="mt-2 text-[13px] text-t2">{t('chat.action.delete.warn')}</p>
      ) : (
        <dl className="action-diff">
          <dt>{t('chat.actionCard.before')}</dt>
          <dd className="whitespace-pre-wrap">{before}</dd>
          <dt className="text-pri">{t('chat.actionCard.after')}</dt>
          <dd className="text-ink">
            {append && <p className="text-[13px] text-t2">{t('chat.actionCard.appendHint')}</p>}
            {!draft ? (
              <div className="whitespace-pre-wrap font-medium text-pri">
                {category && picked ? display(text, picked.slug) : text}
                {category && action.isNewCategory && <span className="ml-2 text-[12px]">{t('chat.action.newCategory')}</span>}
              </div>
            ) : category ? (
              <fieldset className="min-w-0 space-y-2" disabled={controls.busy}>
                <select value={draft.create ? '' : picked?.value ?? ' '} aria-label={t('chat.actionCard.target')}
                  onChange={e => {
                    const option = options.find(c => c.value === e.target.value)
                    setDraft({ value: option?.label ?? '', slug: option?.slug, create: !option })
                  }}>
                  {!draft.create && !picked && <option disabled value=" ">{t('chat.actionCard.choose')}</option>}
                  {options.map(c => <option value={c.value} key={c.slug}>{display(c.label, c.slug)}</option>)}
                  <option value="">{t('chat.actionCard.create')}</option>
                </select>
                {draft.create && (
                  <input type="text" required value={value} aria-label={t('chat.actionCard.name')}
                    placeholder={t('chat.actionCard.name')} onChange={e => setDraft({ ...draft, value: e.target.value })} />
                )}
              </fieldset>
            ) : op === 'renameEntry' ? (
              <input type="text" required disabled={controls.busy} value={value} aria-label={t('chat.actionCard.title')}
                onChange={e => setDraft({ ...draft, value: e.target.value })} />
            ) : (
              <textarea rows={3} className="whitespace-pre-wrap" required disabled={controls.busy} value={value}
                aria-label={t(append ? 'chat.actionCard.paragraph' : 'chat.actionCard.replacement')}
                onChange={e => setDraft({ ...draft, value: e.target.value })} />
            )}
          </dd>
        </dl>
      )}
      {error && <p role="alert" className="action-error">{t(error, { limit })}</p>}
      <Decision {...controls} choice={choice} destructive={deleting} />
    </>
  )
}

function owned(item: { ownerId?: string }, owner = getCurrentOwner()) {
  return !item.ownerId || item.ownerId === owner
}

function useActionNotes(action: Action | undefined) {
  const entries = useUiStore(s => s.entries)
  const owner = getCurrentOwner()
  // 仅兼容首次载入前未分区、无版本信息的本机旧卡。已知删除或载入后缺失都不回显。
  const uninitialized = useUiStore(s => !s.hydrated && !!s.conversation && !s.conversation.ownerId &&
    !s.entries.length && !s.trashed.length && !s.privateEntries.length && !s.privateCount)
  const deleted = action?.op === 'deleteEntry' && action.status === 'done' && action.appliedEntryId
  const legacy = uninitialized && owner === 'local' && !deleted && !action?.undo?.deletedAt &&
    !action?.candidates.some(c => c.aiVersion !== undefined)
  const notes = useMemo(() => {
    const visible = new Map<string, Entry>()
    if (!action || action.op === 'createReminder') return visible
    const ids = new Set(action.candidates.map(c => c.entryId))
    if (action.appliedEntryId) ids.add(action.appliedEntryId)
    for (const entry of entries) {
      if (ids.has(entry.id) && !entry.privateAt && !entry.deletedAt && owned(entry, owner)) {
        visible.set(entry.id, entry)
        if (visible.size === ids.size) break
      }
    }
    return visible
  }, [entries, action, owner])
  return { notes, legacy }
}

function liveTitle(entry: Entry, ai?: EntryAi) {
  const current = ai?.entryId === entry.id && (!entry.aiId || entry.aiId === ai.id) ? ai : undefined
  const title = entry.title?.trim() || current?.titleSuggestion?.trim() || current?.summary?.trim()
  if (title) return title
  for (const part of entry.parts) {
    const text = (part.type === 'text' ? part.content : part.transcript)?.trim()
    if (text) return text.slice(0, 36).replace(/[\uD800-\uDBFF]$/, '').split('\n')[0]
  }
}

function ReminderOutcome({ action, msgId, legacy }: { action: Action; msgId: string; legacy: boolean }) {
  const t = useT()
  const reminder = useUiStore(s => s.reminders.find(r => r.id === msgId))
  const label = reminder ? owned(reminder) && !reminder.entryId && reminder.label
    : legacy && (action.reminderLabel || action.entryHint)
  return (
    <div role="status" className="flex items-center gap-2">
      <Check aria-hidden size={17} className="text-catProject" />
      <Link className="action-title" to="/reminders"
        aria-label={label ? `${t('chat.actionCard.viewReminders')} · ${label}` : undefined}>
        <span>{label || t('chat.actionCard.viewReminders')}
          {label && ' · ' + dueText(reminder?.dueAt ?? action.reminderDueAt, t('chat.action.reminder.unknownTime'))}</span>
        <ArrowUpRight aria-hidden size={15} />
      </Link>
    </div>
  )
}

function supersededByEdit(undo: NonNullable<Action['undo']>, entry?: Entry, ai?: EntryAi) {
  if (!entry || entry.updatedAt !== undo.updatedAt || entry.deletedAt !== undo.deletedAt) return true
  // 重启后只加载普通记录的分析。回收站的分析版本由恢复事务复核。
  if (undo.deletedAt && !ai) return false
  return (ai?.version ?? 0) !== undo.aiVersion || ai?.id !== undo.analysisId
}

function Outcome({ action, selected, controls, notes, legacy }: ReturnType<typeof useActionNotes> & {
  action: Action
  selected: string | null
  controls: Controls
}) {
  const t = useT()
  const navigate = useNavigate()
  const { status, candidates, entryHint, op } = action
  const { duplicates } = useCategoryOptions()
  const { busy, failure, submit } = controls
  // 老回执可能没有 appliedEntryId。不能因为其余候选已失效就推断操作对象。
  const id = action.appliedEntryId || selected || (candidates.length === 1 ? candidates[0].entryId : undefined)
  const entry = id ? notes.get(id) : undefined
  const aiByEntry = useUiStore(s => s.aiByEntry)
  const ai = id ? aiByEntry[id] : undefined
  const undo = status === 'done' && action.appliedEntryId ? action.undo : undefined
  const trash = useUiStore(s => undo?.deletedAt ? s.trashed.find(e => e.id === id && owned(e) && !e.privateAt) : undefined)
  if (status === 'cancelled') return <p className="text-t2">{t('chat.action.cancelled')}</p>
  if (status === 'notFound' || status === 'pending' || status === 'ambiguous') {
    if (!legacy) return <p className="text-t2">{t('chat.actionCard.unavailable')}</p>
    return <p className="text-t2">{t(op === 'deleteEntry' ? 'chat.action.delete.notFound' : 'chat.action.notFound', { hint: entryHint })}</p>
  }

  if (status === 'stale') {
    const ids = id ? [id] : candidates.map(c => c.entryId)
    return (
      <>
        <p role="alert" className="flex items-start gap-2">
          <CircleAlert aria-hidden size={17} className="mt-0.5 text-t2" />
          {t('chat.actionCard.stale')}
        </p>
        {ids.map(key => {
          const target = notes.get(key)
          if (!target && !legacy) return null
          return (
            <button type="button" className="action-link" key={key} disabled={busy} onClick={() => navigate(detailPath(key))}>
              {t('chat.actionCard.view')}{target && `《${liveTitle(target, aiByEntry[key]) || t('chat.entryFallback')}》`}
              <ArrowUpRight aria-hidden size={15} />
            </button>
          )
        })}
      </>
    )
  }

  const undone = status === 'undone'
  const Icon = undone ? Undo2 : Check
  const note = legacy ? candidates.find(c => c.entryId === id) : undefined
  const label = entry ? liveTitle(entry, ai) || t('chat.entryFallback')
    : legacy ? note?.label || note?.title || entryHint : undefined
  const date = entry ?? note
  const editingBody = op === 'appendText' || op === 'replaceText'
  const { text } = action
  const highlight = !undone && editingBody && text?.trim() &&
    entry?.parts.some(part => part.type === 'text' && part.content.includes(text)) ? text : undefined
  const superseded = undo && !legacy && supersededByEdit(undo, undo.deletedAt ? trash : entry, ai)
  const result = undone ? t('chat.actionCard.undone')
    : op === 'renameEntry' ? t('chat.actionCard.renamed')
    : op === 'appendText' ? t('chat.actionCard.added')
    : op === 'replaceText' ? t('chat.actionCard.replaced')
    : null
  const destination = op === 'deleteEntry' ? t('chat.action.delete.bin')
    : action.toCategorySlug && duplicates.has(categoryKey(action.toCategoryLabel))
      ? t('chat.actionCard.distinct', { label: action.toCategoryLabel, slug: action.toCategorySlug })
      : action.toCategoryLabel
  return (
    <>
      <div className="flex items-center gap-2" role="status">
        <Icon aria-hidden size={17} className={undone ? 'text-t2' : 'text-catProject'} />
        <div className="min-w-0 flex-1">
          {label ? (
            <p>
              {entry ? (
                <Link className="action-title" to={detailPath(entry.id)} state={highlight ? { highlight } : undefined}
                  aria-label={`${t('chat.actionCard.view')} · ${label}`}>
                  <span>{label}</span><ArrowUpRight aria-hidden size={15} />
                </Link>
              ) : `《${label}》`}
              {result ? ` · ${result}` : destination && ` → 「${destination}」`}
            </p>
          ) : <p className="text-t2">{t(trash ? 'chat.actionCard.trashed' : 'chat.actionCard.unavailable')}</p>}
          {date && <div className="text-[12px] text-t2"><NoteDate note={date} /></div>}
          {(highlight || (note && !undone && editingBody)) && (
            <p className="action-excerpt">
              <span className="whitespace-pre-wrap">{op === 'replaceText' && action.oldText && `${action.oldText} → `}{action.text}</span>
            </p>
          )}
        </div>
        {superseded && entry && <small className="text-t2">{t('chat.actionCard.superseded')}</small>}
        {undo && !superseded && (
          <button type="button" className="action-link" disabled={busy} onClick={() => submit('undo')}>
            {busy ? <Spinner size={15} /> : <Undo2 aria-hidden size={15} />}{t('chat.actionCard.undo')}
          </button>
        )}
      </div>
      {failure && <p role="alert" className="action-error">{t(failure)}</p>}
    </>
  )
}

export function ActionCard({ msg, fresh }: { msg: ChatMessage; fresh: boolean }) {
  const t = useT()
  const resolve = useUiStore(s => s.resolveChatAction)
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const { notes, legacy } = useActionNotes(msg.action)
  const owner = useUiStore(s => s.conversation?.ownerId)
  if (!msg.action) return null
  if (owner && owner !== getCurrentOwner()) return null
  // 会话或卡片已被移除时，存储层只能抛出冲突，无法持久化 stale。
  const action = failure === 'chat.actionCard.stale' ? { ...msg.action, status: 'stale' as const } : msg.action
  const pending = action.status === 'pending' || action.status === 'ambiguous'
  const reminder = action.op === 'createReminder'
  const candidates = pending && !reminder && !legacy
    ? action.candidates.filter(c => notes.has(c.entryId)) : action.candidates
  const interactive = pending && (reminder || !!candidates.length)

  async function submit(choice: Choice) {
    if (locked.current) return
    if (choice === 'undo' ? action.status !== 'done' || !action.undo : !interactive) return
    locked.current = true
    setBusy(true)
    setFailure(null)
    try {
      await resolve(msg.id, choice)
      // 部分存储失败只回退状态。留住选择和草稿，允许在原处重试。
      const current = useUiStore.getState().conversation?.messages.find(m => m.id === msg.id)?.action
      if (choice === 'undo' ? current?.status === 'done' && current.undo
        : current?.status === 'pending' || current?.status === 'ambiguous') {
        setFailure('chat.shell.actionFailed')
      }
    } catch (error) {
      const known = error instanceof Error && knownErrors.find(key => key === error.message || t(key) === error.message)
      setFailure(known || 'chat.shell.actionFailed')
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  const controls = { busy, failure, submit }
  return (
    <motion.div
      initial={fresh ? { opacity: 0, y: 8 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
      className={cn('chat-action rounded-card border border-brd bg-card', interactive && 'shadow-card')}
      aria-busy={busy}
      onChangeCapture={() => setFailure(null)}
      onClickCapture={e => {
        if (!(e.target instanceof Element) || !e.target.closest('button, a')) return
        if (e.detail > 1 || locked.current) {
          e.preventDefault()
          e.stopPropagation()
        } else if (interactive) setFailure(null)
      }}
      onKeyDownCapture={e => {
        if (e.repeat && (e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.closest('button, a')) e.preventDefault()
      }}
    >
      {reminder && action.status === 'done' ? <ReminderOutcome action={action} msgId={msg.id} legacy={legacy} />
        : !interactive ? <Outcome action={action} selected={selected} controls={controls} notes={notes} legacy={legacy} />
        : reminder ? <ReminderProposal action={action} controls={controls} />
        : <EntryProposal action={action} candidates={candidates}
            controls={controls} selected={selected} onSelect={setSelected} />}
    </motion.div>
  )
}
