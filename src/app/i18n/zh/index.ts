import { libraryZh } from '@/ui/screens/library/strings'
import { reviewZh } from '@/ui/screens/review/strings'
import { bookmarkZh } from '@/ui/screens/detail/bookmarkStrings'
import { focusZh } from '@/ui/screens/chat/focusStrings'
import { searchFocusZh } from '@/ui/screens/search/focusStrings'
import { timelineZh } from '@/ui/screens/home/strings'
import { detailFolioZh } from '@/ui/screens/detail/strings'
import { captureFolioZh } from '@/ui/screens/capture/strings'
import { folioZh } from '@/ui/folio/strings'
import { privateZh } from '@/ui/screens/private/strings'
import { actionZh } from '@/ui/screens/chat/actionStrings'
import { modelZh } from '@/ui/screens/settings/modelStrings'
import { planZh } from '@/ui/screens/settings/planStrings'
import { highlightZh } from '@/ui/screens/detail/highlightStrings'
import { shellZh } from '@/ui/screens/chat/chatShellStrings'
import { bubbleZh } from '@/ui/screens/chat/bubbleStrings'
import { common } from './common'
import { home } from './home'
import { capture } from './capture'
import { quote } from './quote'
import { detail } from './detail'
import { categories } from './categories'
import { summary } from './summary'
import { search } from './search'
import { settings } from './settings'
import { onboarding } from './onboarding'
import { chat } from './chat'
import { login } from './login'
import { drafts } from './drafts'
import { trash } from './trash'
import { reminders } from './reminders'
import { feedback } from './feedback'

export const zh = {
  ...libraryZh, ...reviewZh, ...bookmarkZh, ...focusZh, ...searchFocusZh, ...privateZh, ...timelineZh, ...detailFolioZh, ...captureFolioZh, ...folioZh, ...common, ...highlightZh, ...shellZh, ...bubbleZh, ...actionZh, ...home, ...capture, ...detail, ...quote, ...categories, ...summary, ...search,
  ...settings, ...modelZh, ...planZh, ...onboarding, ...chat, ...login, ...drafts, ...trash, ...reminders, ...feedback,
} as const

export type I18nKey = keyof typeof zh
