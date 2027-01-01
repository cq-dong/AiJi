export const bookmarkZh = {
  'detail.bookmarks': '录音书签',
  'detail.playBookmark': '从 {time} 播放',
} as const

export const bookmarkEn = {
  'detail.bookmarks': 'Recording bookmarks',
  'detail.playBookmark': 'Play from {time}',
} as const satisfies Record<keyof typeof bookmarkZh, string>
