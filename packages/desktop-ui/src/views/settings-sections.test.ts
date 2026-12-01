import { describe, expect, it } from 'vitest'
import {
  isSectionAvailable, isTabAvailable, resolveSettingsSection, resolveSettingsTab,
  SECTION_REQUIRES, SETTINGS_HUBS, SETTINGS_SECTIONS,
} from './settings-sections'

// P4 发布门槛（ADR 0004 第 9 条）+ 设置整合（2026-11-20）：hub 注册表/深链别名/
// tab 级 capability 过滤的唯一事实源测试。
const fullCaps = { legacyServices: true, globalShortcuts: true, videoCache: true, share: true, localFiles: true, tvbox: true, extBridge: true }
const tauriCaps = { legacyServices: false, globalShortcuts: true, videoCache: true, share: true, localFiles: true, tvbox: true, extBridge: true }
const noShareCaps = { legacyServices: false, globalShortcuts: true, videoCache: true }

describe('hub 注册表一致性', () => {
  it('每个 hub 的 tab requires 合法，hub id 在白名单', () => {
    for (const [hubId, tabs] of Object.entries(SETTINGS_HUBS)) {
      expect(SETTINGS_SECTIONS).toContain(hubId)
      for (const tab of tabs!) {
        if (tab.requires) expect(['legacyServices', 'globalShortcuts', 'videoCache', 'share', 'localFiles', 'tvbox', 'extBridge']).toContain(tab.requires)
      }
    }
  })
  it('SECTION_REQUIRES 只引用独立项（hub 的依赖在 tab 上）', () => {
    for (const section of Object.keys(SECTION_REQUIRES)) {
      expect(SETTINGS_SECTIONS).toContain(section)
      expect(SETTINGS_HUBS[section as keyof typeof SETTINGS_HUBS]).toBeUndefined()
    }
  })
})

describe('内容源 hub capability（tab 级）', () => {
  it('tvbox tab 由 tvbox 能力门控（Electron 随 legacyServices），Tauri 可见', () => {
    const tabs = SETTINGS_HUBS['content-sources']!
    const tvbox = tabs.find(t => t.id === 'tvbox')!
    expect(isTabAvailable(tvbox, tauriCaps)).toBe(true)
    expect(isTabAvailable(tvbox, noShareCaps)).toBe(false)
    expect(isTabAvailable(tvbox, fullCaps)).toBe(true)
    for (const id of ['sources', 'aggregate-plugin', 'rule-debug']) {
      expect(isTabAvailable(tabs.find(t => t.id === id)!, tauriCaps)).toBe(true)
    }
  })
  it('hub 任一 tab 可用则显示', () => {
    expect(isSectionAvailable('content-sources', tauriCaps)).toBe(true)
    expect(isSectionAvailable('content-sources', fullCaps)).toBe(true)
  })
})

describe('独立项 capability（沿用旧语义）', () => {
  it('shortcuts 依赖 globalShortcuts，cache 依赖 videoCache', () => {
    expect(isSectionAvailable('shortcuts', { ...tauriCaps, globalShortcuts: false })).toBe(false)
    expect(isSectionAvailable('cache', { ...fullCaps, videoCache: false })).toBe(false)
    expect(isSectionAvailable('shortcuts', tauriCaps)).toBe(true)
    expect(isSectionAvailable('cache', fullCaps)).toBe(true)
  })
})

