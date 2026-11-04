import { describe, expect, it } from 'vitest'
import type { CachedEpisode } from '@zplayer/shared/video-cache'
import { parseEpisodeUrl, resolvePlaybackSource, type PlaybackSourceDeps } from './usePlaybackSource'

function makeEntry(overrides: Partial<CachedEpisode> = {}): CachedEpisode {
  return {
    key: 'flag#1',
    siteId: 'site',
    videoId: 'video',
    videoName: '测试剧',
    epIndex: 1,
    epName: '第2集',
    playFlag: 'flag',
    playUrl: 'https://example.com/online.m3u8',
    type: 'm3u8',
    status: 'completed',
    totalBytes: 1,
    cachedBytes: 1,
    startedAt: 1,
    updatedAt: 1,
    lastAccessedAt: 1,
    ...overrides,
  }
}

function makeDeps(overrides: Partial<PlaybackSourceDeps> = {}): PlaybackSourceDeps {
  return {
    getAdapter: () => ({
      capabilities: { categories: true, list: true, detail: true, playUrl: true, search: true },
      getPlayUrl: async () => [{ url: 'https://example.com/resolved.m3u8' }],
    }),
    preferCache: false,
    lookupCache: () => undefined,
    touchCache: () => {},
    cacheFileExists: async () => false,
    ...overrides,
  }
}

describe('resolvePlaybackSource', () => {
  it('keeps the full URL when the URL itself contains dollar signs', () => {
    expect(parseEpisodeUrl('第2集$https://example.com/video.m3u8?sig=a$b', 1)).toEqual({
      name: '第2集',
      url: 'https://example.com/video.m3u8?sig=a$b',
    })

    expect(parseEpisodeUrl('https://example.com/video.m3u8', 2)).toEqual({
      name: '第3集',
      url: 'https://example.com/video.m3u8',
    })
  })

  it('returns direct URLs as online playback sources', async () => {
    const result = await resolvePlaybackSource({
      siteId: 'site',
      videoId: 'video',
      epIndex: 1,
      playFlag: 'flag',
      rawUrl: 'https://example.com/video.m3u8?token=1',
    }, makeDeps({ getAdapter: () => null }))

    expect(result).toEqual({
      onlineUrl: 'https://example.com/video.m3u8?token=1',
      playbackUrl: 'https://example.com/video.m3u8?token=1',
      source: 'online',
    })
  })

  it('resolves episode URLs through the site adapter', async () => {
    const result = await resolvePlaybackSource({
      siteId: 'site',
      videoId: 'video',
      epIndex: 1,
      playFlag: 'flag',
      rawUrl: 'episode-2',
    }, makeDeps())

    expect(result.onlineUrl).toBe('https://example.com/resolved.m3u8')
    expect(result.source).toBe('online')
  })

  it('uses an existing local manifest when cache is preferred', async () => {
    const touched: string[] = []
    const result = await resolvePlaybackSource({
      siteId: 'site',
      videoId: 'video',
      epIndex: 1,
      playFlag: 'flag',
      rawUrl: 'episode-2',
    }, makeDeps({
      preferCache: true,
      lookupCache: () => makeEntry(),
      getAdapter: () => {
        throw new Error('cache hit should not require the online adapter')
      },
      touchCache: (_siteId, _videoId, epKey) => touched.push(epKey),
      cacheFileExists: async path => path.endsWith('/manifest.m3u8'),
    }))

    expect(result.source).toBe('cache')
    expect(result.onlineUrl).toBe('https://example.com/online.m3u8')
    expect(result.playbackUrl).toContain('zplayer-cache://local/')
    expect(touched).toEqual(['flag#1'])
  })

  it('rejects instead of silently falling back to an unresolved episode URL', async () => {
    await expect(resolvePlaybackSource({
      siteId: 'site',
      videoId: 'video',
      epIndex: 1,
      playFlag: 'flag',
      rawUrl: 'episode-2',
    }, makeDeps({
      getAdapter: () => ({
        capabilities: { categories: true, list: true, detail: true, playUrl: true, search: true },
        getPlayUrl: async () => [],
      }),
    }))).rejects.toThrow('播放地址解析失败')
  })
})
