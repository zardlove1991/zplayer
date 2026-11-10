import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVideoCachePlatform, toFileUrl } from '../fs-adapter'
import { setDesktopPlatform, resetDesktopPlatformForTest } from '@/platform/current'
import { createFakePlatform } from '../../../../test/fake-platform'
import type { DesktopCapabilities, DesktopLegacyBridge, DesktopNetworkBridge } from '@/platform/types'

/**
 * 桌面端 fsIo adapter 测试（C11 commit 3，P1 Task 6 起改工厂构造）：
 * mock legacy.invoke，验证通道名与 payload 形状
 * （主进程 zplayer-cache:* 契约零改动红线的渲染侧锁）+ toFileUrl 编码 + 磁盘探测兜底。
 */

const invoke = vi.fn()

function buildPlatform(overrides?: Partial<DesktopCapabilities>) {
  const bridge: DesktopLegacyBridge = { invoke: invoke as any, on: vi.fn(() => vi.fn()) }
  const network = {
    request: vi.fn(), getDohConfig: vi.fn(), setDohConfig: vi.fn(), speedTest: vi.fn(),
  } as unknown as DesktopNetworkBridge
  const capabilities: DesktopCapabilities = {
    settingsNavigation: true,
    videoCache: true,
    localNovel: true,
    updater: true,
    globalShortcuts: true,
    legacyServices: true,
    multiWindow: true,
    ...overrides,
  }
  return createVideoCachePlatform(bridge, network, capabilities)
}

describe('desktop fs-adapter fsIo 契约', () => {
  it('cacheRoot 契约：zplayer-cache（数据兼容红线，主进程按此拼 userData）', async () => {
    const videoCachePlatform = buildPlatform()
    expect(videoCachePlatform.fsIo.cacheRoot()).toBe('zplayer-cache')
  })

  it('ensureDir/writeTextFile/readTextFile/fileExists/listDir 通道名与 payload', async () => {
    const videoCachePlatform = buildPlatform()
    invoke.mockResolvedValue(null)
    await videoCachePlatform.fsIo.ensureDir('a/b')
    expect(invoke).toHaveBeenCalledWith('zplayer-cache:ensure-dir', { path: 'a/b' })
    await videoCachePlatform.fsIo.writeTextFile('a/b.txt', 'hello')
    expect(invoke).toHaveBeenCalledWith('zplayer-cache:write-text', { path: 'a/b.txt', content: 'hello' })
    await videoCachePlatform.fsIo.readTextFile('a/b.txt')
    expect(invoke).toHaveBeenCalledWith('zplayer-cache:read-text', { path: 'a/b.txt' })
    await videoCachePlatform.fsIo.fileExists('a')
    expect(invoke).toHaveBeenCalledWith('zplayer-cache:exists', { path: 'a' })
    await videoCachePlatform.fsIo.listDir('a/segments')
    expect(invoke).toHaveBeenCalledWith('zplayer-cache:list-dir', { path: 'a/segments' })
  })

  it('downloadBinary 透传 url/path/timeout/token/keepPart + host-policy 补头（默认 30s / false），cancelDownload 按 token', async () => {
    const videoCachePlatform = buildPlatform()
    invoke.mockResolvedValue(123)
    const bytes = await videoCachePlatform.fsIo.downloadBinary('http://x/s.ts', 'a/00000.ts')
    expect(bytes).toBe(123)
    expect(invoke).toHaveBeenCalledWith('zplayer-cache:download', {
      url: 'http://x/s.ts', path: 'a/00000.ts', timeout: 30000, token: '', keepPart: false,
      headers: { 'User-Agent': expect.stringContaining('Mozilla/5.0'), Referer: 'http://x/' },
    })
    await videoCachePlatform.fsIo.downloadBinary('http://x/s.ts', 'a/00000.ts', 120000, 'music:s1')
    expect(invoke).toHaveBeenLastCalledWith('zplayer-cache:download', {
      url: 'http://x/s.ts', path: 'a/00000.ts', timeout: 120000, token: 'music:s1', keepPart: false,
      headers: { 'User-Agent': expect.stringContaining('Mozilla/5.0'), Referer: 'http://x/' },
    })
    await videoCachePlatform.fsIo.cancelDownload('dl-1')
    expect(invoke).toHaveBeenCalledWith('zplayer-cache:cancel-download', { token: 'dl-1' })
  })

  it('scanMetas 透传 excludeDirs（video reconcile 排除 music/novel/comic 子树）', async () => {
    const videoCachePlatform = buildPlatform()
    invoke.mockResolvedValue([])
    await videoCachePlatform.fsIo.scanMetas('zplayer-cache', ['music', 'novel', 'comic'])
    expect(invoke).toHaveBeenCalledWith('zplayer-cache:scan-metas', {
      path: 'zplayer-cache',
      excludeDirs: ['music', 'novel', 'comic'],
    })
  })

  it('readDiskInfo：IPC 失败兜底 { total: 0, free: 0 }（不抛）', async () => {
    const videoCachePlatform = buildPlatform()
    invoke.mockRejectedValueOnce(new Error('statfs failed'))
    await expect(videoCachePlatform.fsIo.readDiskInfo()).resolves.toEqual({ total: 0, free: 0 })
    invoke.mockResolvedValueOnce({ total: 1, free: 2 })
    await expect(videoCachePlatform.fsIo.readDiskInfo()).resolves.toEqual({ total: 1, free: 2 })
  })

  it('toFileUrl 编码路径段为 zplayer-cache:// URL（中文/空格/括号）', () => {
    expect(toFileUrl('zplayer-cache/剧 (a1b2c3)/EP01-第一集/manifest.m3u8'))
      .toBe(`zplayer-cache://local/zplayer-cache/${encodeURIComponent('剧')}%20(${encodeURIComponent('a1b2c3')})/${encodeURIComponent('EP01-第一集')}/manifest.m3u8`)
  })

  it('isSupported：capabilities.videoCache 关闭时 false（download() 早退依据）', () => {
    expect(buildPlatform().isSupported()).toBe(true)
    expect(buildPlatform({ videoCache: false }).isSupported()).toBe(false)
  })

  it('scope A 确认恒 true（桌面不计费流量，语义不变）', async () => {
    const videoCachePlatform = buildPlatform()
    await expect(videoCachePlatform.ui.confirmMeteredDownload()).resolves.toBe(true)
  })
})

