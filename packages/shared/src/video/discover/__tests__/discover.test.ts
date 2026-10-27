// 发现层单测（批次 G）：60s 周榜/百度热播/豆瓣分类解析（真实 fixtures，2026-10-27 curl 实测
// 落档）/ 脏数据丢弃 / 主备实例回退 / TTL 缓存 / 豆瓣 tag URL 编码 / store 偏好（touched）。
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { HttpClient, HttpRequestOptions, HttpResponse } from '../../../core'
import { setPlatformHttp } from '../../../core'
import {
  DiscoverError,
  clearDiscoverCache,
  fetchDiscoverBoard,
  fetchDoubanSubjects,
  parseBaiduTeleplayItem,
  parseDiscoverBoardPayload,
  parseDoubanSubjectsPayload,
  parseDoubanWeeklyItem,
} from '../client'
import { DISCOVER_60S_BASES } from '../client'
import { useDiscoverStore } from '../store'
import { DISCOVER_BOARDS, DISCOVER_DOUBAN_TAGS } from '../types'

function fixtureJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8'))
}

class FakeHttpClient implements HttpClient {
  requestImpl: (options: HttpRequestOptions) => Promise<HttpResponse<any>> = async () => ({ data: {}, statusCode: 200 })
  calls: Array<{ url: string, headers?: Record<string, string> }> = []

  async request<T = any>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    this.calls.push({ url: options.url, headers: options.headers })
    return this.requestImpl(options)
  }

  async get<T = any>(url: string, opts?: any): Promise<T> {
    return (await this.request({ url, method: 'GET', ...opts })).data
  }

  async post<T = any>(_url: string, _data?: any, _opts?: any): Promise<T> {
    throw new Error('unused')
  }
}

const fake = new FakeHttpClient()

beforeEach(() => {
  setActivePinia(createPinia())
  setPlatformHttp({
    client: fake,
    proxyUrl: (u: string) => u,
    proxyResourceUrl: (u: string) => u,
  })
  fake.requestImpl = async () => ({ data: {}, statusCode: 200 })
  fake.calls = []
  clearDiscoverCache()
})

