import { describe, expect, it } from 'vitest'
import { DIRECT_MEDIA_URL, episodeNumberFromName, parseEpisodeCompound } from '../shared/episodes'

describe('parseEpisodeCompound', () => {
  it('标准「第N集$url」复合串', () => {
    expect(parseEpisodeCompound('第1集$https://cdn.example.com/s1/index.m3u8', 0)).toEqual({
      name: '第1集',
      url: 'https://cdn.example.com/s1/index.m3u8',
    })
  })

  it('URL 内含 $ 不误拆（首个 $ 分割）', () => {
    const { name, url } = parseEpisodeCompound('02$https://x.example.com/p?a=1$b=2', 1)
    expect(name).toBe('02')
    expect(url).toBe('https://x.example.com/p?a=1$b=2')
  })

  it('无 $ 整串当 URL，集名回退第N集', () => {
    expect(parseEpisodeCompound('https://x.example.com/v.mp4', 4)).toEqual({
      name: '第5集',
      url: 'https://x.example.com/v.mp4',
    })
  })

  it('空集名回退第N集', () => {
    expect(parseEpisodeCompound('$https://x/v.m3u8', 0).name).toBe('第1集')
  })
})

describe('episodeNumberFromName', () => {
  it.each([
    ['第12集', 12],
    ['第3话', 3],
    ['12', 12],
    ['第07期', 7],
    ['预告', null],
    ['第0集', null],
  ])('%s → %s', (name, expected) => {
    expect(episodeNumberFromName(name)).toBe(expected)
  })
})

describe('DIRECT_MEDIA_URL（与 usePlaybackSource 同步孪生）', () => {
  it('带扩展名命中（含 query/hash）', () => {
    expect(DIRECT_MEDIA_URL.test('https://x/v.m3u8?sign=abc')).toBe(true)
    expect(DIRECT_MEDIA_URL.test('https://x/v.MP4')).toBe(true)
    expect(DIRECT_MEDIA_URL.test('https://x/index.m3u8#a/b')).toBe(true)
  })

  it('无扩展名播放页不命中', () => {
    expect(DIRECT_MEDIA_URL.test('https://x/play/abc123')).toBe(false)
    expect(DIRECT_MEDIA_URL.test('https://x/v.m3u8backup')).toBe(false)
  })
})
