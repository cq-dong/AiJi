import { expect, it } from 'vitest'
import { columnWidths, photoRun } from './layout'
import type { EntryPart } from '@/domain/types'

it('does not reorder prose, audio, actual videos or legacy photos',()=>{
  const a={type:'video' as const,ref:'a',durationSec:0}
  const parts:EntryPart[]=[a,{...a,ref:'b',durationSec:1,mime:'image/jpeg'},
    {type:'text',content:'原位'},a,{type:'audio',ref:'r',durationSec:9},a,{...a,mediaType:'video'}]
  expect(parts.map((_,i)=>photoRun(parts,i).map(item=>item.index))).toEqual([[0,1],[1],[],[3],[],[5],[]])
})
it('pairs portraits at equal heights and keeps wide photos, scans and lone images intact',()=>{
  expect(columnWidths([.6,.9,2,.25,.82])).toEqual([.6/1.5,1-.6/1.5,1,1,1])
  expect(columnWidths([.7,.7],true)).toEqual([1,1])
  expect(columnWidths([1.4,1,1,.9])).toEqual([1,.5,.5,1])
})