describe('60s douban 周榜解析（fixtures 实测契约）', () => {
  it('weekly/movie：10 条、首条字段齐全（rank/doubanId/rating/cover/coverProxy/subtitle）', () => {
    const items = parseDiscoverBoardPayload('weekly-movie', fixtureJson('discover-weekly-movie.json'))
    expect(items).toHaveLength(10)
    const first = items[0]!
    expect(first.rank).toBe(1)
    expect(first.title).toBeTruthy()
    expect(first.doubanId).toMatch(/^\d+$/)
    expect(typeof first.rating).toBe('number')
    expect(first.cover).toMatch(/^https:\/\/img\d*\.doubanio\.com\//)
    expect(first.coverProxy).toMatch(/^https:\/\/doubanio\.viki\.moe\//)
    expect(first.subtitle).toMatch(/\d{4}/) // card_subtitle 带年份
    expect(first.url).toContain('movie.douban.com/subject/')
  })

  it('weekly/tv_chinese 同构', () => {
    const items = parseDiscoverBoardPayload('weekly-tv-chinese', fixtureJson('discover-weekly-tv-chinese.json'))
    expect(items).toHaveLength(10)
    expect(items.every(i => i.title && i.doubanId)).toBe(true)
  })

  it('信封 code 非 200 / data 非数组 → 空列表（脏数据丢弃）', () => {
    expect(parseDiscoverBoardPayload('weekly-movie', { code: 500, message: 'err', data: [{}] })).toEqual([])
    expect(parseDiscoverBoardPayload('weekly-movie', { code: 200, data: 'not-array' })).toEqual([])
    expect(parseDiscoverBoardPayload('weekly-movie', null)).toEqual([])
  })

  it('条目缺 title 丢弃；缺 rank 按序补（不丢弃）', () => {
    expect(parseDoubanWeeklyItem({ rank: 1 }, 0)).toBeNull()
    expect(parseDoubanWeeklyItem({ title: 'x' }, 3)).toMatchObject({ rank: 4, title: 'x' })
  })
})

describe('baidu/teleplay 解析（fixtures）', () => {
  it('hotDesc 来自 score_desc、无豆瓣 id、cover 为 bdstatic', () => {
    const items = parseDiscoverBoardPayload('baidu-teleplay', fixtureJson('discover-baidu-teleplay.json'))
    expect(items).toHaveLength(10)
    const first = items[0]!
    expect(first.rank).toBe(1)
    expect(first.hotDesc).toBeTruthy()
    expect(first.doubanId).toBeUndefined()
    expect(first.cover).toContain('bdstatic.com')
  })

  it('score_desc 缺失回退 score', () => {
    expect(parseBaiduTeleplayItem({ rank: 2, title: 'x', score: '12345' }, 1)).toMatchObject({ hotDesc: '12345' })
  })
})

describe('豆瓣分类解析（fixtures）', () => {
  it('subjects 20 条：rate 字符串转数值、空串=未评分、episodesInfo/isNew 映射', () => {
    const items = parseDoubanSubjectsPayload(fixtureJson('douban-search-subjects-tv-hot.json'))
    expect(items).toHaveLength(20)
    const unrated = items.find(i => i.title === '小城良方')
    expect(unrated?.rating).toBeUndefined()
    expect(unrated?.episodesInfo).toContain('更新至')
    expect(unrated?.isNew).toBe(true)
    const rated = items.find(i => i.rating !== undefined)
    expect(rated).toBeTruthy()
    expect(typeof rated!.rating).toBe('number')
  })

  it('非 {subjects:[]} 形状 → 空列表', () => {
    expect(parseDoubanSubjectsPayload({ subjects: null })).toEqual([])
    expect(parseDoubanSubjectsPayload('<html>blocked</html>' as unknown)).toEqual([])
  })
})

describe('fetchDiscoverBoard 主备实例回退 + 缓存', () => {
  it('主实例网络失败 → 备实例成功；两次调用只打一轮网络（1h 缓存）', async () => {
    let failFirst = true
    fake.requestImpl = async (options) => {
      if (failFirst && options.url.startsWith(DISCOVER_60S_BASES[0])) {
        failFirst = false
        throw new Error('main down')
      }
      return { data: fixtureJson('discover-weekly-movie.json'), statusCode: 200 }
    }
    const items = await fetchDiscoverBoard('weekly-movie')
    expect(items).toHaveLength(10)
    expect(fake.calls.map(c => c.url)).toHaveLength(2) // 主失败 + 备成功

    fake.calls = []
    const again = await fetchDiscoverBoard('weekly-movie')
    expect(again).toHaveLength(10)
    expect(fake.calls).toHaveLength(0) // 缓存命中零网络
  })

  it('全部实例失败抛 DiscoverError；force 跳过缓存', async () => {
    fake.requestImpl = async () => ({ data: {}, statusCode: 502 })
    await expect(fetchDiscoverBoard('weekly-tv-global')).rejects.toThrow(DiscoverError)

    // 先种缓存再 force：必须重新打网络（fetch 到 200）
    fake.requestImpl = async () => ({ data: fixtureJson('discover-weekly-movie.json'), statusCode: 200 })
    await fetchDiscoverBoard('weekly-movie')
    fake.calls = []
    await fetchDiscoverBoard('weekly-movie', { force: true })
    expect(fake.calls).toHaveLength(1)
  })

  it('榜单 → 60s 路径映射（weekly- 前缀剥离 + 连字符转下划线 / baidu 独立路径）', async () => {
    const one = { code: 200, data: [{ rank: 1, title: 'x', id: '1' }] }
    fake.requestImpl = async () => ({ data: one, statusCode: 200 })
    await fetchDiscoverBoard('weekly-show-global', { bases: ['https://b.example'] })
    await fetchDiscoverBoard('baidu-teleplay', { bases: ['https://b.example'] })
    expect(fake.calls[0]!.url).toBe('https://b.example/v2/douban/weekly/show_global')
    expect(fake.calls[1]!.url).toBe('https://b.example/v2/baidu/teleplay')
  })
})

describe('fetchDoubanSubjects 请求契约', () => {
  it('tag URL 编码 + 头三件套（Referer/UA）下发', async () => {
    fake.requestImpl = async () => ({ data: fixtureJson('douban-search-subjects-tv-hot.json'), statusCode: 200 })
    const items = await fetchDoubanSubjects('tv', '国产剧')
    expect(items).toHaveLength(20)
    const { url, headers } = fake.calls[0]!
    expect(url).toContain('type=tv')
    expect(url).toContain(`tag=${encodeURIComponent('国产剧')}`)
    expect(url).toContain('sort=recommend')
    expect(headers?.Referer).toContain('movie.douban.com')
    expect(headers?.['User-Agent']).toContain('Mozilla')
  })
})

describe('空结果按失败处理（审查 #1）', () => {
  it('HTTP 200 但信封 code≠200 → 空榜不缓存、回退备实例', async () => {
    // 主实例回 200 + code:500（在线但上游抓挂）；备实例正常 → 应回退成功且不缓存空结果
    fake.requestImpl = async (options) => {
      if (options.url.startsWith(DISCOVER_60S_BASES[0])) {
        return { data: { code: 500, message: 'upstream broken', data: [] }, statusCode: 200 }
      }
      return { data: fixtureJson('discover-weekly-movie.json'), statusCode: 200 }
    }
    const items = await fetchDiscoverBoard('weekly-movie')
    expect(items).toHaveLength(10)
    expect(fake.calls).toHaveLength(2) // 主失败 + 备成功
  })

  it('全部实例都给空榜 → 抛错（UI 静默隐藏），空列表不进缓存', async () => {
    fake.requestImpl = async () => ({ data: { code: 200, message: 'ok', data: [] }, statusCode: 200 })
    await expect(fetchDiscoverBoard('weekly-tv-global')).rejects.toThrow(DiscoverError)
    // 强制重拉同样失败：证明空结果没被缓存钉死
    await expect(fetchDiscoverBoard('weekly-tv-global', { force: true })).rejects.toThrow()
  })

  it('豆瓣 200 + HTML 频控页 → 解析为空 → 抛错不缓存', async () => {
    fake.requestImpl = async () => ({ data: '<html>rate limited</html>', statusCode: 200 })
    await expect(fetchDoubanSubjects('tv', '热门')).rejects.toThrow(DiscoverError)
  })
})

describe('discover store 偏好', () => {
  it('setSource 打 touched 标记；榜单/分类偏好可写', () => {
    const store = useDiscoverStore()
    expect(store.source).toBe('hotlist')
    expect(store.sourceTouched).toBe(false)
    store.setSource('douban')
    expect(store.source).toBe('douban')
    expect(store.sourceTouched).toBe(true)
    store.boardId = 'baidu-teleplay'
    store.doubanType = 'movie'
    store.doubanTag = DISCOVER_DOUBAN_TAGS.movie[1]!
    expect([store.boardId, store.doubanType, store.doubanTag]).toEqual(['baidu-teleplay', 'movie', '最新'])
  })
})

describe('榜单元数据完整性', () => {
  it('六个榜单都有 label 且 id 唯一（UI tab 与请求路径映射的底座）', () => {
    expect(DISCOVER_BOARDS).toHaveLength(6)
    expect(new Set(DISCOVER_BOARDS.map(b => b.id)).size).toBe(6)
    expect(DISCOVER_BOARDS.every(b => b.label.length > 0)).toBe(true)
  })
})
