// packages/shared/src/video/tmdb.test.ts
import { describe, expect, it } from 'vitest'
import { isTmdbApiKey, matchTmdbCast, tmdbMediaTypeOf, tmdbNormName, type TmdbCastMember } from './tmdb'

function castMember(partial: Partial<TmdbCastMember> & { id: number; name: string }): TmdbCastMember {
  return {
    character: '',
    profilePath: null,
    photoUrl: '',
    order: 0,
    ...partial,
  }
}

describe('isTmdbApiKey', () => {
  it('接受 32 位十六进制 Key', () => {
    expect(isTmdbApiKey('9f5027096aa3bbd372c4bc57132190c5')).toBe(true)
    expect(isTmdbApiKey('9F5027096AA3BBD372C4BC57132190C5')).toBe(true)
  })

  it('拒绝空串/长度不足/非十六进制/误粘贴的报错文本', () => {
    expect(isTmdbApiKey('')).toBe(false)
    expect(isTmdbApiKey('  ')).toBe(false)
    expect(isTmdbApiKey('9f5027096aa3bbd372c4bc57132190c')).toBe(false)
    expect(isTmdbApiKey('9f5027096aa3bbd372c4bc57132190c5zz')).toBe(false)
    expect(isTmdbApiKey('http.ts:103 POST https://opencode.ai/zen/go/v1/chat/completions net::ERR_FAILED')).toBe(false)
  })
})

describe('tmdbMediaTypeOf', () => {
  it('识别电影/剧集/综艺', () => {
    expect(tmdbMediaTypeOf('电影')).toBe('movie')
    expect(tmdbMediaTypeOf('动作片')).toBe('movie')
    expect(tmdbMediaTypeOf('电视剧')).toBe('tv')
    expect(tmdbMediaTypeOf('综艺')).toBe('tv')
    expect(tmdbMediaTypeOf('动漫')).toBe('tv')
    expect(tmdbMediaTypeOf('')).toBeNull()
    expect(tmdbMediaTypeOf(undefined)).toBeNull()
  })
})

describe('tmdbNormName', () => {
  it('去括号/空格/分隔符并小写', () => {
    expect(tmdbNormName('John Doe (约翰·多伊)')).toBe('johndoe')
    expect(tmdbNormName(' 小李 ')).toBe('小李')
    expect(tmdbNormName('A·B')).toBe('ab')
  })
})

describe('matchTmdbCast', () => {
  const cast = [
    castMember({ id: 1, name: '张译', character: '安欣', order: 0 }),
    castMember({ id: 2, name: 'John Doe (约翰·多伊)', character: 'Bob', order: 1 }),
    castMember({ id: 3, name: '王宝强', character: 'X', order: 2 }),
    castMember({ id: 4, name: '刘德华', character: 'Y', order: 3 }),
  ]

  it('精确匹配并保持 cast order', () => {
    const hit = matchTmdbCast(['张译', '王宝强'], cast)
    expect(hit.map(c => c.id)).toEqual([1, 3])
  })

  it('括号英文名也能匹配本地中文名', () => {
    const hit = matchTmdbCast(['约翰·多伊'], cast)
    expect(hit.map(c => c.id)).toEqual([2])
  })

  it('无本地名单时退回前 12', () => {
    const hit = matchTmdbCast([], cast)
    expect(hit).toHaveLength(cast.length)
  })

  it('完全没匹配时退回 cast 前 12', () => {
    const hit = matchTmdbCast(['不存在的人'], cast)
    expect(hit.map(c => c.id)).toEqual([1, 2, 3, 4])
  })

  it('部分匹配只返回命中的', () => {
    const hit = matchTmdbCast(['张译', '路人甲'], cast)
    expect(hit.map(c => c.id)).toEqual([1])
  })
})
