// packages/shared/src/video/tmdb.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanTmdbKeyword, isTmdbApiKey, matchTmdbCast, tmdbKeywordCandidates, tmdbMediaTypeOf, tmdbNormName, tmdbClearSessionCaches, tmdbGetPersonCredits, tmdbSearch, type TmdbCastMember } from './tmdb'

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

  it('命中时附带本地中文名 localName，供站内搜索使用', () => {
    const hit = matchTmdbCast(['张译'], cast)
    expect(hit[0].id).toBe(1)
    expect(hit[0].localName).toBe('张译')
    const noHit = matchTmdbCast(['不存在的人'], cast)
    expect(noHit[0].localName).toBeUndefined()
  })

  it('部分匹配只返回命中的', () => {
    const hit = matchTmdbCast(['张译', '路人甲'], cast)
    expect(hit.map(c => c.id)).toEqual([1])
  })
})

// ---------- 搜索增强（多轮候选 + 语言回退） ----------
const mocks = vi.hoisted(() => ({
  http: vi.fn(),
  proxyUrl: vi.fn((u: string) => u),
}))

vi.mock('../core', () => ({
  http: mocks.http,
  proxyUrl: mocks.proxyUrl,
}))

function movieResult(id: number, title: string, date: string) {
  return { id, media_type: 'movie', title, release_date: date, vote_average: 0 }
}

function tvResult(id: number, name: string, date: string) {
  return { id, media_type: 'tv', name, first_air_date: date, vote_average: 0 }
}

function tvResultWithOriginal(id: number, name: string, originalName: string, date: string) {
  return { id, media_type: 'tv', name, original_name: originalName, first_air_date: date, vote_average: 0 }
}

/** 让 http mock 按 (query, language) 返回 TMDB results。 */
function mockSearch(handler: (query: string, language: string) => any[]) {
  mocks.http.mockImplementation(async ({ params }: any) => ({
    data: { results: handler(params.query, params.language) },
    statusCode: 200,
  }))
}

describe('cleanTmdbKeyword', () => {
  it('剔除全集/更新至X集/高清/国语等 CMS 噪声', () => {
    expect(cleanTmdbKeyword('夏色之云掀起恋爱与风暴 更新至06集 高清')).toBe('夏色之云掀起恋爱与风暴')
    expect(cleanTmdbKeyword('三体 第一季 全集 国语')).toBe('三体')
    expect(cleanTmdbKeyword('谍影重重5 1080P')).toBe('谍影重重5')
  })

  it('无噪声时原样返回并整理空格', () => {
    expect(cleanTmdbKeyword('  夏色之云掀起恋爱与风暴  ')).toBe('夏色之云掀起恋爱与风暴')
  })
})

describe('tmdbKeywordCandidates', () => {
  it('无英文名/无分隔符时只有清理后的原名', () => {
    expect(tmdbKeywordCandidates('夏色之云掀起恋爱与风暴 高清')).toEqual(['夏色之云掀起恋爱与风暴'])
  })

  it('有英文名时按「中文名 → 英文名」排序', () => {
    expect(tmdbKeywordCandidates('夏色之云掀起恋爱与风暴', 'Your Summer, My Storm')).toEqual([
      '夏色之云掀起恋爱与风暴',
      'Your Summer, My Storm',
    ])
  })

  it('中文冒号/顿号拆分出主标题片段', () => {
    expect(tmdbKeywordCandidates('夏色之云：掀起恋爱与风暴')).toEqual([
      '夏色之云：掀起恋爱与风暴',
      '夏色之云',
    ])
    expect(tmdbKeywordCandidates('你的名字。')).toEqual(['你的名字。'])
  })

  it('英文名与中文名重复时去重', () => {
    expect(tmdbKeywordCandidates('Your Summer, My Storm', 'Your Summer, My Storm')).toEqual(['Your Summer, My Storm'])
  })
})

