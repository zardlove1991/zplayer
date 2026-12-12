import { describe, expect, it } from 'vitest'
import type { IMusicAdapter, MusicSong } from '@zplayer/shared/cli-kit'
import { searchMusic } from '../src/core/music-find'

const song = (id: string, source: string, title: string): MusicSong => ({
  id,
  title,
  artist: '歌手',
  album: '专辑',
  cover: '',
  duration: 200,
  source,
  url: 'https://cdn.example/secret.m3u8',
  lyricText: '不应出现在出参',
})

function adapter(source: string, songs: MusicSong[], fail = false): IMusicAdapter {
  return {
    source,
    getDisplayName: () => `${source}平台`,
    search: async () => { if (fail) throw new Error('平台挂了'); return songs },
    getStreamUrl: async () => '',
    getLyrics: async () => ({ rawLrc: '' }),
    getSongById: async () => songs[0]!,
  }
}

describe('searchMusic（CLI 兜底找歌）', () => {
  it('跨源去重后只回元数据，不含 url / 歌词 / 直链', async () => {
    const result = await searchMusic('晴天', {
      adapters: [
        adapter('netease', [song('1', 'netease', '晴天'), song('1', 'netease', '晴天'), song('2', 'netease', '晴天（Live）')]),
        adapter('qq', [song('1', 'qq', '晴天'), song('3', 'qq', '晴天')]),
      ],
    })
    // 5 条输入 → 按 source:id 去重后 4 条（netease:1/2 + qq:1/3）
    expect(result.songs).toHaveLength(4)
    expect(result.songs[0]).toMatchObject({ title: '晴天', source: 'netease', platformName: 'netease平台' })
    const json = JSON.stringify(result)
    expect(json).not.toContain('secret.m3u8')
    expect(json).not.toContain('不应出现在出参')
    expect(result.coverage).toEqual({ platforms: 2, answered: 2, failed: 0 })
    expect(result.timedOut).toBe(false)
  })

  it('单平台失败不连坐，failed 如实计数（不等于 timedOut）', async () => {
    const result = await searchMusic('晴天', {
      adapters: [adapter('netease', [], true), adapter('qq', [song('1', 'qq', '晴天')])],
    })
    expect(result.songs).toHaveLength(1)
    expect(result.coverage).toEqual({ platforms: 2, answered: 1, failed: 1 })
    expect(result.timedOut).toBe(false)
  })

  it('单平台超时被掐，其它平台照常返回', async () => {
    const slow: IMusicAdapter = {
      ...adapter('netease', [song('9', 'netease', '晴天')]),
      search: () => new Promise(resolve => setTimeout(() => resolve([song('9', 'netease', '晴天')]), 500)),
    }
    const result = await searchMusic('晴天', { adapters: [slow, adapter('qq', [song('1', 'qq', '晴天')])], timeoutMs: 30 })
    expect(result.songs.map(s => s.source)).toEqual(['qq'])
    expect(result.coverage.failed).toBe(1)
  })

  it('limit 上限生效', async () => {
    const songs = Array.from({ length: 8 }, (_, i) => song(String(i), 'netease', `晴天${i}`))
    const result = await searchMusic('晴天', { adapters: [adapter('netease', songs)], limit: 3 })
    expect(result.songs).toHaveLength(3)
  })
})
