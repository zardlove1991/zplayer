// 桌面设置页 section 白名单：默认值、深链解析与向 VideoDataSettings 等子组件透传的
// section id 共用同一份来源，避免白名单在多处漂移。旧 `discover` 已从白名单移除，
// 解析返回 null 时由调用方回退到默认分区。
//
// 整合（2026-11-20 spec）：26 项 → 13 项（7 hub + 6 独立）。旧 id 经 SECTION_ALIASES
// 永久解析到 hub + tab；未迁移的旧 id 仍是 canonical（随阶段推进移入别名表）。
// hub 注册表用懒加载组件：本文件被 node 环境测试文件（node 环境）导入，
// 静态 import .vue 会拖入 naive-ui 模块顶层 window 引用。
import type { Component } from 'vue'
import {
  BugOutline, ExtensionPuzzleOutline, ServerOutline, TvOutline,
  ShareSocialOutline, QrCodeOutline, CloudUploadOutline,
  SparklesOutline, CloudOutline,
  ColorPaletteOutline, ImagesOutline, HomeOutline,
  PlayCircleOutline, KeyOutline, CloudDownloadOutline, SearchOutline,
  BookOutline, FolderOpenOutline,
} from '@vicons/ionicons5'
import type { DesktopCapabilities } from '../platform/types'

export const SETTINGS_SECTIONS = [
  'content-sources',
  'appearance-home', 'shortcuts', 'sync-share', 'integrations', 'playback-meta', 'video-data',
  'music', 'magnet', 'novel-reader', 'cache', 'network', 'about',
] as const

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

export type SettingsSectionRequires = 'legacyServices' | 'globalShortcuts' | 'videoCache' | 'share' | 'localFiles' | 'tvbox' | 'extBridge'
export type SettingsCapabilitySet = Pick<DesktopCapabilities, SettingsSectionRequires>

export interface SettingsTab {
  id: string
  label: string
  icon: Component
  component: () => Promise<{ default: Component }>
  requires?: SettingsSectionRequires
}

/** hub → tabs。随迁移阶段增长；tab id 沿用旧 section id（深链别名直达）。 */
export const SETTINGS_HUBS: Partial<Record<SettingsSection, SettingsTab[]>> = {
  'content-sources': [
    { id: 'sources', label: '源管理', icon: ServerOutline, component: () => import('../components/sources/SourceManager.vue') },
    { id: 'tvbox', label: 'TVBox 导入', icon: TvOutline, component: () => import('../components/settings/TvboxSettings.vue'), requires: 'tvbox' },
    { id: 'aggregate-plugin', label: '聚合插件', icon: ExtensionPuzzleOutline, component: () => import('../components/settings/AggregatePluginSettings.vue') },
    { id: 'rule-debug', label: '源诊断', icon: BugOutline, component: () => import('../components/settings/RuleDebugSettings.vue') },
  ],
  'sync-share': [
    { id: 'sync', label: '数据同步', icon: CloudUploadOutline, component: () => import('../components/settings/SyncSettings.vue') },
    { id: 'config-qr', label: '配置二维码', icon: QrCodeOutline, component: () => import('../components/settings/ConfigQrSettings.vue') },
    { id: 'share', label: '扫码分享', icon: ShareSocialOutline, component: () => import('../components/settings/ShareSettings.vue'), requires: 'share' },
  ],
  'integrations': [
    { id: 'ai', label: 'AI 助手', icon: SparklesOutline, component: () => import('../components/settings/AiSettings.vue') },
    { id: 'pan', label: '网盘搜索', icon: CloudOutline, component: () => import('../components/settings/PanSettings.vue'), requires: 'legacyServices' },
    { id: 'emby', label: 'Emby', icon: ServerOutline, component: () => import('../components/settings/EmbySettings.vue') },
    { id: 'extension-bridge', label: '浏览器插件', icon: ExtensionPuzzleOutline, component: () => import('../components/settings/ExtensionBridgeSettings.vue'), requires: 'extBridge' },
  ],
  'appearance-home': [
    { id: 'appearance', label: '外观主题', icon: ColorPaletteOutline, component: () => import('../components/settings/AppearanceSettings.vue') },
    { id: 'wallpaper', label: '壁纸', icon: ImagesOutline, component: () => import('../components/WallpaperSettings.vue'), requires: 'localFiles' },
    { id: 'home', label: '首页', icon: HomeOutline, component: () => import('../components/settings/HomeSettings.vue') },
  ],
  'playback-meta': [
    { id: 'playback', label: '播放设置', icon: PlayCircleOutline, component: () => import('../components/settings/PlaybackSettings.vue') },
    { id: 'tmdb', label: 'TMDB 配置', icon: KeyOutline, component: () => import('../components/settings/TmdbSettings.vue') },
  ],
  'magnet': [
    { id: 'torrent', label: '磁力下载', icon: CloudDownloadOutline, component: () => import('../components/settings/TorrentSettings.vue'), requires: 'legacyServices' },
    { id: 'magnet-search', label: '磁力搜索', icon: SearchOutline, component: () => import('../components/settings/MagnetSearchSettings.vue') },
  ],
  'novel-reader': [
    { id: 'novel', label: '阅读设置', icon: BookOutline, component: () => import('../components/settings/NovelSettings.vue') },
    { id: 'novel-data', label: '数据管理', icon: FolderOpenOutline, component: () => import('../components/settings/NovelDataSettings.vue') },
  ],
}

