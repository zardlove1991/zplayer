import { describe, expect, it } from 'vitest'
import { isSectionAvailable, resolveSettingsSection, SECTION_REQUIRES, SETTINGS_SECTIONS } from './settings-sections'

// P4 发布门槛（ADR 0004 第 9 条）：死 section 按 capability 过滤的唯一事实源测试。
// 6+2 清单为用户拍板：torrent/share/pan/extension-bridge/tvbox/wallpaper → legacyServices，
// shortcuts → globalShortcuts，cache → videoCache；network 等无依赖 section 恒可用。
const fullCaps = { legacyServices: true, globalShortcuts: true, videoCache: true }
const tauriCaps = { legacyServices: false, globalShortcuts: true, videoCache: true }

describe('settings section capability filter', () => {
  it('requirement map only references real sections', () => {
    for (const [section, req] of Object.entries(SECTION_REQUIRES)) {
      expect(SETTINGS_SECTIONS).toContain(section)
      expect(['legacyServices', 'globalShortcuts', 'videoCache']).toContain(req)
    }
  })

  it('hides the six legacy-dependent sections when legacyServices is off', () => {
    const gated = ['torrent', 'share', 'pan', 'extension-bridge', 'tvbox', 'wallpaper'] as const
    for (const section of gated) {
      expect(isSectionAvailable(section, tauriCaps)).toBe(false)
      expect(isSectionAvailable(section, fullCaps)).toBe(true)
    }
  })

  it('gates shortcuts by globalShortcuts and cache by videoCache', () => {
    expect(isSectionAvailable('shortcuts', { ...tauriCaps, globalShortcuts: false })).toBe(false)
    expect(isSectionAvailable('shortcuts', tauriCaps)).toBe(true)
    expect(isSectionAvailable('cache', { ...fullCaps, videoCache: false })).toBe(false)
    expect(isSectionAvailable('cache', fullCaps)).toBe(true)
  })

  it('sections without a requirement are always available', () => {
    const ungated = ['appearance', 'sources', 'network', 'magnet-search', 'news', 'about'] as const
    for (const section of ungated) {
      expect(isSectionAvailable(section, tauriCaps)).toBe(true)
    }
  })

  it('deep-link fallback: filtered sections resolve to null upstream', () => {
    // Settings.vue 的 availableSection 依赖该语义：被过滤 section 回退 appearance
    expect(isSectionAvailable('torrent', tauriCaps)).toBe(false)
    expect(isSectionAvailable('appearance', tauriCaps)).toBe(true)
  })
})

// 旧 resolveSettingsSection 深链解析语义（P4 改造前既有用例，随 capability 过滤一并保留）
describe('resolveSettingsSection deep-link parsing', () => {
  it('旧 discover 深链不再解析为设置页', () => {
    expect(SETTINGS_SECTIONS).not.toContain('discover')
    expect(resolveSettingsSection('discover')).toBeNull()
    expect(resolveSettingsSection('appearance')).toBe('appearance')
  })

  it('保留旧版聚合插件深链别名', () => {
    expect(resolveSettingsSection('aggregate-plugin')).toBe('sync')
  })

  it('非字符串与未知值一律回退为空', () => {
    expect(resolveSettingsSection(undefined)).toBeNull()
    expect(resolveSettingsSection(['appearance'])).toBeNull()
    expect(resolveSettingsSection('__unknown__')).toBeNull()
  })
})
