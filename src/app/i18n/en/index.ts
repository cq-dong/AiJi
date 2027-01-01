import { libraryEn } from '@/ui/screens/library/strings'
import { reviewEn } from '@/ui/screens/review/strings'
import { bookmarkEn } from '@/ui/screens/detail/bookmarkStrings'
import { focusEn } from '@/ui/screens/chat/focusStrings'
import { searchFocusEn } from '@/ui/screens/search/focusStrings'
import { timelineEn } from '@/ui/screens/home/strings'
import { detailFolioEn } from '@/ui/screens/detail/strings'
import { captureFolioEn } from '@/ui/screens/capture/strings'
import { folioEn } from '@/ui/folio/strings'
import { privateEn } from '@/ui/screens/private/strings'
import { actionEn } from '@/ui/screens/chat/actionStrings'
import { modelEn } from '@/ui/screens/settings/modelStrings'
import { planEn } from '@/ui/screens/settings/planStrings'
import { highlightEn } from '@/ui/screens/detail/highlightStrings'
import { shellEn } from '@/ui/screens/chat/chatShellStrings'
import { bubbleEn } from '@/ui/screens/chat/bubbleStrings'
import type { I18nKey } from '../zh'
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

const merged = {
  ...libraryEn, ...reviewEn, ...bookmarkEn, ...focusEn, ...searchFocusEn, ...privateEn, ...timelineEn, ...detailFolioEn, ...captureFolioEn, ...folioEn, ...common, ...highlightEn, ...shellEn, ...bubbleEn, ...actionEn, ...home, ...capture, ...detail, ...quote, ...categories, ...summary, ...search,
  ...settings, ...modelEn, ...planEn, ...onboarding, ...chat, ...login, ...drafts, ...trash, ...reminders, ...feedback,
}

// 类型强制：en 的 key 集合必须 == zh。缺 key / 多 key / key 打错都 typecheck 挂。
export const en: Record<I18nKey, string> = merged
