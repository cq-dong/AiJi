export const timelineZh = {
  'home.timeline.count': '{count} 条记录',
  'home.timeline.one': '1 条记录',
  'home.timeline.today': '回到今天',
  'home.timeline.issues': '待处理',
} as const

export const timelineEn = {
  'home.timeline.count': '{count} entries',
  'home.timeline.one': '1 entry',
  'home.timeline.today': 'Back to today',
  'home.timeline.issues': 'Needs attention',
} satisfies Record<keyof typeof timelineZh, string>