describe('深链解析（别名永久兼容）', () => {
  it('内容源旧 id 解析到 hub + tab', () => {
    for (const id of ['sources', 'tvbox', 'rule-debug']) {
      expect(resolveSettingsSection(id)).toBe('content-sources')
      expect(resolveSettingsTab(id)).toBe(id)
    }
  })
  it('aggregate-plugin 旧别名改指内容源 hub', () => {
    expect(resolveSettingsSection('aggregate-plugin')).toBe('content-sources')
    expect(resolveSettingsTab('aggregate-plugin')).toBe('aggregate-plugin')
  })
  it('未迁移 id 仍解析为自身，tab 为 null', () => {
    expect(resolveSettingsSection('network')).toBe('network')
    expect(resolveSettingsTab('network')).toBeNull()
  })
  it('外观与首页旧 id 解析到 hub + tab', () => {
    for (const id of ['appearance', 'wallpaper', 'home']) {
      expect(resolveSettingsSection(id)).toBe('appearance-home')
      expect(resolveSettingsTab(id)).toBe(id)
    }
  })
  it('同步与分享旧 id 解析到 hub + tab', () => {
    for (const id of ['sync', 'config-qr', 'share']) {
      expect(resolveSettingsSection(id)).toBe('sync-share')
      expect(resolveSettingsTab(id)).toBe(id)
    }
  })
  it('share tab 由独立 share 能力门控（Electron 随 legacyServices 开放），hub 在 Tauri 仍显示', () => {
    const tabs = SETTINGS_HUBS['sync-share']!
    const share = tabs.find(t => t.id === 'share')!
    expect(isTabAvailable(share, tauriCaps)).toBe(true)
    expect(isTabAvailable(share, noShareCaps)).toBe(false)
    expect(isTabAvailable(share, { ...noShareCaps, legacyServices: true })).toBe(true)
    expect(isSectionAvailable('sync-share', tauriCaps)).toBe(true)
  })
  it('壁纸 tab 由 localFiles 能力门控（Electron 随 legacyServices 开放），Tauri 可见', () => {
    const tabs = SETTINGS_HUBS['appearance-home']!
    const wallpaper = tabs.find(t => t.id === 'wallpaper')!
    expect(isTabAvailable(wallpaper, tauriCaps)).toBe(true)
    expect(isTabAvailable(wallpaper, noShareCaps)).toBe(false)
  })
  it('扩展与集成旧 id 解析到 hub + tab', () => {
    for (const id of ['ai', 'pan', 'emby', 'extension-bridge']) {
      expect(resolveSettingsSection(id)).toBe('integrations')
      expect(resolveSettingsTab(id)).toBe(id)
    }
  })
  it('Tauri 显示 extension-bridge 但隐藏 pan tab，hub 仍可用', () => {
    const tabs = SETTINGS_HUBS['integrations']!
    expect(tabs.filter(t => isTabAvailable(t, tauriCaps)).map(t => t.id)).toEqual(['ai', 'emby', 'extension-bridge'])
    expect(isTabAvailable(tabs.find(t => t.id === 'extension-bridge')!, noShareCaps)).toBe(false)
    expect(isSectionAvailable('integrations', tauriCaps)).toBe(true)
  })
  it('播放/磁力旧 id 解析到 hub + tab', () => {
    expect(resolveSettingsSection('playback')).toBe('playback-meta')
    expect(resolveSettingsTab('tmdb')).toBe('tmdb')
    expect(resolveSettingsSection('torrent')).toBe('magnet')
    expect(resolveSettingsTab('magnet-search')).toBe('magnet-search')
  })
  it('Tauri 磁力 hub 只剩磁力搜索 tab', () => {
    const tabs = SETTINGS_HUBS['magnet']!
    expect(tabs.filter(t => isTabAvailable(t, tauriCaps)).map(t => t.id)).toEqual(['magnet-search'])
    expect(isSectionAvailable('magnet', tauriCaps)).toBe(true)
  })
  it('小说旧 id 解析到 hub + tab', () => {
    expect(resolveSettingsSection('novel')).toBe('novel-reader')
    expect(resolveSettingsTab('novel-data')).toBe('novel-data')
  })
  it('canonical id 直接解析', () => {
    expect(resolveSettingsSection('content-sources')).toBe('content-sources')
  })
  it('未知值回退 null', () => {
    expect(resolveSettingsSection(undefined)).toBeNull()
    expect(resolveSettingsSection('discover')).toBeNull()
    expect(resolveSettingsSection('__unknown__')).toBeNull()
    expect(resolveSettingsTab('__unknown__')).toBeNull()
  })
})

describe('25 旧深链全量回归（永久兼容）', () => {
  const cases: [string, string, string | null][] = [
    ['sources', 'content-sources', 'sources'],
    ['rule-debug', 'content-sources', 'rule-debug'],
    ['tvbox', 'content-sources', 'tvbox'],
    ['aggregate-plugin', 'content-sources', 'aggregate-plugin'],
    ['home', 'appearance-home', 'home'],
    ['appearance', 'appearance-home', 'appearance'],
    ['wallpaper', 'appearance-home', 'wallpaper'],
    ['sync', 'sync-share', 'sync'],
    ['config-qr', 'sync-share', 'config-qr'],
    ['share', 'sync-share', 'share'],
    ['ai', 'integrations', 'ai'],
    ['pan', 'integrations', 'pan'],
    ['emby', 'integrations', 'emby'],
    ['extension-bridge', 'integrations', 'extension-bridge'],
    ['playback', 'playback-meta', 'playback'],
    ['tmdb', 'playback-meta', 'tmdb'],
    ['torrent', 'magnet', 'torrent'],
    ['magnet-search', 'magnet', 'magnet-search'],
    ['novel', 'novel-reader', 'novel'],
    ['novel-data', 'novel-reader', 'novel-data'],
    ['shortcuts', 'shortcuts', null],
    ['network', 'network', null],
    ['video-data', 'video-data', null],
    ['music', 'music', null],
    ['cache', 'cache', null],
    ['about', 'about', null],
  ]
  it.each(cases)('?section=%s → %s / %s', (old, section, tab) => {
    expect(resolveSettingsSection(old)).toBe(section)
    expect(resolveSettingsTab(old)).toBe(tab)
  })
  it('13 canonical id 恒等解析', () => {
    expect(SETTINGS_SECTIONS).toHaveLength(13)
    for (const id of SETTINGS_SECTIONS) expect(resolveSettingsSection(id)).toBe(id)
  })
})
