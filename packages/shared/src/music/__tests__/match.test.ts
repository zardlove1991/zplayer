import { describe, it, expect } from 'vitest'
import { normalizeTitle, primaryArtistOf, buildSearchKeyword, matchSong, isSameSong } from '../match'
import type { MusicSong } from '../adapters/types'

const mk = (o: Partial<MusicSong>): MusicSong => ({
  id: '1', title: '', artist: '', album: '', cover: '', duration: 0, source: 'x', ...o,
})

describe('normalizeTitle', () => {
  it('trim + lowercase + 去掉括号备注', () => {
    expect(normalizeTitle('  晴天 (Live)  ')).toBe('晴天')
    expect(normalizeTitle('晴天（伴奏）')).toBe('晴天')
    expect(normalizeTitle('Hello World')).toBe('hello world')
    expect(normalizeTitle('')).toBe('')
  })
})

describe('primaryArtistOf', () => {
  it('取第一个主歌手', () => {
    expect(primaryArtistOf(mk({ artist: '周杰伦/张惠妹' }))).toBe('周杰伦')
    expect(primaryArtistOf(mk({ artist: '周杰伦, 林俊杰' }))).toBe('周杰伦')
    expect(primaryArtistOf(mk({ artist: ' 陈奕迅 ' }))).toBe('陈奕迅')
    expect(primaryArtistOf(mk({ artist: '' }))).toBe('')
  })
})

describe('buildSearchKeyword', () => {
  it('标题 + 主歌手', () => {
    expect(buildSearchKeyword(mk({ title: '晴天', artist: '周杰伦/张惠妹' }))).toBe('晴天 周杰伦')
  })
  it('无歌手仅标题', () => {
    expect(buildSearchKeyword(mk({ title: '晴天', artist: '' }))).toBe('晴天')
  })
  it('无标题返回空', () => {
    expect(buildSearchKeyword(mk({ title: '', artist: '周杰伦' }))).toBe('')
  })
})

describe('matchSong 严格模式', () => {
  const original = mk({ id: 'o1', title: '晴天', artist: '周杰伦', duration: 270 })
  it('标题精确 + 主歌手 + 时长接近', () => {
    const hit = matchSong([
      mk({ id: 'c1', title: '晴天', artist: '周杰伦', duration: 269 }),
    ], original, true)
    expect(hit?.id).toBe('c1')
  })
  it('翻唱歌手不匹配', () => {
    expect(matchSong([mk({ id: 'c1', title: '晴天', artist: '林俊杰', duration: 269 })], original, true)).toBeUndefined()
  })
  it('时长偏差过大不匹配（双方 duration 都 >0）', () => {
    expect(matchSong([mk({ id: 'c1', title: '晴天', artist: '周杰伦', duration: 200 })], original, true)).toBeUndefined()
  })
  it('任一方 duration 为 0 跳过时长校验', () => {
    expect(matchSong([mk({ id: 'c1', title: '晴天', artist: '周杰伦', duration: 0 })], original, true)?.id).toBe('c1')
  })
  it('标题带括号备注也能匹配', () => {
    expect(matchSong([mk({ id: 'c1', title: '晴天 (Live)', artist: '周杰伦', duration: 269 })], original, true)?.id).toBe('c1')
  })
})

describe('matchSong 宽松模式（B 站）', () => {
  const original = mk({ id: 'o1', title: '晴天', artist: '周杰伦', duration: 270 })
  it('标题包含即命中，优先含原唱歌手的', () => {
    const hit = matchSong([
      mk({ id: 'c1', title: '【翻唱】晴天 - UP主', artist: 'UP主', duration: 0 }),
      mk({ id: 'c2', title: '晴天 周杰伦 官方MV', artist: '周杰伦', duration: 0 }),
    ], original, false)
    expect(hit?.id).toBe('c2')
  })
  it('无原唱歌手命中时回退第一个含歌名的', () => {
    const hit = matchSong([
      mk({ id: 'c1', title: '【翻唱】晴天 - UP主', artist: 'UP主', duration: 0 }),
    ], original, false)
    expect(hit?.id).toBe('c1')
  })
})

describe('isSameSong 身份键', () => {
  it('id + source 双字段相等才算同一首', () => {
    expect(isSameSong(mk({ id: 'a', source: 'kuwo' }), mk({ id: 'a', source: 'kuwo' }))).toBe(true)
    expect(isSameSong(mk({ id: 'a', source: 'kuwo' }), mk({ id: 'a', source: 'kugou' }))).toBe(false)
    expect(isSameSong(mk({ id: 'a', source: 'kuwo' }), mk({ id: 'b', source: 'kuwo' }))).toBe(false)
  })
  it('同 id 同 source 的不同对象实例视为同一首（队列同位替换后定位不丢）', () => {
    expect(isSameSong(mk({ id: 'a', source: 'kuwo', title: '旧标题' }), mk({ id: 'a', source: 'kuwo', title: '新标题' }))).toBe(true)
  })
})