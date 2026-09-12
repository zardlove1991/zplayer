import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  BANGUMI_DATA_URL,
  buildWeeklyIndex,
  cnWeekdayTime,
  isSafePublicHttpUrl,
  loadWeeklySchedule,
  matchSchedule,
  parseWeeklyBroadcast,
  type BangumiDataItem,
} from '../bangumi-schedule'
import { setPlatformHttp } from '../../core/http'
import type { HttpRequestOptions, HttpResponse } from '../../core/types'

describe('isSafePublicHttpUrl（出网守卫：仅 https + 公网 host）', () => {
  it('放行公网 https', () => {
    expect(isSafePublicHttpUrl('https://cdn.jsdelivr.net/npm/bangumi-data/dist/data.json')).toBe(true)
    expect(isSafePublicHttpUrl('https://api.example.com/x')).toBe(true)
  })

  it('拒绝 http 明文与私有/保留地址', () => {
    expect(isSafePublicHttpUrl('http://cdn.jsdelivr.net/x')).toBe(false)
    expect(isSafePublicHttpUrl('http://localhost:5173/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://localhost/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://api.localhost/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://127.0.0.1/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://10.1.2.3/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://192.168.9.101/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://172.16.0.1/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://172.31.255.1/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://169.254.169.254/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://100.64.0.1/x')).toBe(false)
    expect(isSafePublicHttpUrl('https://::1/x')).toBe(false)
    expect(isSafePublicHttpUrl('not a url')).toBe(false)
  })

  it('放行 172.32+/100.64 段外的公网段', () => {
    expect(isSafePublicHttpUrl('https://172.32.0.1/x')).toBe(true)
    expect(isSafePublicHttpUrl('https://100.1.2.3/x')).toBe(true)
  })
})

describe('parseWeeklyBroadcast（R/<ISO>/P<N>D 周更声明）', () => {
  it('标准 P7D 声明 → 首播毫秒 + 间隔天数', () => {
    const r = parseWeeklyBroadcast({ broadcast: 'R/2026-08-12T14:00:00.000Z/P7D', begin: '2026-08-12T14:00:00.000Z' })
    expect(r).toEqual({ beginMs: Date.parse('2026-08-12T14:00:00.000Z'), intervalDays: 7 })
  })

  it('无声明/空串/坏格式/零间隔 → null', () => {
    expect(parseWeeklyBroadcast({ broadcast: undefined })).toBeNull()
    expect(parseWeeklyBroadcast({ broadcast: '' })).toBeNull()
    expect(parseWeeklyBroadcast({ broadcast: 'R/not-a-date/P7D' })).toBeNull()
    expect(parseWeeklyBroadcast({ broadcast: 'R/2026-08-12T14:00:00.000Z/P0D' })).toBeNull()
    expect(parseWeeklyBroadcast({ broadcast: '每周三更新' })).toBeNull()
  })
})

describe('cnWeekdayTime（UTC → Asia/Shanghai 固定 +8h）', () => {
  it('2026-08-12T14:00Z = 北京周三 22:00', () => {
    expect(cnWeekdayTime(Date.parse('2026-08-12T14:00:00.000Z'))).toEqual({ weekday: 3, time: '22:00' })
  })

  it('跨日：2026-09-04T16:00Z = 北京周六 00:00（星期随 +8h 进位）', () => {
    expect(cnWeekdayTime(Date.parse('2026-09-04T16:00:00.000Z'))).toEqual({ weekday: 6, time: '00:00' })
  })

  it('周日表示为 7 而非 0', () => {
    // 2026-09-05T16:30Z（周六）+8h = 北京 2026-09-06 00:30 周日
    expect(cnWeekdayTime(Date.parse('2026-09-05T16:30:00.000Z')).weekday).toBe(7)
  })
})

// ---- buildWeeklyIndex / matchSchedule（纯函数）----

const NOW = Date.parse('2026-09-12T00:00:00.000Z')

function item(partial: Partial<BangumiDataItem>): BangumiDataItem {
  return { title: 'x', ...partial }
}

describe('buildWeeklyIndex（在播周更过滤 + 索引）', () => {
  const items: BangumiDataItem[] = [
    item({
      title: '敗犬女主太多了！',
      titleTranslate: { 'zh-Hans': ['败犬女主太多了！'] },
      begin: '2026-08-12T14:00:00.000Z',
      broadcast: 'R/2026-08-12T14:00:00.000Z/P7D',
      end: null,
    }),
    item({ title: '已完结番', begin: '2026-06-01T00:00:00Z', broadcast: 'R/2026-06-01T00:00:00Z/P7D', end: '2026-08-01T00:00:00Z' }),
    item({ title: '无放送表网飞番', begin: '2026-09-01T00:00:00Z', broadcast: '', end: null }),
    item({ title: '长寿周更番', titleTranslate: { 'zh-Hans': ['名侦探柯南'] }, begin: '1996-01-08T00:00:00Z', broadcast: 'R/1996-01-08T00:00:00Z/P7D', end: null }),
    item({ title: '远期档期番', begin: '2027-01-01T00:00:00Z', broadcast: 'R/2027-01-01T00:00:00Z/P7D', end: null }),
    item({ title: '即将开播', titleTranslate: { 'zh-Hans': ['即将开播番'] }, begin: '2026-09-20T15:00:00Z', broadcast: 'R/2026-09-20T15:00:00Z/P7D', end: null }),
  ]

  it('只收在播（P7D + 未完结 + 非远期档期）', () => {
    const index = buildWeeklyIndex(items, NOW)
    const titles = [...index.byKey.values()].map(s => s.title)
    expect(titles).toContain('败犬女主太多了！')
    expect(titles).toContain('即将开播番')
    expect(titles).not.toContain('已完结番')
    expect(titles).not.toContain('无放送表网飞番')
    expect(titles).not.toContain('远期档期番')
  })

  it('end=null 的长寿周更番（begin 几十年前）不被窗口过滤', () => {
    const index = buildWeeklyIndex(items, NOW)
    expect(matchSchedule(index, '名侦探柯南')).toMatchObject({ title: '名侦探柯南', weekday: 1 })
  })

  it('条目带上海时区星期/时刻（败犬：北京周三 22:00）', () => {
    const index = buildWeeklyIndex(items, NOW)
    const hit = matchSchedule(index, '败犬女主太多了！')
    expect(hit).toMatchObject({ weekday: 3, time: '22:00', intervalDays: 7 })
  })
})