/** 旧 id → hub + tab（永久保留，书签/历史 URL 兜底）。只收录已迁移的 id。 */
export const SECTION_ALIASES: Record<string, { section: SettingsSection, tab: string }> = {
  'sources': { section: 'content-sources', tab: 'sources' },
  'tvbox': { section: 'content-sources', tab: 'tvbox' },
  'rule-debug': { section: 'content-sources', tab: 'rule-debug' },
  'aggregate-plugin': { section: 'content-sources', tab: 'aggregate-plugin' },
  'sync': { section: 'sync-share', tab: 'sync' },
  'config-qr': { section: 'sync-share', tab: 'config-qr' },
  'share': { section: 'sync-share', tab: 'share' },
  'ai': { section: 'integrations', tab: 'ai' },
  'pan': { section: 'integrations', tab: 'pan' },
  'emby': { section: 'integrations', tab: 'emby' },
  'extension-bridge': { section: 'integrations', tab: 'extension-bridge' },
  'appearance': { section: 'appearance-home', tab: 'appearance' },
  'wallpaper': { section: 'appearance-home', tab: 'wallpaper' },
  'home': { section: 'appearance-home', tab: 'home' },
  'playback': { section: 'playback-meta', tab: 'playback' },
  'tmdb': { section: 'playback-meta', tab: 'tmdb' },
  'torrent': { section: 'magnet', tab: 'torrent' },
  'magnet-search': { section: 'magnet', tab: 'magnet-search' },
  'novel': { section: 'novel-reader', tab: 'novel' },
  'novel-data': { section: 'novel-reader', tab: 'novel-data' },
}

export function resolveSettingsSection(value: unknown): SettingsSection | null {
  if (typeof value !== 'string') return null
  if ((SETTINGS_SECTIONS as readonly string[]).includes(value)) return value as SettingsSection
  return SECTION_ALIASES[value]?.section ?? null
}

/** 旧 id → hub 内 tab id；非别名返回 null（hub 用首个可用 tab 兜底）。 */
export function resolveSettingsTab(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return SECTION_ALIASES[value]?.tab ?? null
}

/** 独立项依赖表（hub 的依赖在 tab.requires，不在此表）。 */
export const SECTION_REQUIRES: Partial<Record<SettingsSection, SettingsSectionRequires>> = {
  shortcuts: 'globalShortcuts',
  cache: 'videoCache',
}

export function isTabAvailable(tab: SettingsTab, caps: SettingsCapabilitySet): boolean {
  if (!tab.requires) return true
  // 分享两壳都具备能力：Electron 随 legacyServices，Tauri 由 share_cmd.rs 独立接线
  if (tab.requires === 'share') return caps.legacyServices === true || caps.share === true
  if (tab.requires === 'localFiles') return caps.legacyServices === true || caps.localFiles === true
  if (tab.requires === 'tvbox') return caps.legacyServices === true || caps.tvbox === true
  if (tab.requires === 'extBridge') return caps.legacyServices === true || caps.extBridge === true
  return caps[tab.requires] === true
}

/** hub：任一 tab 可用则显示；独立项：查 SECTION_REQUIRES。 */
export function isSectionAvailable(
  section: SettingsSection,
  caps: SettingsCapabilitySet,
): boolean {
  const tabs = SETTINGS_HUBS[section]
  if (tabs) return tabs.some(t => isTabAvailable(t, caps))
  const req = SECTION_REQUIRES[section]
  return !req || caps[req] === true
}
