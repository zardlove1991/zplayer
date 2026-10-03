// paths 全路径断言 —— 数据兼容红线测试（C11 随 commit 1 迁 shared）。
// 目录名派生逐字节锁死：老用户磁盘缓存目录名错一个字节 = 老缓存全灭。
// cacheRoot 契约两端各锁一份：desktop 'zplayer-cache' / mobile '_doc/zplayer/下载'，
// 经平台注入桩提供（与端侧 fs-adapter 的返回值必须一致，改任何一边此测试即红）。
import md5 from 'md5'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetVideoCachePlatformForTests, setVideoCachePlatform } from '../platform'
import {
  assetHashForUrl,
  cacheRoot,
  deriveEpisodeKey,
  episodeDir,
  htmlAssetPath,
  htmlLocalIndexPath,
  m3u8LocalManifestPath,
  m3u8SegmentPath,
  resolveAssetRelativePath,
  sanitizeFilename,
  showDir,
} from '../paths'

const tag = (id: string) => md5(id).slice(0, 6)

beforeEach(() => {
  // mobile 契约桩（目录名断言全部基于 mobile 沙盒根，与原 mobile paths.test 逐字节一致）
  setVideoCachePlatform({ fsIo: { cacheRoot: () => '_doc/zplayer/下载', readDiskInfo: async () => ({ total: 0, free: 0 }) } })
})

describe('video-cache/paths（数据兼容红线）', () => {
  it('cacheRoot 契约：mobile 沙盒 _doc/zplayer/下载', () => {
    expect(cacheRoot()).toBe('_doc/zplayer/下载')
  })

  it('cacheRoot 契约：desktop zplayer-cache', () => {
    setVideoCachePlatform({ fsIo: { cacheRoot: () => 'zplayer-cache', readDiskInfo: async () => ({ total: 0, free: 0 }) } })
    expect(cacheRoot()).toBe('zplayer-cache')
  })

  it('showDir 用剧名 + 6 位 hash 防同名剧冲突', () => {
    expect(showDir('天龙八部', 'vid-1'))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})`)
  })

  it('episodeDir 含 EP 编号 + 集名', () => {
    expect(episodeDir('天龙八部', 'vid-1', 0, '第一集'))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集`)
  })

  it('episodeDir 多集 epIndex 正确推进', () => {
    expect(episodeDir('天龙八部', 'vid-1', 1, '第二集'))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})/EP02-第二集`)
    expect(episodeDir('天龙八部', 'vid-1', 9, '第十集'))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})/EP10-第十集`)
  })

  it('m3u8LocalManifestPath 指向 manifest.m3u8', () => {
    expect(m3u8LocalManifestPath('天龙八部', 'vid-1', 0, '第一集'))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/manifest.m3u8`)
  })

  it('m3u8SegmentPath 用 5 位零填充', () => {
    expect(m3u8SegmentPath('天龙八部', 'vid-1', 0, '第一集', 0))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/segments/00000.ts`)
    expect(m3u8SegmentPath('天龙八部', 'vid-1', 0, '第一集', 42))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/segments/00042.ts`)
  })

  it('htmlLocalIndexPath 指向 index.html（与 m3u8 同目录）', () => {
    expect(htmlLocalIndexPath('天龙八部', 'vid-1', 0, '第一集'))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/index.html`)
  })

  it('htmlAssetPath 在 _assets 下', () => {
    expect(htmlAssetPath('天龙八部', 'vid-1', 0, '第一集', 'abc12345'))
      .toBe(`_doc/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/_assets/abc12345`)
  })

  it('assetHashForUrl 稳定且唯一', () => {
    const h1 = assetHashForUrl('https://cdn.example.com/player.js')
    const h2 = assetHashForUrl('https://cdn.example.com/player.js')
    expect(h1).toBe(h2)
    expect(h1).toMatch(/^[a-f0-9]{8}$/)

    const h3 = assetHashForUrl('https://cdn.example.com/a.js')
    expect(h3).not.toBe(h1)
  })

  it('resolveAssetRelativePath 是 ./ _assets/xxx', () => {
    expect(resolveAssetRelativePath('abc123')).toBe('./_assets/abc123')
  })

  it('deriveEpisodeKey 优先级 episodeId > playFlag#epIndex', () => {
    // episodeId 优先(CMS 源站唯一标识)
    expect(deriveEpisodeKey({ episodeId: 'ep-001', playFlag: 'pf', epIndex: 0 })).toBe('ep-001')
    // 没有 episodeId → 必须拼 playFlag#epIndex 保证唯一
    // 旧实现 'playFlag 单独当 key' 是致命 bug:同线路所有集数共享 epKey,
    // 缓存第 92 集覆盖缓存第 1 集,lookup 永远拿到 EP92 的本地文件。
    expect(deriveEpisodeKey({ episodeId: '', playFlag: 'flag-x', epIndex: 2 })).toBe('flag-x#2')
    expect(deriveEpisodeKey({ episodeId: '', playFlag: '', epIndex: 7 })).toBe('#7')
  })

  it('sanitizeFilename 清理非法字符 + 兜底空名 + 截长 80', () => {
    expect(sanitizeFilename('天/龙\\八*部?')).toBe('天_龙_八_部_')
    expect(sanitizeFilename('  ')).toBe('未命名')
    expect(sanitizeFilename('')).toBe('未命名')
    expect(sanitizeFilename('a'.repeat(100))).toHaveLength(80)
  })

  it('同名剧不同 videoId 产生不同目录（hash 防冲突）', () => {
    expect(showDir('天龙八部', 'siteA-vid1'))
      .not.toBe(showDir('天龙八部', 'siteB-vid2'))
  })

  it('业务子根惰性求值：未注册平台时导入模块不炸、调用才炸（2026-10-03 启动炸机回归）', async () => {
    // 回归：utils/cache/paths 曾用 `export const X = \`${cacheRoot()}/music\`` 模块级常量，
    // import 期即调 cacheRoot → 必然早于入口注册 → 应用启动即炸。
    // 锁死：路径派生模块在未注册状态下可安全 import，只有调用 cacheRoot/子根函数才要求注册。
    vi.resetModules()
    resetVideoCachePlatformForTests()
    try {
      // query buster 强制重求值（运行时合法，TS 无该说明符类型）
      // @ts-expect-error 查询串动态导入无类型声明
      const mod = await import('../paths?import-safety')
      expect(() => mod.cacheRoot()).toThrow(/平台未注册/)
      expect(() => mod.musicCacheRoot()).toThrow(/平台未注册/)
      expect(() => mod.showDir('剧', 'id')).toThrow(/平台未注册/)
    }
    finally {
      // 恢复注册态，别污染后续用例
      setVideoCachePlatform({ fsIo: { cacheRoot: () => '_doc/zplayer/下载', readDiskInfo: async () => ({ total: 0, free: 0 }) } })
    }
  })
})