describe('matchSchedule（精确 → 模糊包含，宁缺毋滥）', () => {
  const items: BangumiDataItem[] = [
    item({
      title: '怪獣8号',
      titleTranslate: { 'zh-Hans': ['怪兽8号'] },
      begin: '2026-04-04T15:00:00Z',
      broadcast: 'R/2026-04-04T15:00:00Z/P7D',
      end: null,
    }),
    item({
      title: '敗犬女主太多了！',
      titleTranslate: { 'zh-Hans': ['败犬女主太多了！'] },
      begin: '2026-08-12T14:00:00.000Z',
      broadcast: 'R/2026-08-12T14:00:00.000Z/P7D',
      end: null,
    }),
  ]
  const index = buildWeeklyIndex(items, NOW)

  it('精确命中（含标点折叠：半角!与全角！同 key）', () => {
    expect(matchSchedule(index, '怪兽8号')?.title).toBe('怪兽8号')
    expect(matchSchedule(index, '败犬女主太多了!')).not.toBeNull()
  })

  it('CMS 带季号而数据集无季号 → 模糊包含命中', () => {
    const hit = matchSchedule(index, '败犬女主太多了！ 第二季')
    expect(hit?.title).toBe('败犬女主太多了！')
  })

  it('全角数字折叠：怪兽８号 ≈ 怪兽8号', () => {
    expect(matchSchedule(index, '怪兽８号')?.title).toBe('怪兽8号')
  })

  it('短语太短（<4 字）不做包含，防误伤', () => {
    expect(matchSchedule(index, '怪兽')).toBeNull()
    expect(matchSchedule(index, '8号')).toBeNull()
  })

  it('完全不相干 / 空 → null', () => {
    expect(matchSchedule(index, '狂飙')).toBeNull()
    expect(matchSchedule(index, '')).toBeNull()
  })
})

// ---- loadWeeklySchedule（mock http 全链路 + 缓存）----

const state = {
  calls: [] as string[],
  payload: null as null | { statusCode: number, body: unknown },
}

async function mockRequest(options: HttpRequestOptions): Promise<HttpResponse> {
  state.calls.push(options.url)
  const p = state.payload
  if (!p) return { statusCode: 404, data: '' }
  return { statusCode: p.statusCode, data: p.body as any }
}

const SLIM_ITEMS: BangumiDataItem[] = [
  item({
    title: '怪獣8号',
    titleTranslate: { 'zh-Hans': ['怪兽8号'] },
    begin: '2026-04-04T15:00:00Z',
    broadcast: 'R/2026-04-04T15:00:00Z/P7D',
    end: null,
  }),
]

beforeEach(() => {
  state.calls = []
  state.payload = { statusCode: 200, body: { items: SLIM_ITEMS } }
  vi.restoreAllMocks()
  setPlatformHttp({ client: { request: mockRequest, get: async () => ({}), post: async () => ({}) }, proxyUrl: (u: string) => u, proxyResourceUrl: (u: string) => u } as any)
})

describe('loadWeeklySchedule（缓存 + in-flight 去重 + 失败降级）', () => {
  it('首次拉取失败（HTTP 错误/数据为空）且无缓存 → 抛错（本用例须先于成功用例，vitest 按声明顺序执行）', async () => {
    state.payload = { statusCode: 503, body: 'oops' }
    await expect(loadWeeklySchedule({ force: true })).rejects.toThrow('HTTP 503')

    state.payload = { statusCode: 200, body: { items: [] } }
    await expect(loadWeeklySchedule({ force: true })).rejects.toThrow('数据为空')

    expect(state.calls).toHaveLength(2)
  })

  it('成功拉取并建索引；TTL 内复用缓存不重发请求；force 重拉', async () => {
    const t0 = Date.parse('2026-09-12T00:00:00Z')
    const index = await loadWeeklySchedule({ force: true, now: t0 })
    expect(index.byKey.get('怪兽8号|s1')?.title).toBe('怪兽8号')
    expect(state.calls).toEqual([BANGUMI_DATA_URL])

    const again = await loadWeeklySchedule({ now: t0 + 60 * 60 * 1000 })
    expect(state.calls).toHaveLength(1)
    expect(again).toBe(index)

    const forced = await loadWeeklySchedule({ force: true, now: t0 + 60 * 60 * 1000 })
    expect(state.calls).toHaveLength(2)
    expect(forced).not.toBe(index)
  })

  it('重拉失败但有旧缓存 → 降级返回旧缓存不抛错，旧缓存内容不变', async () => {
    state.payload = { statusCode: 503, body: 'oops' }
    const stale = await loadWeeklySchedule({ force: true, now: Date.parse('2026-09-12T02:00:00Z') })
    expect(stale.byKey.get('怪兽8号|s1')?.title).toBe('怪兽8号')
    expect(state.calls).toHaveLength(1)
  })
})
