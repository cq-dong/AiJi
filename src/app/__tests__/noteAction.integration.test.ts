import 'fake-indexeddb/auto'
import { beforeEach, afterEach, it, vi, expect } from 'vitest'
import { useUiStore as store } from '@/app/store'
import { getCurrentOwner, setCurrentOwner } from '@/app/currentOwner'
import { setCurrentLang } from '@/app/currentLang'
import { db } from '@/data/db'
import { di } from '@/app/di'
import type { Category, ChatMessage, ChatQuery, Entry, EntryAi } from '@/domain/types'
import { noteProposal } from '../noteProposal'

function deferred<T>() {
  let resolve!: (value:T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const owner = 'note-action-test'
const prev = getCurrentOwner()
const get = store.getState
const disk = di.storage
const when = '2026-11-02T04:05:00.000Z'
const note = (id: string, title: string): Entry => ({
  id, ownerId: owner, title, status: 'ready', aiId: 'ai-'+id, createdAt: when, updatedAt: when,
  parts: [{type: 'text', content: '初稿，周六十点集合。'}, {type: 'video', mediaType: 'image', ref: 'poster-'+id, durationSec: 0}],
})
const cards = () => get().conversation!.messages.filter(m => m.kind === 'actionConfirm')
const status = (id: string) => cards().find(m => m.id === id)?.action?.status
const apply = (id: string, entryId = 'book') => get().resolveChatAction(id, {entryId})
type Intent = NonNullable<ChatQuery['action']>
async function propose(act: Partial<Intent>, text='修改海边书单那条笔记') {
  const query: ChatQuery = {kind:'action', scope:null, keywords:[], action:{entryHint:'海边书单',...act}}
  vi.spyOn(di.llm, 'parseChatIntent').mockResolvedValue(query)
  await get().sendMessage(text + [act.oldText,act.text,act.categoryLabel].filter(Boolean).map(value=>'「'+value+'」').join(''))
  const msg = get().conversation!.messages.at(-1)!
  expect(msg.kind).toBe('actionConfirm')
  await vi.waitFor(async () => {
    expect((await disk.getConversation(get().conversation!.id))?.messages.some(m=>m.id===msg.id)).toBe(true)
  },{interval:5})
  return msg.id
}
beforeEach(async()=>{
  setCurrentOwner(owner);setCurrentLang('zh')
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(Error('offline')))
  await disk.listEntries()
  for(const table of [db.conversations,db.entries,db.entryAi,db.categoriesScoped,db.aggregates,db.syncOutbox,db.embeddings])await table.clear()
  const entries=[note('book','海边书单'),note('trip','海边旅行')]
  const aiByEntry:Record<string,EntryAi>={}
  for(const e of entries){
    const ai={id:e.aiId!,entryId:e.id,category:'idea',version:3,summary:'旧摘要',facets:{},tags:[],modelUsed:'test',createdAt:when}
    aiByEntry[e.id]=ai;await disk.saveEntry(e);await disk.saveEntryAi(ai)
  }
  const categories: Category[] = ['idea','reading'].map((slug,i)=>({slug,ownerId:owner,label:i?'阅读':'想法',createdAt:when,aliases:[],usageCount:0}))
  for(const c of categories)await disk.saveCategory(c)
  await db.syncOutbox.clear()
  store.setState({...store.getInitialState(),entries,aiByEntry,categories,online:true,hydrated:true,settings:{...get().settings,autoMemory:false}})
})
afterEach(()=>{
  vi.restoreAllMocks();vi.unstubAllGlobals();setCurrentOwner(prev);store.setState(store.getInitialState(),true)
})
it('persists the selected second note, a single receipt and its undo across reopening',async()=>{
  const id=await propose({entryHint:'海边',categoryLabel:'阅读'})
  expect(status(id)).toBe('ambiguous')
  expect(cards()[0].action!.candidates[1].entryId).toBe('trip')
  await apply(id,'forged')
  expect(await db.syncOutbox.count()).toBe(0)
  await Promise.all([apply(id,'trip'),apply(id,'book')])
  expect((await disk.getEntryAi('trip'))?.category).toBe('reading')
  expect((await disk.getEntryAi('book'))?.category).toBe('idea')
  expect((await db.syncOutbox.toArray()).map(c=>c.id)).toEqual(['trip'])
  const convId=get().conversation!.id
  get().newConversation()
  await get().loadConversation(convId)
  expect(cards()[0].action).toMatchObject({status:'done',appliedEntryId:'trip'})
  expect(get().conversation!.messages.filter(m=>m.actionReceiptFor===id)).toHaveLength(1)
  await get().resolveChatAction(id,'undo')
  expect(status(id)).toBe('undone')
  expect((await disk.getEntryAi('trip'))?.category).toBe('idea')
  await get().resolveChatAction(id,'undo')
  expect((await disk.getEntryAi('trip'))?.version).toBe(5)
})
it('renames, appends, precisely replaces and undoes without losing an image',async()=>{
  const first=await propose({op:'renameEntry',text:'建议标题'})
  await get().resolveChatAction(first,{entryId:'book',text:'周末书单'})
  expect((await disk.getEntry('book'))?.title).toBe('周末书单')
  const second=await propose({op:'appendText',text:'再带一支笔。',entryHint:'它'},'给它追加一段')
  await apply(second)
  const modified=await disk.getEntry('book')
  expect(modified?.parts.at(-1)).toMatchObject({content:'再带一支笔。'})
  expect((await disk.getEntryAi('book'))?.summary).toBeUndefined()
  await get().resolveChatAction(second,'undo')
  expect((await disk.getEntry('book'))?.parts).toEqual(note('book','').parts)
  expect((await disk.getEntryAi('book'))?.summary).toBe('旧摘要')
  const third=await propose({op:'replaceText',oldText:'十点',text:'十一点',entryHint:'周末书单'})
  await apply(third)
  expect((await disk.getEntry('book'))?.parts[0]).toMatchObject({content:'初稿，周六十一点集合。'})
  await get().resolveChatAction(third,'undo')
  expect((await disk.getEntry('book'))?.parts).toEqual(note('book','').parts)
  await get().resolveChatAction(first,'undo')
  expect(status(first)).toBe('stale')
  expect((await disk.getEntry('book'))?.title).toBe('周末书单')
})
it('a stale preview cannot overwrite a changed record or a new AI version',async()=>{
  const id=await propose({op:'renameEntry',text:'改名'})
  await disk.saveEntry({...note('book','从另一设备更新'),updatedAt:new Date().toISOString()})
  await apply(id)
  expect(status(id)).toBe('stale')
  expect((await disk.getEntry('book'))?.title).toBe('从另一设备更新')
  const other=await propose({entryHint:'海边旅行',categoryLabel:'阅读'})
  await disk.saveEntryAi({...get().aiByEntry.trip,version:9,category:'new'})
  await apply(other,'trip')
  expect(status(other)).toBe('stale')
  expect((await disk.getEntryAi('trip'))?.category).toBe('new')
})
it('a receipt failure rolls back the note, new category, analysis and outbox, preserving selection',async()=>{
  const id=await propose({entryHint:'海边',categoryLabel:'胶片'})
  vi.spyOn(disk,'saveConversation').mockRejectedValueOnce(Error('write aborted'))
  await expect(apply(id,'trip')).rejects.toThrow('write aborted')
  expect(await db.syncOutbox.count()).toBe(0)
  expect(await disk.listCategories()).toHaveLength(2)
  expect((await disk.getEntryAi('trip'))?.category).toBe('idea')
  expect(status(id)).toBe('ambiguous')
  await apply(id,'trip')
  expect((await disk.getEntryAi('trip'))?.category).toBe('胶片')
  expect((await disk.getEntryAi('book'))?.category).toBe('idea')
})
it('soft delete and restore use the same selected id; cancellation and cross-owner calls do nothing',async()=>{
  const id=await propose({op:'deleteEntry',entryHint:'海边'},'把海边的那条移到回收站')
  await apply(id,'trip')
  expect((await disk.getEntry('trip'))?.deletedAt).toBeTruthy()
  expect((await disk.getEntry('book'))?.deletedAt).toBeFalsy()
  await get().resolveChatAction(id,'undo')
  expect((await disk.getEntry('trip'))?.deletedAt).toBeFalsy()
  const other=await propose({op:'renameEntry',text:'新标题'})
  setCurrentOwner('another-user')
  await apply(other)
  setCurrentOwner(owner)
  await get().resolveChatAction(other,'cancel')
  await apply(other)
  expect((await disk.getEntry('book'))?.title).toBe('海边书单')
})
it('binds a pronoun or ordinal only to previous citations and rejects ambiguous replacements',()=>{
  const query:ChatQuery={kind:'action',scope:null,keywords:[],action:{op:'deleteEntry',entryHint:'第二条'}}
  const last:ChatMessage={id:'reply',createdAt:when,role:'assistant',content:'两条',citedEntryIds:['book','trip']}
  const prior={id:'dialog',messages:[last],updatedAt:when}
  expect(noteProposal(query,get(),'删掉第二条',prior).action?.candidates.map(c=>c.entryId)).toEqual(['trip'])
  expect(noteProposal(query,get(),'删掉第二条').action).toBeUndefined()
  expect(noteProposal(query,get(),'不要删掉第二条',prior).action).toBeUndefined()
  expect(noteProposal({...query,action:{op:'replaceText',entryHint:'海边书单',oldText:'不存在',text:'九点'}},get(),'把不存在改成九点').action).toBeUndefined()
})
it('invalidates a preview after ordinary trash and recovery, even within one clock tick',async()=>{
  const id=await propose({op:'renameEntry',text:'旧预览'})
  await get().trashEntry('book')
  await get().recoverEntry('book')
  await apply(id)
  expect(status(id)).toBe('stale')
  expect((await disk.getEntry('book'))?.title).toBe('海边书单')
  const next=await propose({op:'renameEntry',text:'新预览'})
  await apply(next)
  expect(status(next)).toBe('done')
})
it('never uses an ordinal in the body as a prior citation, nor deletes a whole entry for a fragment',()=>{
  const prior={id:'dialog',messages:[{id:'reply',createdAt:when,role:'assistant' as const,content:'两条',citedEntryIds:['book','trip']}],updatedAt:when}
  const ask=(action:Intent,text:string)=>noteProposal({kind:'action',scope:null,keywords:[],action},get(),text,prior).action
  const action:Intent={op:'appendText',entryHint:'海边书单',text:'第二条规则'}
  expect(ask(action,'给海边书单追加「第二条规则」')?.candidates.map(c=>c.entryId)).toEqual(['book'])
  expect(ask({...action,entryHint:'第二条'},'给海边书单追加「第二条规则」')).toBeUndefined()
  expect(ask(action,'给海边书单追加一段你自己写的内容')).toBeUndefined()
  const deletion:Intent={op:'deleteEntry',entryHint:'海边书单'}
  for(const q of ['把海边书单里的最后一句删了','删掉海边书单最后一句','「删掉海边书单」','如何删掉海边书单？','如果删掉海边书单会怎样？']) {
    expect(ask(deletion,q)).toBeUndefined()
  }
})
it('uses an exact label over an alias, and requires an explicit choice for identical labels',async()=>{
  const [idea,reading]=get().categories
  const alias={...idea,aliases:['阅读']}
  const other={...reading,slug:'read-more'}
  await disk.saveCategory(alias)
  store.setState({categories:[alias,reading]})
  await propose({categoryLabel:'阅读'})
  expect(cards()[0].action?.toCategorySlug).toBe('reading')
  await disk.saveCategory(other)
  store.setState({categories:[alias,reading,other]})
  const id=await propose({categoryLabel:'阅读'})
  expect(cards()[1].action?.toCategorySlug).toBe('')
  await get().resolveChatAction(id,{entryId:'book',categoryLabel:'阅读',categorySlug:'read-more'})
  expect((await disk.getEntryAi('book'))?.category).toBe('read-more')
})
it('keeps whitespace in the literal replacement and restores the exact original',async()=>{
  const book={...note('book','海边书单'),parts:[{type:'text' as const,content:'A old B'}]}
  await disk.saveEntry(book)
  store.setState({entries:[book]})
  const id=await propose({op:'replaceText',oldText:' old ',text:' new '})
  await apply(id)
  expect((await disk.getEntry('book'))?.parts[0]).toMatchObject({content:'A new B'})
  await get().resolveChatAction(id,'undo')
  expect((await disk.getEntry('book'))?.parts).toEqual(book.parts)
})
it.each([false,true])('undo of first manual classification respects other category users (%s)',async(shared)=>{
  const book={...note('book','海边书单'),aiId:undefined}
  await db.entryAi.delete('ai-book')
  await disk.saveEntry(book)
  store.setState({entries:[book,get().entries[1]],aiByEntry:{trip:get().aiByEntry.trip}})
  const id=await propose({categoryLabel:'胶片'})
  await apply(id)
  expect((await disk.getEntryAi('book'))?.modelUsed).toBe('manual')
  if (shared) {
    await disk.saveEntryAi({...get().aiByEntry.trip,category:'胶片'})
    await disk.trashEntry('trip')
  }
  await get().resolveChatAction(id,'undo')
  expect(status(id)).toBe('undone')
  expect(await disk.getEntryAi('book')).toBeUndefined()
  expect(get().aiByEntry.book).toBeUndefined()
  expect((await disk.listCategories()).some(c=>c.label==='胶片')).toBe(shared)
  expect(get().categories.some(c=>c.label==='胶片')).toBe(shared)
})
it('a late automatic classification cannot overwrite a category confirmed in chat',async()=>{
  const id=await propose({categoryLabel:'阅读'})
  const started=deferred<void>()
  const result=deferred<EntryAi>()
  vi.spyOn(di.llm,'classify').mockImplementation(async()=>{ started.resolve();return result.promise })
  const job=get().processEntry('book',false)
  await started.promise
  await apply(id)
  result.resolve({...get().aiByEntry.book,id:'late-ai',category:'idea',version:99})
  await job
  expect((await disk.getEntryAi('book'))?.category).toBe('reading')
  expect(get().aiByEntry.book.category).toBe('reading')
  expect(await db.entryAi.get('late-ai')).toBeUndefined()
})
it.each([false,true])('late transcription merges by reference and respects manual corrections (%s)',async(edited)=>{
  const audio={type:'audio' as const,ref:'recording',transcript:'草稿',durationSec:2}
  const book=note('book','海边书单')
  const withAudio = {...book,parts:[...book.parts,audio]}
  await disk.saveEntry(withAudio)
  store.setState({entries:[withAudio, get().entries[1]]})
  const started=deferred<void>()
  const result=deferred<string>()
  vi.spyOn(di.storage,'getSettings').mockResolvedValue({...get().settings,keySource:'byok'})
  vi.spyOn(di.secrets,'get').mockResolvedValue('test')
  vi.spyOn(di.stt,'transcribe').mockImplementation(async()=>{started.resolve();return result.promise})
  vi.spyOn(di.llm,'classify').mockResolvedValue({...get().aiByEntry.book,id:'new-ai',version:4})
  store.setState({recomputeAggregate:async()=>{}})
  const job=get().processEntry('book',true)
  await started.promise
  const parts:Entry['parts']=[{type:'text',content:'保留新正文'},edited?{...audio,transcript:'人工修订'}:audio]
  await get().updateEntry('book',{parts})
  result.resolve('最终转写')
  await job
  const expected=[parts[0],{...audio,transcript:edited?'人工修订':'最终转写'}]
  expect((await disk.getEntry('book'))?.parts).toEqual(expected)
  expect(get().entries.find(e=>e.id==='book')?.parts).toEqual(expected)
})

it('withdraws image evidence, cached answers, embeddings and digests on local photo removal', async () => {
  const {contextForNotes}=await import('../contentRevision')
  const {chatAnswerCache}=await import('../chatHelpers')
  const {buildEmbeddingText}=await import('@/data/embeddings')
  const {scopeRange}=await import('@/domain/dateRange')
  const ai={...get().aiByEntry.book,summary:'消失的湖水',titleSuggestion:'消失的水鸟',mediaDescription:{images:'消失的灯塔'},tags:['消失的星光']}
  const day={id:'day',scope:{type:'day' as const,range:scopeRange('day',new Date(when))},entryIds:['book'],summary:'消失的月亮',createdAt:when,stale:false,modelUsed:'test'}
  await disk.saveEntryAi(ai)
  await disk.saveAggregate(day)
  await db.embeddings.put({entryId:'book',ownerId:owner,vector:[1],model:'dummy',updatedAt:when,textHash:'old'})
  store.setState({aiByEntry:{...get().aiByEntry,book:ai},aggregates:[day],online:false})
  const history={id:'c',updatedAt:when,rollingSummary:'消失的月亮',messages:[{role:'assistant' as const,content:'消失的灯塔',id:'a',createdAt:when,citedEntryIds:['book']}]}
  await get().updateEntry('book',{parts:[{type:'text',content:'保留正文'}]})
  const current=await disk.getEntryAi('book')
  expect(current?.mediaDescription).toBeUndefined()
  expect(current?.summary).toBeUndefined()
  expect(get().aiByEntry.book).toEqual(current)
  expect(buildEmbeddingText(get().entries[0],current)).not.toContain('消失')
  expect(await db.embeddings.get('book')).toBeUndefined()
  expect(await disk.getAggregate('day',day.scope.range)).toMatchObject({stale:true,summary:''})
  expect(chatAnswerCache.size).toBe(0)
  expect(JSON.stringify(contextForNotes(history,get().entries))).not.toContain('消失')
  expect(history.messages).toHaveLength(1)
  await disk.saveConversation(history)
  store.setState({online:true,conversation:history})
  const parse=vi.spyOn(di.llm,'parseChatIntent').mockResolvedValue({mode:'lookup',kind:'recall',keywords:['正文'],scope:null})
  const answer=vi.spyOn(di.llm,'answerChat').mockResolvedValue({answer:'保留正文',citedEntryIds:['book']})
  await get().sendMessage('书单的正文是什么')
  expect(answer).toHaveBeenCalledOnce()
  expect(JSON.stringify([parse.mock.calls,answer.mock.calls])).not.toContain('消失')
})
it('keeps curated titles, summaries and tags but not obsolete visual analysis after deleting a photo', async()=>{
  const original=get().aiByEntry.book
  await disk.saveEntryAi({...original,mediaDescription:{images:'old'}})
  await get().updateEntryAi('book',{summary:'手改',titleSuggestion:'手写标题',tags:['手写']})
  await get().updateEntry('book',{parts:[{type:'text',content:'新文'}]})
  expect(await disk.getEntryAi('book')).toMatchObject({summary:'手改',titleSuggestion:'手写标题',tags:['手写']})
  expect((await disk.getEntryAi('book'))?.mediaDescription).toBeUndefined()
})
it('discards an in-flight answer and its sources when an image is removed',async()=>{
  const result=deferred<{answer:string;citedEntryIds:string[]}>()
  const started=deferred<void>()
  vi.spyOn(di.llm,'parseChatIntent').mockResolvedValue({mode:'lookup',kind:'recall',keywords:['海边书单'],scope:null})
  vi.spyOn(di.llm,'answerChat').mockImplementation(async()=>{started.resolve();return result.promise})
  const pending=get().sendMessage('海边书单的配图里有什么？')
  await started.promise
  await get().updateEntry('book',{parts:[{type:'text',content:'保留正文'}]})
  result.resolve({answer:'已经撤回的图片',citedEntryIds:['book']})
  await pending
  const msg=get().conversation!.messages.at(-1)!
  expect(msg.error).toBe(true)
  expect(msg.sources).toBeUndefined()
  expect(msg.content).not.toContain('已经撤回')
})
it('preserves prior manual edits written after classification by an older version of the editor',async()=>{
  const ai={...get().aiByEntry.book,version:2,createdAt:'2026-11-04T00:00:00Z',titleSuggestion:'手工标题',
    summary:'手工总结',tags:['手写'],mediaDescription:{images:'已删除的图'}}
  await disk.saveEntryAi(ai)
  await get().updateEntry('book',{parts:[{type:'text',content:'原文'}]})
  expect(await disk.getEntryAi('book')).toMatchObject({titleSuggestion:'手工标题',summary:'手工总结',tags:['手写']})
  expect((await disk.getEntryAi('book'))?.mediaDescription).toBeUndefined()
})

it('按当前可见且唯一的来源顺序解析第二条，不对已隐藏的记录执行旧操作', async () => {
  const query: ChatQuery = { kind: 'action', scope: null, keywords: [], action: { op: 'deleteEntry', entryHint: '第二条' } }
  const last: ChatMessage = { id: 'answer', createdAt: when, role: 'assistant', content: '几条相关记录',
    citedEntryIds: ['gone', 'book', 'book', 'trip'] }
  const prior = { id: 'dialog', messages: [last], updatedAt: when }
  expect(noteProposal(query, get(), '删掉第二条', prior).action?.candidates.map(c => c.entryId)).toEqual(['trip'])
  const id = await propose({ op: 'renameEntry', text: '旧预览' })
  await disk.setEntryPrivate!('book', true)
  await apply(id)
  expect((await disk.getEntry('book'))?.title).toBe('海边书单')
  expect(status(id)).toBe('notFound')
})

it('笔记转为私密后，后续请求不再引用旧回答、标题或对话摘要', async () => {
  const marker = '只在私密里可见'
  const last: ChatMessage = { id: 'answer', createdAt: when, role: 'assistant', content: marker + '（见 book）',
    trace: { recalled: [{ id: 'book', label: marker }] }, sources: [{ id: 'book', excerpt: marker }] }
  const conversation = { id: 'dialog', messages: [last], updatedAt: when, rollingSummary: marker }
  await disk.saveConversation(conversation)
  store.setState({ conversation })
  expect(await get().moveToPrivate('book')).toBe(true)
  const parse = vi.spyOn(di.llm, 'parseChatIntent').mockResolvedValue({ mode: 'conversation', kind: 'recall', keywords: [], scope: null })
  const answer = vi.spyOn(di.llm, 'answerChat').mockResolvedValue({ answer: '你好', citedEntryIds: [] })
  await get().sendMessage('你好')
  expect(answer).toHaveBeenCalledOnce()
  expect(JSON.stringify([parse.mock.calls, answer.mock.calls])).not.toContain(marker)
})

it('从回答保存的记录有可读标题，重新打开对话也能找到同一条记录', async () => {
  const last: ChatMessage = { id: 'reply', role: 'assistant', content: '散步的声音地图\n风声与潮水', createdAt: when }
  const conversation = { id: 'saved', messages: [last], updatedAt: when }
  await disk.saveConversation(conversation)
  store.setState({ conversation, online: false })
  const id = await get().saveChatNote(last.content, last)
  expect((await disk.getEntry(id))?.title).toBe('散步的声音地图')
  get().newConversation()
  await get().loadConversation('saved')
  expect(get().conversation?.messages[0].savedEntryId).toBe(id)
})

it('旧引用不再可见时，用户仍可续写不依赖它的新话题', async () => {
  const prior: ChatMessage = { id: 'old', createdAt: when, role: 'assistant', content: '不可见的那条', citedEntryIds: ['missing'] }
  const question: ChatMessage = { id: 'q', createdAt: when, role: 'user', content: '讲个故事' }
  const partial: ChatMessage = { id: 'reply', createdAt: when, role: 'assistant', content: '第一段。', interrupted: 'network', replyToMessageId: 'q' }
  const conversation = { id: 'retry', messages: [prior, question, partial], updatedAt: when }
  await disk.saveConversation(conversation)
  store.setState({ conversation })
  vi.spyOn(di.llm, 'parseChatIntent').mockResolvedValue({ kind: 'recall', mode: 'conversation', keywords: [], scope: null })
  const answer = vi.spyOn(di.llm, 'answerChat').mockResolvedValue({ answer: '下一段。', citedEntryIds: [] })
  await get().retryChat('reply', 'continue')
  expect(get().conversation?.messages.at(-1)?.content).toBe('第一段。下一段。')
  expect(JSON.stringify(answer.mock.calls)).not.toContain('不可见的那条')
})
