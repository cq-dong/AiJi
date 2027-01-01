import 'fake-indexeddb/auto'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { ChatMessage, Conversation, Entry } from '@/domain/types'
import { taskReminderKey } from '@/domain/chatTasks'
import { db } from '@/data/db'
import { di } from '@/app/di'
import { setCurrentOwner, getCurrentOwner } from '@/app/currentOwner'
import { useUiStore as store } from '@/app/store'
import { clearScheduledTimeout } from '@/app/reminderScheduler'

const get = store.getState
const previous = getCurrentOwner()
const owner = 'agenda-test'
const date = '2026-12-01T14:00:00.000Z'
const due = () => new Date(Date.now() + 3600000).toISOString()
const msg: ChatMessage = { id: 'reply', role: 'assistant', createdAt: date, content: '计划\n- [ ] 联系书店\n- [x] 初稿' }
const conv: Conversation = {id:'thread',updatedAt:date,focusEntryIds:['a','b'],messages:[msg]}
const entries: Entry[] = ['a','b'].map(id=>({id,ownerId:owner,createdAt:date,updatedAt:date,status:'ready',parts:[{type:'text',content:id}]}))
beforeEach(async () => {
  setCurrentOwner(owner)
  await db.entries.clear()
  await db.reminders.clear()
  await db.conversations.clear()
  for (const e of entries) await di.storage.saveEntry(e)
  await di.storage.saveConversation(conv)
  store.setState({ ...store.getInitialState(), entries, hydrated: true, conversation:conv })
  vi.spyOn(di.localNotifications,'requestPermission').mockResolvedValue(true)
  vi.spyOn(di.localNotifications,'schedule').mockResolvedValue()
  vi.spyOn(di.localNotifications,'cancel').mockResolvedValue()
})
afterEach(() => {
  for(const r of get().reminders)clearScheduledTimeout(r.id)
  setCurrentOwner(previous)
  vi.restoreAllMocks()
  store.setState(store.getInitialState(),true)
})

it('同一任务重复确认只创建一条，隐藏任一来源会撤销提醒', async () => {
  const date=due()
  await Promise.all([get().createTaskReminder(msg,2,date,'联系书店'),get().createTaskReminder(msg,2,date,'联系书店')])
  expect(get().reminders).toHaveLength(1)
  const r=get().reminders[0]
  expect(r.taskKey).toBe(taskReminderKey(msg,2))
  expect(r.taskKey).not.toContain('书店')
  expect(await di.storage.listReminders()).toHaveLength(1)
  expect(di.localNotifications.schedule).toHaveBeenCalledOnce()
  await get().moveToPrivate('b')
  expect(di.localNotifications.cancel).toHaveBeenCalledWith(r.id)
  expect(get().reminders).toHaveLength(0)
  expect(await di.storage.listReminders()).toHaveLength(0)
  await expect(get().createTaskReminder(msg,2,due(),'再次提醒')).rejects.toThrow()
  await get().moveFromPrivate('b')
  expect(get().reminders[0].id).toBe(r.id)
  await get().trashEntry('b')
  expect(get().reminders).toHaveLength(0)
  expect(await di.storage.listReminders()).toHaveLength(0)
  await get().recoverEntry('b')
  expect(get().reminders[0].id).toBe(r.id)
})

it('已完成、正文、过期时间、空白标题和旧回复均不创建', async () => {
  for(const n of [1,3,0,4]) await expect(get().createTaskReminder(msg,n,due(),'不要保存')).rejects.toThrow()
  await expect(get().createReminder(date,'过期')).rejects.toThrow()
  await expect(get().createReminder(due(),'  ')).rejects.toThrow()
  store.setState({conversation:null})
  await expect(get().createTaskReminder(msg,2,due(),'已经离开')).rejects.toThrow()
  expect(await di.storage.listReminders()).toHaveLength(0)
})

it('无关联手动提醒支持修改和稍后，写失败时原提醒继续有效', async () => {
  const first = due()
  await get().createReminder(first,'  回看笔记  ')
  const r = get().reminders[0]
  expect(r.label).toBe('回看笔记')
  expect(r.entryId).toBeUndefined()
  vi.spyOn(di.storage,'saveReminder').mockRejectedValueOnce(new Error('full'))
  await expect(get().editReminder(r.id,due(),'修改失败')).rejects.toThrow()
  expect(di.localNotifications.cancel).not.toHaveBeenCalled()
  expect(get().reminders[0]).toEqual(r)
  await get().editReminder(r.id,first,'更新后的提醒')
  await get().snoozeReminder(r.id,10)
  expect(await di.storage.getReminder(r.id)).toMatchObject({label:'更新后的提醒',status:'snoozed',dueAt:new Date(Date.parse(first)+600000).toISOString()})
  await get().dismissReminder(r.id)
  expect(get().reminders).toEqual([])
  expect(await di.storage.getReminder(r.id)).toBeUndefined()
})

it('对话原文被替换后不允许旧面板覆盖', async () => {
  await di.storage.saveConversation({...conv,messages:[{...msg,content:'- [ ] 另一个任务'}]})
  await expect(get().createTaskReminder(msg,2,due(),'不要保存')).rejects.toThrow()
  expect(await di.storage.listReminders()).toHaveLength(0)
})
