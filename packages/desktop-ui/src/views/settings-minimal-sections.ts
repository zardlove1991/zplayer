// 极简构建设置页分区白名单：只有四项（源管理 / 播放 / 外观 / 关于）。
// 深链 resolver 遇到未知值一律回退源管理（/sources 重定向也落在 content-sources）。
export const MINIMAL_SETTINGS_SECTIONS = ['content-sources', 'playback', 'appearance', 'about'] as const

export type MinimalSettingsSection = (typeof MINIMAL_SETTINGS_SECTIONS)[number]

export function resolveMinimalSettingsSection(value: unknown): MinimalSettingsSection {
  if (typeof value === 'string' && (MINIMAL_SETTINGS_SECTIONS as readonly string[]).includes(value))
    return value as MinimalSettingsSection
  return 'content-sources'
}