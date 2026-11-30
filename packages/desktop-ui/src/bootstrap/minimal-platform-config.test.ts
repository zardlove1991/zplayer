import { describe, expect, it, vi } from 'vitest'
import { minimalAppPlatformConfig } from './minimal-platform-config'
import type { DesktopPlatform } from '../platform/types'

function fakePlatform(forceNetworkBridge: boolean) {
  return { capabilities: { forceNetworkBridge } } as unknown as DesktopPlatform
}

describe('minimalAppPlatformConfig', () => {
  it('关闭全部可选特性且不注入同步', () => {
    const cfg = minimalAppPlatformConfig(fakePlatform(true), vi.fn())
    expect(cfg.features).toEqual({
      cache: false, torrent: false, cast: false, identify: false,
      localTvbox: false, aggregatePlugin: false, discover: false,
    })
    expect(cfg.syncAfterMutation).toBeUndefined()
    expect(cfg.sourceEmptyAction).toEqual({ label: '导入源文件', target: '/settings?section=content-sources' })
  })

  it('Tauri 桥存在时注入 mediaStreamUrl', () => {
    const cfg = minimalAppPlatformConfig(fakePlatform(true), vi.fn())
    expect(typeof cfg.mediaStreamUrl).toBe('function')
  })

  it('无桥时不注入 mediaStreamUrl', () => {
    const cfg = minimalAppPlatformConfig(fakePlatform(false), vi.fn())
    expect(cfg.mediaStreamUrl).toBeUndefined()
  })
})
