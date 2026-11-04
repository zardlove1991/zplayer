import { describe, it, expect, vi } from 'vitest'

vi.mock('../adapters/factory', () => ({
  getMusicAdapter: vi.fn(),
}))

import { getMusicAdapter } from '../adapters/factory'
import {
  fetchLyricsWithFallback,
  clearLyricCache,
  parseLyrics,
  findActiveLyricIndex,
} from '../composables/useMusicLyrics'
import type { MusicSong, IMusicAdapter } from '../adapters/types'
import type { LyricData } from '../adapters/types'

const mockGetMusicAdapter = vi.mocked(getMusicAdapter)

const mk = (o: Partial<MusicSong>): MusicSong => ({
  id: '1', title: '', artist: '', album: '', cover: '', duration: 0, source: 'netease', ...o,
})

function fakeAdapter(source: string, lyrics: string | LyricData = '', songs: MusicSong[] = []): IMusicAdapter {
  const lyricData: LyricData = typeof lyrics === 'string' ? { rawLrc: lyrics } : lyrics
  return {
    source,
    getDisplayName: vi.fn(() => source),
    search: vi.fn().mockResolvedValue(songs),
    getStreamUrl: vi.fn().mockResolvedValue(''),
    getLyrics: vi.fn().mockResolvedValue(lyricData),
    getSongById: vi.fn().mockResolvedValue(mk({ id: source })),
  }
}

describe('parseLyrics / findActiveLyricIndex', () => {
  it('parseLyrics 解析时间戳', () => {
    const lines = parseLyrics('[00:01.50]hello\n[01:02.345]world')
    expect(lines).toEqual([
      { time: 1.5, text: 'hello' },
      { time: 62.345, text: 'world' },
    ])
  })

  it('findActiveLyricIndex', () => {
    const lines = parseLyrics('[00:01.00]a\n[00:05.00]b\n[00:10.00]c')
    expect(findActiveLyricIndex(lines, 0)).toBe(-1)
    expect(findActiveLyricIndex(lines, 1)).toBe(0)
    expect(findActiveLyricIndex(lines, 6)).toBe(1)
    expect(findActiveLyricIndex(lines, 99)).toBe(2)
  })
})

