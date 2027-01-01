export const timelineZh = {
  'home.star': '收藏「{title}」',
  'home.unstar': '取消收藏「{title}」',
  'home.meeting.pending': '会议录音 · 待识别',
  'home.meeting.label': '会议录音',
  'home.meeting.processing': '正在区分发言人',
  'home.meeting.failed': '会议录音已保留 · 点开重试',
  'home.meeting.count': '{n} 人',
  'home.timeline.count': '{count} 条记录',
  'home.timeline.one': '1 条记录',
  'home.timeline.today': '回到今天',
  'home.timeline.issues': '待处理',
} as const

export const timelineEn = {
  'home.star': 'Add “{title}” to favorites',
  'home.unstar': 'Remove “{title}” from favorites',
  'home.meeting.pending': 'Meeting · Awaiting transcription',
  'home.meeting.label': 'Meeting',
  'home.meeting.processing': 'Identifying speakers',
  'home.meeting.failed': 'Audio saved · Open to retry',
  'home.meeting.count': '{n} speakers',
  'home.timeline.count': '{count} entries',
  'home.timeline.one': '1 entry',
  'home.timeline.today': 'Back to today',
  'home.timeline.issues': 'Needs attention',
} satisfies Record<keyof typeof timelineZh, string>
