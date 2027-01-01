import { expect, it } from 'vitest'
import { citationScope, historyText } from '../chatReferences'

const id = 'eb9feecb-4150-4948-8424-92e9fd48d175'
const note = { id, createdAt: '', categorySlug: '', tags: [], textExcerpt: '闲谈' }
it('只在引用位置恢复当前请求的笔记标识，保留代码示例和网址', () => {
  const { wire, restore } = citationScope([note])
  expect(JSON.stringify(wire)).not.toContain(id)
  const ref = wire[0].id
  const code = '示例\n```txt\nkey=' + ref + '\nsecond=aji_ref99\n```\nhttps://example.com/' + ref
  expect(restore(code)).toBe(code)
  expect(restore('根据（见 ' + ref + '）。')).toBe('根据（见 ' + id + '）。')
  expect(restore('结果 ' + ref, true)).toBe('结果')
  expect(restore('结果（见 aji_ref77）')).toBe('结果')
  expect(historyText({ id: 'a', content: '原文（见 ' + id + '）', createdAt: '', role: 'assistant',
    trace: { recalled: [{ id, label: '已清除的旧内容' }] } }, [{
      id, title: '书单', createdAt: '', updatedAt: '', parts: [], status: 'ready',
    }])).toBe('原文《书单》')
})