describe('fetchLyricsWithFallback', () => {
  it('原源命中直接返回，不触发跨源搜索', async () => {
    clearLyricCache()
    const ad = fakeAdapter('netease', '[00:01.00]hello')
    mockGetMusicAdapter.mockReturnValue(ad)
    const lrc = await fetchLyricsWithFallback(mk({ id: '1', title: '晴天', artist: '周杰伦' }))
    expect(lrc.rawLrc).toContain('hello')
    expect(vi.mocked(ad.getLyrics)).toHaveBeenCalledWith('1')
    expect(vi.mocked(ad.search)).not.toHaveBeenCalled()
  })

  it('原源空 → 按优先级跨源搜索同名歌取歌词', async () => {
    clearLyricCache()
    const netease = fakeAdapter('netease', '')
    const qq = fakeAdapter('qq', '[00:00.00]QQ歌词', [
      mk({ id: 'qq1', title: '晴天', artist: '周杰伦', duration: 260, source: 'qq' }),
    ])
    mockGetMusicAdapter.mockImplementation((src) => {
      if (src === 'netease') return netease
      if (src === 'qq') return qq
      return fakeAdapter(src)
    })
    const lrc = await fetchLyricsWithFallback(mk({ id: '1', title: '晴天', artist: '周杰伦', source: 'netease', duration: 270 }))
    expect(lrc.rawLrc).toContain('QQ歌词')
    expect(vi.mocked(qq.search)).toHaveBeenCalledWith('晴天 周杰伦')
    expect(vi.mocked(qq.getLyrics)).toHaveBeenCalledWith('qq1')
    expect(vi.mocked(netease.search)).not.toHaveBeenCalled()
  })

  it('全部失败返回空串', async () => {
    clearLyricCache()
    mockGetMusicAdapter.mockImplementation(src => fakeAdapter(src))
    const lrc = await fetchLyricsWithFallback(mk({ id: '1', title: '晴天', artist: '周杰伦' }))
    expect(lrc.rawLrc).toBe('')
  })

  it('缓存：同一首歌重复调用不重复打接口', async () => {
    clearLyricCache()
    const ad = fakeAdapter('netease', '[00:01.00]x')
    mockGetMusicAdapter.mockReturnValue(ad)
    const song = mk({ id: '1', title: '晴天', artist: '周杰伦' })
    await fetchLyricsWithFallback(song)
    await fetchLyricsWithFallback(song)
    expect(vi.mocked(ad.getLyrics)).toHaveBeenCalledTimes(1)
  })

  it('失败后 10 分钟内缓存空结果，force 可绕过重试', async () => {
    clearLyricCache()
    const netease = fakeAdapter('netease', '')
    const qq = fakeAdapter('qq', '')
    mockGetMusicAdapter.mockImplementation(src => (src === 'qq' ? qq : netease))
    const song = mk({ id: '1', title: '晴天', artist: '周杰伦', source: 'netease' })
    await fetchLyricsWithFallback(song)
    expect(vi.mocked(qq.search)).toHaveBeenCalledTimes(1)
    await fetchLyricsWithFallback(song)
    expect(vi.mocked(qq.search)).toHaveBeenCalledTimes(1)
    await fetchLyricsWithFallback(song, true)
    expect(vi.mocked(qq.search)).toHaveBeenCalledTimes(2)
  })
  it('原源空 + 兜底命中：第二次调用仍返回兜底歌词（负缓存不遮挡）', async () => {
    clearLyricCache()
    const netease = fakeAdapter('netease', '')
    const qq = fakeAdapter('qq', '[00:00.00]QQ歌词', [
      mk({ id: 'qq1', title: '晴天', artist: '周杰伦', duration: 260, source: 'qq' }),
    ])
    mockGetMusicAdapter.mockImplementation((src) => {
      if (src === 'netease') return netease
      if (src === 'qq') return qq
      return fakeAdapter(src)
    })
    const song = mk({ id: '1', title: '晴天', artist: '周杰伦', source: 'netease', duration: 270 })
    expect((await fetchLyricsWithFallback(song)).rawLrc).toContain('QQ歌词')
    expect((await fetchLyricsWithFallback(song)).rawLrc).toContain('QQ歌词')
    // 兜底结果走 fallbackKey 缓存，不重复搜索；原源负缓存避免重复打原源接口
    expect(vi.mocked(qq.search)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(netease.getLyrics)).toHaveBeenCalledTimes(1)
  })

  it('in-flight 去重：并发调用共享同一个请求，只打一次接口', async () => {
    clearLyricCache()
    let resolveLyric!: (v: LyricData) => void
    const gate = new Promise<LyricData>((r) => { resolveLyric = r })
    const netease = fakeAdapter('netease')
    vi.mocked(netease.getLyrics).mockReturnValue(gate)
    mockGetMusicAdapter.mockReturnValue(netease)
    const song = mk({ id: '1', title: '晴天', artist: '周杰伦' })
    const p1 = fetchLyricsWithFallback(song)
    const p2 = fetchLyricsWithFallback(song)
    resolveLyric({ rawLrc: '[00:01.00]x' })
    expect((await p1).rawLrc).toContain('x')
    expect((await p2).rawLrc).toContain('x')
    expect(vi.mocked(netease.getLyrics)).toHaveBeenCalledTimes(1)
  })

  it('无标题/合集项不跨源搜索', async () => {
    clearLyricCache()
    const ad = fakeAdapter('netease', '')
    mockGetMusicAdapter.mockReturnValue(ad)
    expect((await fetchLyricsWithFallback(mk({ id: '1', title: '', artist: '周杰伦' }))).rawLrc).toBe('')
    expect((await fetchLyricsWithFallback(mk({ id: '1', title: '合集', artist: '', isCollection: true }))).rawLrc).toBe('')
    expect(vi.mocked(ad.search)).not.toHaveBeenCalled()
  })

  it('原源 yrc-only（weapi 歌词失败但 YRC 在）→ 直接返回，不触发跨源搜索；二次调用命中 yrc-only 缓存', async () => {
    clearLyricCache()
    const YRC = '[10200,6000](10200,600,0)一'
    const ad = fakeAdapter('netease', { rawLrc: '', yrc: YRC })
    mockGetMusicAdapter.mockReturnValue(ad)
    const song = mk({ id: '1', title: '晴天', artist: '周杰伦' })
    const lrc = await fetchLyricsWithFallback(song)
    expect(lrc.rawLrc).toBe('')
    expect(lrc.yrc).toBe(YRC)
    expect(vi.mocked(ad.search)).not.toHaveBeenCalled()
    // 缓存判定认 yrc：yrc-only 结果是正结果，二次调用直接返回（不重打原源、不跑兜底）
    await fetchLyricsWithFallback(song)
    expect(vi.mocked(ad.getLyrics)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(ad.search)).not.toHaveBeenCalled()
  })
})
