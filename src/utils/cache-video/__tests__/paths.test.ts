import { describe, it, expect } from 'vitest'
import {
  cacheRoot,
  deriveEpisodeKey,
  episodeDir,
  m3u8LocalManifestPath,
  m3u8SegmentPath,
  htmlLocalIndexPath,
  htmlAssetPath,
  assetHashForUrl,
  resolveAssetRelativePath,
} from '../paths'

describe('cache-video/paths', () => {
  it('cacheRoot is sandbox path', () => {
    expect(cacheRoot()).toBe('_doc/zplayer-cache-video')
  })

  it('deriveEpisodeKey prefers episodeId', () => {
    expect(deriveEpisodeKey({ episodeId: 'ep-001', playFlag: 'pf', epIndex: 0 })).toBe('ep-001')
  })

  it('deriveEpisodeKey falls back to playFlag', () => {
    expect(deriveEpisodeKey({ episodeId: '', playFlag: 'flag-x', epIndex: 2 })).toBe('flag-x')
  })

  it('deriveEpisodeKey falls back to epIndex', () => {
    expect(deriveEpisodeKey({ episodeId: '', playFlag: '', epIndex: 7 })).toBe('7')
  })

  it('episodeDir is siteId/videoId/key', () => {
    expect(episodeDir('s1', 'v1', 'k1', 'm3u8'))
      .toBe('_doc/zplayer-cache-video/m3u8/s1/v1/k1')
  })

  it('m3u8LocalManifestPath is manifest.m3u8 under episode dir', () => {
    expect(m3u8LocalManifestPath('s1', 'v1', 'k1'))
      .toBe('_doc/zplayer-cache-video/m3u8/s1/v1/k1/manifest.m3u8')
  })

  it('m3u8SegmentPath uses 5-digit zero-padded index', () => {
    expect(m3u8SegmentPath('s1', 'v1', 'k1', 0))
      .toBe('_doc/zplayer-cache-video/m3u8/s1/v1/k1/segments/00000.ts')
    expect(m3u8SegmentPath('s1', 'v1', 'k1', 42))
      .toBe('_doc/zplayer-cache-video/m3u8/s1/v1/k1/segments/00042.ts')
  })

  it('htmlLocalIndexPath is index.html under episode dir', () => {
    expect(htmlLocalIndexPath('s1', 'v1', 'k1'))
      .toBe('_doc/zplayer-cache-video/html/s1/v1/k1/index.html')
  })

  it('htmlAssetPath is under _assets', () => {
    const p = htmlAssetPath('s1', 'v1', 'k1', 'abc123')
    expect(p).toBe('_doc/zplayer-cache-video/html/s1/v1/k1/_assets/abc123')
  })

  it('assetHashForUrl is stable for same URL', () => {
    const h1 = assetHashForUrl('https://cdn.example.com/player.js')
    const h2 = assetHashForUrl('https://cdn.example.com/player.js')
    expect(h1).toBe(h2)
    expect(h1).toMatch(/^[a-f0-9]{8}$/)
  })

  it('assetHashForUrl differs for different URLs', () => {
    const h1 = assetHashForUrl('https://cdn.example.com/a.js')
    const h2 = assetHashForUrl('https://cdn.example.com/b.js')
    expect(h1).not.toBe(h2)
  })

  it('resolveAssetRelativePath returns relative ./ _assets/...', () => {
    expect(resolveAssetRelativePath('abc123')).toBe('./_assets/abc123')
  })
})