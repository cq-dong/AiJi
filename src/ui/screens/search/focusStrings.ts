export const searchFocusZh = {
  'search.focus.enter': '选择记录，一起问 AI',
  'search.focus.selected': '已选 {count}/{limit}',
  'search.focus.review': '已选记录 · {count}',
  'search.focus.view': '查看「{title}」',
  'search.focus.remove': '取消选择「{title}」',
  'search.focus.clear': '清空选择',
  'search.focus.exit': '退出选择',
  'search.focus.ask': '一起问 AI',
  'search.focus.hint': '换个关键词也能继续选',
  'search.focus.limit': '已选满 {limit} 条，可取消后再选',
  'search.focus.failed': '暂时无法打开对话，请核对已选记录后重试。',
} as const

export const searchFocusEn = {
  'search.focus.enter': 'Select notes to ask AI',
  'search.focus.selected': '{count}/{limit} selected',
  'search.focus.review': 'Selected notes · {count}',
  'search.focus.view': 'View “{title}”',
  'search.focus.remove': 'Deselect “{title}”',
  'search.focus.clear': 'Clear selection',
  'search.focus.exit': 'Cancel',
  'search.focus.ask': 'Ask AI',
  'search.focus.hint': 'Keep selecting across searches',
  'search.focus.limit': '{limit} selected. Remove one to add another.',
  'search.focus.failed': 'Couldn’t open the chat. Check your selection and try again.',
} as const satisfies Record<keyof typeof searchFocusZh, string>
