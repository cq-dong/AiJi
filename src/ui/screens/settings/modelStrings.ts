export const modelZh = {
  'settings.model.clearOnSave': 'Key 留空，保存会清除已存的 Key。',
  'settings.model.testSaved': '留空保留已保存的密钥',
  'settings.model.removeKey': '保存时移除已存密钥',
  'settings.model.newHost': '服务地址已更改，请填写该服务的密钥。',
  'settings.model.modeImmediate': '切换后立即生效',
  'settings.model.connected': '连接成功',
} as const

export const modelEn = {
  'settings.model.clearOnSave': 'Saving a blank key removes the saved key.',
  'settings.model.testSaved': 'Leave blank to keep your key',
  'settings.model.removeKey': 'Remove saved key on save',
  'settings.model.newHost': 'The endpoint changed. Enter a key for the new service.',
  'settings.model.modeImmediate': 'Applies immediately',
  'settings.model.connected': 'Connected',
} satisfies Record<keyof typeof modelZh, string>
