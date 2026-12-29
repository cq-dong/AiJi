import type { MediaAnchor } from '@/domain/types'
import type { I18nKey } from './index'

export function mediaLabelKey(media: MediaAnchor): I18nKey {
  if (media.kind === 'caption') return 'media.caption'
  if (media.kind === 'transcript') return 'media.transcript'
  if (media.group === 'videos') return media.ref ? 'media.aiVideo' : 'media.aiVideos'
  return media.ref ? 'media.aiImage' : 'media.aiImages'
}
