// en/home.ts — keys must match zh/home.ts exactly (Record<I18nKey,string> enforced in en/index.ts).
export const home = {
  // home H1 brand title (distinct from nav.home "Timeline")
  'home.title': 'Journal',

  // home empty state
  'home.empty.title': 'What’s on your mind?',
  'home.empty.subtitle': 'Start with a line, a voice note, or a photo.',
  'home.empty.card': 'Make a quote card',
  'home.empty.action': 'Jot',
  'home.loadMore': 'Load more',

  // home header (the count stays in its own styled span)
  'home.header.unit': 'items',

  // timeline card
  'home.card.untitled': 'Untitled',
  'home.card.status.failed.left': 'Transcribed · classify failed',
  'home.card.status.failed.right': 'Failed',
  'home.card.status.offline.left': 'Saved · retry when online',
  'home.card.status.offline.right': 'Offline · pending',
  'home.card.status.processing.left': 'AI classifying · transcribed',
  'home.card.status.processing.right': 'Processing',

  // home top banners
  'home.banner.saved': 'Saved · AI classifying…',
  'home.banner.fail.title': 'AI processing failed',
  'home.banner.fail.subtitle': 'Network or model error. Entry saved.',
  'home.banner.offline': 'Offline · retry when online',
  'home.banner.refresh': 'AI done · refreshing',

  // 下拉刷新指示器（Batch 8 进度环文案）
  'home.ptr.pull': 'Pull to refresh',
  'home.ptr.release': 'Release to refresh',

  // P-D proactive companion card (CompanionCard): template fallback when LLM greeting fails + aria
  'home.companion.fallback': 'Anything on your mind to jot down?',
  'home.companion.aria': 'Companion greeting, tap to open chat',
  'home.companion.close': 'Dismiss greeting',
  'home.companion.avatar': 'Ji',

  // P-F weekly review (2026-10-04): CompanionCard weekly variant — replaces the greeting
  // when last week's aggregate is unread; tapping the card opens /summary.
  'home.weeklyReview.title': 'Weekly review',
  'home.weeklyReview.cta': 'View full review',

  // Q6 ③ OPFS quota banner (2026-10-05): warning card under CompanionCard when
  // usage/quota ≥80%; × dismisses for the day (reappears next day).
  // {pct} is passed by the caller as Math.round(ratio*100).
  'home.quota.body': 'Local storage is {pct}% full — new photos and videos may not fit. Empty the trash to free up space',
  'home.quota.dismiss': 'Got it',

  // 5th nav tab (common has no nav.reminders)
  'nav.reminders': 'Reminders',

  // shared · relative day words (common only has today/yesterday)
  'comp.rel.tomorrow': 'Tomorrow',
  'comp.rel.dayAfter': 'Day after',
  'comp.rel.saturday': 'Saturday',

  // shared · entry modality labels
  'comp.modality.multi': 'Mixed',
  'comp.modality.text': 'Text',
  'comp.modality.audio': 'Audio',
  'comp.modality.image': 'Photo',
  'comp.modality.video': 'Video',

  // shared · avatar placeholder
  'comp.avatar.me': 'Me',

  // shared · FAB
  'comp.fab.startCapture': 'Start capture',
  'comp.fab.quickVoice': 'Voice quick capture',

  // shared · top bar (AppShell)
  'comp.topbar.askAi': 'Ask AI',

  // shared · reminder creator / popup / firing popup
  'comp.reminder.header.create': 'AI detected · to-do',
  'comp.reminder.header.edit': 'Edit reminder',
  'comp.reminder.submit.create': 'Create to-do',
  'comp.reminder.submit.edit': 'Save changes',
  'comp.reminder.contentLabel': 'Reminder',
  'comp.reminder.timeLabel': 'Time',
  'comp.reminder.custom': 'Custom',
  'comp.reminder.ignore': 'Ignore',
  'comp.reminder.popup.aria': 'Confirm reminder',
  'comp.reminder.firing.aria': 'Reminder firing',
  'comp.reminder.firing.title': 'Reminder',
  'comp.reminder.firing.snooze': 'Snooze 10 min',
}
