import type { reminders as zh } from '../zh/reminders'

export const reminders = {
  'reminders.overdue': 'Overdue',
  'reminders.later': 'Later',
  'reminders.history': 'History',
  'reminders.missedCount': '{count} missed',
  'reminders.note': 'View note',
  'reminders.notes': 'Linked notes',
  'reminders.noteCount': 'Notes ({count})',
  'reminders.numberedNote': 'Note {n}',
  'reminders.snoozed': 'Snoozed',
  'reminders.noTime': 'No time set',
  'reminders.empty.hint': 'Tap “New reminder” to add a task and choose a time.',
  'reminders.updateFailed': 'Couldn’t update this reminder. Try again.',
} satisfies Record<keyof typeof zh, string>
