// packages/shared/src/weather/__tests__/tencent.test.ts
// 腾讯天气适配器解析 + 城市列表匹配单测（fixture 为 2026-08 实测真实返回）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HttpClient } from '../../core/types'
import { TencentWeatherAdapter } from '../adapters/tencent'
import { CITY_LIST, findCity, matchCity } from '../data/city-list'
import fixture from './fixtures/tencent-guangzhou.json'

class FakeHttpClient implements HttpClient {
  constructor(private payload: unknown) {}

  async get<T = any>(): Promise<T> {
    return this.payload as T
  }

  async post<T = any>(): Promise<T> {
    throw new Error('unused')
  }

  async request<T = any>(): Promise<any> {
    throw new Error('unused')
  }
}

describe('TencentWeatherAdapter', () => {
  const adapter = new TencentWeatherAdapter(new FakeHttpClient(fixture))

  afterEach(() => {
    vi.useRealTimers()
  })

  it('解析实时 / 逐小时 / 7 天 / 指数', async () => {
    // fixture 为 2026-08-09 实测：forecast_24h key0 是昨天(08-08)，今天必须是 08-09
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-09T21:00:00+08:00'))
    const data = await adapter.fetchWeather({ province: '广东', city: '广州' })

    expect(data.city).toEqual({ province: '广东', city: '广州' })
    expect(data.now.temp).toBeGreaterThan(-50)
    expect(data.now.temp).toBeLessThan(60)
    expect(data.now.weather).toBeTruthy()
    expect(data.now.aqiName).toBeTruthy()

    expect(data.daily.length).toBeGreaterThanOrEqual(7)
    expect(data.daily[0].date).toBe('2026-08-09') // 必须跳过昨天的 key0
    expect(data.daily[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(data.daily[0].tempMax).toBeGreaterThan(data.daily[0].tempMin)
    expect(data.daily[0].sunrise).toMatch(/^\d{2}:\d{2}$/)
    expect(data.daily[0].sunset).toMatch(/^\d{2}:\d{2}$/)

    expect(data.hourly.length).toBeGreaterThan(0)
    expect(data.hourly.length).toBeLessThanOrEqual(24)
    for (const h of data.hourly) {
      expect(h.time).toMatch(/^\d{2}:\d{2}$/)
      expect(h.weather).toBeTruthy()
    }

    expect(data.indices.length).toBeGreaterThan(5)
    const clothes = data.indices.find((i) => i.name.includes('穿衣'))
    expect(clothes?.level).toBeTruthy()
    expect(clothes?.detail).toBeTruthy()
  })

  it('空数据城市抛错', async () => {
    const emptyAdapter = new TencentWeatherAdapter(new FakeHttpClient({ status: 200, message: 'OK', data: {} }))
    await expect(emptyAdapter.fetchWeather({ province: 'X', city: 'Y' })).rejects.toThrow(/未获取到/)
  })

  it('解析真实预警字段（type_name/level_name/detail）并过滤空项', async () => {
    // 2026-08-09 实测南京返回：alarm 项无 title/text，真实字段是 type_name/level_name/detail
    const payload = JSON.parse(JSON.stringify(fixture)) as any
    payload.data.alarm = [
      { type_name: '台风', level_name: '蓝色', detail: '南京市气象台发布台风蓝色预警：请注意防范。', city: '南京市' },
      { type_name: '暴雨', level_name: '黄色', detail: '南京市气象台发布暴雨黄色预警。', city: '南京市' },
      { title: '', level: '', type: '', text: '' },
    ]
    const alarmAdapter = new TencentWeatherAdapter(new FakeHttpClient(payload))
    const data = await alarmAdapter.fetchWeather({ province: '江苏', city: '南京' })

    expect(data.alarms).toHaveLength(2)
    expect(data.alarms[0]).toEqual({
      title: '台风蓝色预警',
      level: '蓝色',
      type: '台风',
      text: '南京市气象台发布台风蓝色预警：请注意防范。',
    })
    expect(data.alarms[1].title).toBe('暴雨黄色预警')
  })
})

describe('city-list', () => {
  it('内置列表包含 34 省级', () => {
    expect(CITY_LIST.length).toBe(34)
    expect(CITY_LIST.some((p) => p.name === '广东' && p.cities.includes('广州'))).toBe(true)
  })

  it('精确匹配直辖市', () => {
    expect(findCity('北京', '北京')).toEqual({ province: '北京', city: '北京' })
  })

  it('模糊匹配省份名（定位反查）', () => {
    expect(matchCity('广东省', '广州')).toEqual({ province: '广东', city: '广州' })
    expect(matchCity('', '苏州')).toEqual({ province: '江苏', city: '苏州' })
  })

  it('无匹配返回 null', () => {
    expect(matchCity('', '不存在市')).toBeNull()
  })
})