describe('toFileUrl forceNetworkBridge 形态（Tauri 回归锁）', () => {
  afterEach(() => {
    resetDesktopPlatformForTest()
  })

  it('forceNetworkBridge: true 平台返回 http://zplayercache.localhost/<enc> 形态（中文/空格编码与 Electron 形态一致，仅协议前缀差异）', () => {
    setDesktopPlatform(createFakePlatform({
      capabilities: {
        settingsNavigation: true,
        videoCache: true,
        localNovel: true,
        updater: true,
        globalShortcuts: true,
        legacyServices: true,
        multiWindow: true,
        forceNetworkBridge: true,
      },
    }).platform)
    expect(toFileUrl('zplayer-cache/剧 (a1b2c3)/EP01-第一集/manifest.m3u8'))
      .toBe(`http://zplayercache.localhost/zplayer-cache/${encodeURIComponent('剧')}%20(${encodeURIComponent('a1b2c3')})/${encodeURIComponent('EP01-第一集')}/manifest.m3u8`)
    expect(toFileUrl('music/song 1.mp4')).toBe(`http://zplayercache.localhost/music/${encodeURIComponent('song 1.mp4')}`)
  })

  it('注入无 forceNetworkBridge 的平台（Electron 形态）仍为 zplayer-cache://local 形态', () => {
    setDesktopPlatform(createFakePlatform().platform)
    expect(toFileUrl('a/b/c.m3u8')).toBe('zplayer-cache://local/a/b/c.m3u8')
  })
})
