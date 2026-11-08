// 桌面设置页 section 白名单：默认值、深链解析与向 VideoDataSettings 等子组件透传的
// section id 共用同一份来源，避免白名单在多处漂移。旧 `discover` 已从白名单移除，
// 解析返回 null 时由调用方回退到默认分区（外观设置）。
export const SETTINGS_SECTIONS = [
  'sources', 'rule-debug', 'appearance', 'shortcuts', 'wallpaper', 'sync', 'config-qr', 'tmdb', 'playback', 'video-data',
  'music', 'novel', 'novel-data', 'cache', 'ai', 'pan', 'torrent', 'magnet-search', 'tvbox', 'news', 'emby', 'share', 'extension-bridge', 'network', 'about',
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export function resolveSettingsSection(value: unknown): SettingsSection | null {
  if (typeof value !== 'string') return null
  // 兼容旧版「聚合插件」独立设置页深链。
  const section = value === 'aggregate-plugin' ? 'sync' : value
  return (SETTINGS_SECTIONS as readonly string[]).includes(section) ? section as SettingsSection : null
}
