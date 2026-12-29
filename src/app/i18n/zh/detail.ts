// detail 屏文案。key 前缀 detail.
// helpers.ts 的格式化函数（formatTitle/relativeTime/partTypeLabel）也读本片段——
// 它们是非组件，用 t()（@/app/i18n）而非 useT()；组件渲染时调用它们会随 useT 重渲刷新。
export const detail = {
  // helpers.formatTitle：月日 时:分（数值经插值传入）。
  'detail.titleFormat': '{m}月{d}日 {hh}:{mm}',
  // helpers.relativeTime
  'detail.justNow': '刚刚',
  'detail.minutesAgo': '{min}分钟前',
  'detail.hoursAgo': '{hr}小时前',
  'detail.daysAgo': '{day}天前',
  // helpers.partTypeLabel / PartView.mediaTypeLabel 共用
  'detail.partType.text': '文本',
  'detail.partType.audio': '语音',
  'detail.partType.image': '图片',
  'detail.partType.video': '视频',

  // AiPanel：FacetChips
  'detail.facets': '侧面',
  'detail.facet.mood': '情绪·{value}',
  'detail.facet.place': '地点·{value}',
  'detail.facet.project': '项目·{value}',
  'detail.facet.event': '事件·{value}',
  'detail.facet.person': '人物·{value}',
  // AiPanel：ReadyBody 标签
  'detail.category': '类别',
  'detail.tags': '标签',
  'detail.title': '标题',
  'detail.aiSuggestedTitle': 'AI 建议标题',
  'detail.saveFailed': '保存失败，改动仍在，可以重试。',
  'detail.summary': '摘要',
  'detail.reprocess': '重处理',
  // AiPanel：多模态理解子卡标签（独立分区展示，不再拼进摘要段尾）
  'detail.mediaImages': '图片内容',
  'detail.mediaVideos': '视频内容',
  // AiPanel：ProcessingBody
  'detail.aiProcessing': 'AI 处理中…',
  'detail.processingHint': '正在分类 · 已转写',
  'detail.processingHint2': '类别 / 标签 / 侧面 由 AI 自动涌现',
  // AiPanel：FailedBody（.includes 检查的是原始 error 文本，不本地化；仅输出文案本地化）
  'detail.fail.noKey': '请在「设置 → 模型与服务 → 图文模型」填写 API Key 后重试。',
  'detail.fail.image': '图片或视频帧未能识别，原记录已保存。请重试，或在「设置 → 模型与服务」检查图文模型是否支持图片输入。',
  'detail.fail.emptyText': '条目无可用文本，点「手动编辑」补转写文本后重试',
  'detail.fail.reason': '原因：{error}',
  'detail.fail.network': '网络或模型异常，原始条目已保存',
  'detail.failed': '处理失败',
  'detail.manualEdit': '手动编辑',
  'detail.aiPanelTitle': 'AI 处理',
  'detail.noAiResult': '暂无 AI 处理结果',
  // 上送行（PRD trust pack t1 隐私标识）：仅渲染已记录事实 modelUsed，不推断。
  'detail.uploadLine': '文本与转写已上送 {model}',
  'detail.uploadMediaSuffix': '。语音由转写服务处理，图片和视频帧由处理时配置的 AI 模型识别。',

  // PartView：媒体不可用（样例）态 + aria
  'detail.aria.zoomImage': '缩放图片',
  'detail.audioUnavailable': '音频暂不可用',
  'detail.aria.pause': '暂停',
  'detail.aria.play': '播放',
  'detail.imageUnavailable': '图片暂不可用',
  'detail.videoUnavailable': '视频暂不可用',
  'detail.locationNone': '地点：未记录（设置中可开启）',

  // index.tsx
  'detail.aria.more': '更多',
  'detail.aria.deletePart': '删除片段',
  'detail.aria.editText': '编辑文本',
  'detail.aria.editReminder': '编辑提醒',
  // AiEditSheet
  'detail.editAiTitle': '编辑 AI 处理',
  'detail.noTitle': '无标题',
  'detail.noSummary': '无摘要',
  'detail.uncategorized': '未分类',
  'detail.tagsPlaceholder': '用逗号分隔',
  // PartsEditSheet
  'detail.transcript': '转写文本',
  'detail.noTranscript': '无转写',
  'detail.rawMediaNotEditable': '原始媒体不可编辑',
  // ConfirmDeleteDialog
  'detail.moveToTrash': '移到回收站',
  'detail.trashConfirmDesc': '移到回收站？30 天内可在回收站恢复。',
  // formatSaveFeedback（非组件函数，用 t()）
  'detail.exportFailReason': '导出失败：{error}',
  'detail.exportFail': '导出失败',
  'detail.shared': '已分享',
  'detail.savedTo': '已保存到 {path}',
  'detail.savedToDefault': '已保存到 文档/AiJi/',
  'detail.downloadedToBrowser': '已下载到浏览器下载目录',
  'detail.exported': '已导出',
  // ExportConfirmSheet
  'detail.exportConfirm': '导出确认',
  'detail.aria.exportConfirm': '导出确认',
  'detail.exportScope': '导出范围',
  'detail.thisEntry': '本条目',
  'detail.mediaCount': '媒体数',
  'detail.mediaCountValue': '{count} 个',
  'detail.fileName': '文件名',
  'detail.saveLocation': '保存位置',
  'detail.locShare': '系统分享面板（可选保存到任意位置）',
  'detail.locDocs': '文档/AiJi/（文件管理器可见）',
  'detail.locBrowser': '浏览器下载目录',
  'detail.confirmExport': '确认导出',
  // MoreSheet
  'detail.copiedToClipboard': '已复制到剪贴板',
  'detail.shareFail': '分享失败',
  'detail.shareWith': '分享…',
  'detail.moreActions': '更多操作',
  'detail.export': '导出',
  'detail.exporting': '导出中…',
  // Detail 主屏
  'detail.entryDetail': '条目详情',
  'detail.notFoundTitle': '条目不存在',
  'detail.notFoundSubtitle': '该条目可能已被删除',
  'detail.backToHome': '返回首页',
  'detail.viewRecord': '记录',
  'detail.viewSource': '原态',
  'detail.reminderSet': '已设提醒',
  'detail.deleteFailed': '删除失败，条目仍保留，请重试。',
  'detail.partChanged': '该片段已发生变化，改动仍保留，请复制后重新打开编辑。',
  'detail.aiLoadFailed': 'AI 结果读取失败，请重试。',
  'detail.reprocessFailed': '重处理未完成，原始记录仍保留，请重试。',
  'detail.deleting': '删除中…',
  'detail.playFailed': '暂时无法播放，请重试。',
  'detail.editConflict': '记录已在其他位置更新，你的改动仍保留，请复制后重新编辑。',
  'detail.saving': '保存中…',
  'detail.editDraftRecovered': '已恢复未保存的编辑。',
  'detail.editDraftNotice': '关闭会保留编辑，取消会丢弃改动。',
  'detail.editDraftStorageFailed': '编辑副本未能保存，刷新或离开可能丢失改动。请先保存记录或复制文本。',
  'detail.editDraftReadFailed': '未能读取上次编辑副本，请稍后重试。',
  'detail.editDraftCleanupFailed': '记录已保存，但编辑副本未能清除；再次打开时可能仍会提示恢复。',
  'detail.editDraftDiscardFailed': '编辑副本未能清除，改动仍保留，请重试。',
  'detail.deletePartFailed': '删除失败，片段仍保留，请重试。',
} as const