describe('tmdbSearch 多轮搜索', () => {
  beforeEach(() => {
    tmdbClearSessionCaches()
    mocks.http.mockReset()
    mocks.proxyUrl.mockImplementation((u: string) => u)
  })

  it('zh 空结果时回退 en-US 命中（新番只有英文索引）', async () => {
    mockSearch((query, lang) => (lang === 'zh-CN' ? [] : [tvResult(323563, 'Your Summer, My Storm', '2026-07-11')]))
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '夏色之云掀起恋爱与风暴')
    expect(r?.id).toBe(323563)
    expect(r?.title).toBe('Your Summer, My Storm')
  })

  it('英文名（vod_en）候选兜底命中', async () => {
    mockSearch((query) => (query === 'Your Summer, My Storm' ? [tvResult(323563, 'Your Summer, My Storm', '2026-07-11')] : []))
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '夏色之云掀起恋爱与风暴', null, null, 'Your Summer, My Storm')
    expect(r?.id).toBe(323563)
  })

  it('中文精确命中时只发一次请求（提前停止）', async () => {
    mockSearch((query) => (query === '肖申克的救赎' ? [movieResult(1, '肖申克的救赎', '1994-10-14')] : []))
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '肖申克的救赎')
    expect(r?.id).toBe(1)
    expect(mocks.http).toHaveBeenCalledTimes(1)
  })

  it('zh/en 两轮结果按 id 去重后取最优', async () => {
    mockSearch((query, lang) => (query === '夏色之云掀起恋爱与风暴' && lang === 'zh-CN'
      ? [movieResult(1, 'A', '2020-01-01')]
      : [movieResult(1, 'A', '2020-01-01'), movieResult(2, 'B', '2020-01-01')]))
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '夏色之云掀起恋爱与风暴')
    expect(mocks.http).toHaveBeenCalledTimes(2)
    expect(r?.id).toBe(1)
  })

  it('拆分候选弱匹配（「夏色之云」→「夏色奇迹」）被丢弃，返回 null', async () => {
    mockSearch((query) => (query === '夏色之云' ? [tvResult(46040, '夏色奇迹', '2012-04-06')] : []))
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '夏色之云：掀起恋爱与风暴')
    expect(r).toBeNull()
  })

  it('拆分候选强匹配（片名包含片段）可命中', async () => {
    mockSearch((query) => (query === '你的名字' ? [movieResult(372058, '你的名字。', '2016-08-26')] : []))
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '你的名字：剧场版')
    expect(r?.id).toBe(372058)
  })

  it('同年份同标题按年份加权选最优', async () => {
    mockSearch((query, lang) => (lang === 'zh-CN'
      ? [movieResult(1, '三体', '2023-01-15'), movieResult(2, '三体', '2025-01-01')]
      : []))
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '三体', '2023')
    expect(r?.id).toBe(1)
  })

  it('所有轮次都空时返回 null', async () => {
    mockSearch(() => [])
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '完全不存在的片名')
    expect(r).toBeNull()
  })

  it('返回 originalTitle（original_name，供 AniList 搜索）', async () => {
    mockSearch(() => [tvResultWithOriginal(142503, '进击的巨人 Final Season', '進撃の巨人 The Final Season', '2020-12-07')])
    const r = await tmdbSearch('9f5027096aa3bbd372c4bc57132190c5', '进击的巨人 Final Season')
    expect(r?.originalTitle).toBe('進撃の巨人 The Final Season')
  })
})

describe('tmdbGetPersonCredits', () => {
  beforeEach(() => {
    tmdbClearSessionCaches()
    mocks.http.mockReset()
    mocks.proxyUrl.mockImplementation((u: string) => u)
  })

  it('cast+crew 合并、按热度排序、按 (id, mediaType) 去重、过滤非影视/无标题', async () => {
    mocks.http.mockImplementation(async () => ({
      data: {
        cast: [
          { id: 1, media_type: 'movie', title: 'A', release_date: '2020-01-01', character: '角色A', popularity: 5 },
          { id: 2, media_type: 'tv', name: 'B', first_air_date: '2021-05-05', character: '角色B', popularity: 10 },
          { id: 1, media_type: 'movie', title: 'A', release_date: '2020-01-01', character: '角色A2', popularity: 3 },
          { id: 3, media_type: 'person', title: 'X', popularity: 100 },
          { id: 4, media_type: 'movie', title: '', popularity: 1 },
        ],
        crew: [
          { id: 5, media_type: 'movie', title: 'C', release_date: '2019-03-03', popularity: 7 },
        ],
      },
      statusCode: 200,
    }))
    const works = await tmdbGetPersonCredits('9f5027096aa3bbd372c4bc57132190c5', 123)
    expect(works.map(w => w.title)).toEqual(['B', 'C', 'A'])
    expect(works[0].year).toBe('2021')
    expect(works[0].character).toBe('角色B')
    expect(works[0].mediaType).toBe('tv')
    expect(works).toHaveLength(3)
  })

  it('limit 截断', async () => {
    mocks.http.mockImplementation(async () => ({
      data: {
        cast: [
          { id: 1, media_type: 'movie', title: 'A', release_date: '2020-01-01', popularity: 1 },
          { id: 2, media_type: 'movie', title: 'B', release_date: '2020-01-01', popularity: 2 },
          { id: 3, media_type: 'movie', title: 'C', release_date: '2020-01-01', popularity: 3 },
        ],
      },
      statusCode: 200,
    }))
    const works = await tmdbGetPersonCredits('9f5027096aa3bbd372c4bc57132190c5', 123, 2)
    expect(works.map(w => w.title)).toEqual(['C', 'B'])
  })
})
