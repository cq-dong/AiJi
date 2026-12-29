// Only a complete identifying phrase can refer to prior results. A title such
// as “第二条街” or a number in the replacement text is never a result position.
export function noteReference(hint: string): 'all' | 'last' | number | undefined {
  const s = hint.trim().toLowerCase()
  const zh = s.replace(/\s/g, '').replace(/^(?:刚才|刚刚|上面|前面|之前)(?:提到|说|找到|引用|显示)?的?/, '')
  const en = s.replace(/^the /, '')
  if (/^(?:它|[这那上]一?[条篇个份](?:笔记|记录|记忆|条目)?)$/.test(zh) ||
      /^(?:it|this|that|(?:this|that|previous) (?:one|note|entry|result))$/.test(en)) return 'all'
  if (/^最后一[条篇个份](?:笔记|记录|记忆|条目)?$/.test(zh) || /^last (?:one|note|entry|result)$/.test(en)) return 'last'
  const n = /^第([一二三四五六七八九十两\d]+)[条篇个份](?:笔记|记录|记忆|条目)?$/.exec(zh)?.[1]
  if (n) return /^\d+$/.test(n) ? Number(n) : n === '两' ? 2 : '〇一二三四五六七八九十'.indexOf(n)
  const ordinal = /^(first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)) (?:one|note|entry|result)$/.exec(en)?.[1]
  if (ordinal) return /^\d/.test(ordinal) ? parseInt(ordinal, 10) : ['','first','second','third','fourth','fifth'].indexOf(ordinal)
}
