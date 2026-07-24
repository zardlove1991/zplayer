import { describe, it, expect } from 'vitest'
import md5 from 'md5'
import {
  cacheRoot,
  sanitizeFilename,
  showDir,
  episodeDir,
  m3u8LocalManifestPath,
  m3u8SegmentPath,
  htmlLocalIndexPath,
  htmlAssetPath,
  assetHashForUrl,
  resolveAssetRelativePath,
  deriveEpisodeKey,
} from '../paths'

const tag = (id: string) => md5(id).slice(0, 6)

describe('cache-video/paths', () => {
  it('cacheRoot 是公共第一层 zplayer/下载（APP 分支）', () => {
    expect(cacheRoot()).toBe('/storage/emulated/0/zplayer/下载')
  })

  it('showDir 用剧名 + 6 位 hash 防同名剧冲突', () => {
    expect(showDir('天龙八部', 'vid-1'))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})`)
  })

  it('episodeDir 含 EP 编号 + 集名', () => {
    expect(episodeDir('天龙八部', 'vid-1', 0, '第一集'))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集`)
  })

  it('episodeDir 多集 epIndex 正确推进', () => {
    expect(episodeDir('天龙八部', 'vid-1', 1, '第二集'))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})/EP02-第二集`)
    expect(episodeDir('天龙八部', 'vid-1', 9, '第十集'))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})/EP10-第十集`)
  })

  it('m3u8LocalManifestPath 指向 manifest.m3u8', () => {
    expect(m3u8LocalManifestPath('天龙八部', 'vid-1', 0, '第一集'))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/manifest.m3u8`)
  })

  it('m3u8SegmentPath 用 5 位零填充', () => {
    expect(m3u8SegmentPath('天龙八部', 'vid-1', 0, '第一集', 0))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/segments/00000.ts`)
    expect(m3u8SegmentPath('天龙八部', 'vid-1', 0, '第一集', 42))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/segments/00042.ts`)
  })

  it('htmlLocalIndexPath 指向 index.html（与 m3u8 同目录）', () => {
    expect(htmlLocalIndexPath('天龙八部', 'vid-1', 0, '第一集'))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/index.html`)
  })

  it('htmlAssetPath 在 _assets 下', () => {
    expect(htmlAssetPath('天龙八部', 'vid-1', 0, '第一集', 'abc12345'))
      .toBe(`/storage/emulated/0/zplayer/下载/天龙八部 (${tag('vid-1')})/EP01-第一集/_assets/abc12345`)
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
})