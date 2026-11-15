// 桌面设置页 section 白名单：默认值、深链解析与向 VideoDataSettings 等子组件透传的
// section id 共用同一份来源，避免白名单在多处漂移。旧 `discover` 已从白名单移除，
// 解析返回 null 时由调用方回退到默认分区（外观设置）。
import type { DesktopCapabilities } from '../platform/types'
export const SETTINGS_SECTIONS = [
  'sources', 'rule-debug', 'home', 'appearance', 'shortcuts', 'wallpaper', 'sync', 'config-qr', 'tmdb', 'playback', 'video-data',
  'music', 'novel', 'novel-data', 'cache', 'ai', 'pan', 'torrent', 'magnet-search', 'tvbox', 'news', 'emby', 'share', 'extension-bridge', 'network', 'about',
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export function resolveSettingsSection(value: unknown): SettingsSection | null {
  if (typeof value !== 'string') return null
  // 兼容旧版「聚合插件」独立设置页深链。
  const section = value === 'aggregate-plugin' ? 'sync' : value
  return (SETTINGS_SECTIONS as readonly string[]).includes(section) ? section as SettingsSection : null
}

// ── P4 发布门槛（ADR 0004 第 9 条）：死 section 按 capability 过滤 ──
// 「哪个 section 依赖哪个平台 capability」唯一事实源。Electron 全量 26 项不变；
// Tauri 壳（legacyServices=false，P5 前高级服务未接线）隐藏 6+2 项（用户拍板）：
// torrent/share/pan/extension-bridge/tvbox/wallpaper 六项深度依赖 legacy 通道，
// shortcuts 依赖 globalShortcuts（P4 Task 4 接入后自动恢复），cache 依赖 videoCache
// （P4 Task 3 接入后自动恢复）。network 保留展示（DoH 半残可看）；ai/news/emby/
// magnet-search/sync 均不依赖死通道（复核过消费面）。

export type SettingsSectionRequires = 'legacyServices' | 'globalShortcuts' | 'videoCache'

export type SettingsCapabilitySet = Pick<DesktopCapabilities, SettingsSectionRequires>

/** section → 依赖的 capability；不在表里的 section 恒可用。 */
export const SECTION_REQUIRES: Partial<Record<SettingsSection, SettingsSectionRequires>> = {
  shortcuts: 'globalShortcuts',
  wallpaper: 'legacyServices',
  pan: 'legacyServices',
  torrent: 'legacyServices',
  tvbox: 'legacyServices',
  share: 'legacyServices',
  'extension-bridge': 'legacyServices',
  cache: 'videoCache',
}

export function isSectionAvailable(
  section: SettingsSection,
  caps: SettingsCapabilitySet,
): boolean {
  const req = SECTION_REQUIRES[section]
  return !req || caps[req] === true
}
