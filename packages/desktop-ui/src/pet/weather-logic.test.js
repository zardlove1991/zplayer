import { describe, it, expect } from 'vitest'
import { classifyWeather, parseWeatherRaw, buildSystemHint } from './weather-logic'

describe('classifyWeather', () => {
  const mk = (weather, temp, aqi = 50, alarms = []) => ({ now: { weather, temp, aqi }, alarms })

  it('晴凉爽 → happy/null/sunny', () => {
    expect(classifyWeather(mk('晴', 28))).toEqual({ emotion: 'happy', accessory: null, scene: 'sunny' })
  })
  it('晴热(≥30) → mellow/shades/hot', () => {
    expect(classifyWeather(mk('晴', 32))).toEqual({ emotion: 'mellow', accessory: 'shades', scene: 'hot' })
  })
  it('雨 → mellow/umbrella/rain', () => {
    expect(classifyWeather(mk('小雨', 20))).toEqual({ emotion: 'mellow', accessory: 'umbrella', scene: 'rain' })
  })
  it('雪 → mellow/scarf/snow', () => {
    expect(classifyWeather(mk('中雪', -2))).toEqual({ emotion: 'mellow', accessory: 'scarf', scene: 'snow' })
  })
  it('冷(<5°C 无雪) → mellow/scarf/cold', () => {
    expect(classifyWeather(mk('阴', 3))).toEqual({ emotion: 'mellow', accessory: 'scarf', scene: 'cold' })
  })
  it('多云 → idle/null/mild', () => {
    expect(classifyWeather(mk('多云', 18))).toEqual({ emotion: 'idle', accessory: null, scene: 'mild' })
  })
  it('雾 → mellow/mask/haze', () => {
    expect(classifyWeather(mk('雾', 15))).toEqual({ emotion: 'mellow', accessory: 'mask', scene: 'haze' })
  })
  it('aqi>150 → mellow/mask/haze', () => {
    expect(classifyWeather(mk('多云', 20, 200))).toEqual({ emotion: 'mellow', accessory: 'mask', scene: 'haze' })
  })
  it('预警优先（即使晴天）→ alert/alert/alert', () => {
    expect(classifyWeather(mk('晴', 28, 50, [{ title: '暴雨橙色预警' }]))).toEqual({ emotion: 'alert', accessory: 'alert', scene: 'alert' })
  })
  it('无数据 → idle/null/unknown', () => {
    expect(classifyWeather(null)).toEqual({ emotion: 'idle', accessory: null, scene: 'unknown' })
    expect(classifyWeather({})).toEqual({ emotion: 'idle', accessory: null, scene: 'unknown' })
  })
  it('temp 为 null 不触发 cold/hot', () => {
    expect(classifyWeather(mk('晴', null))).toEqual({ emotion: 'happy', accessory: null, scene: 'sunny' })
  })
})

describe('parseWeatherRaw', () => {
  it('null/空 → null', () => {
    expect(parseWeatherRaw(null)).toBeNull()
    expect(parseWeatherRaw('')).toBeNull()
  })
  it('无效 JSON → null', () => {
    expect(parseWeatherRaw('{bad')).toBeNull()
  })
  it('pinia persist 结构 → data', () => {
    const raw = JSON.stringify({ city: { province: '广东', city: '广州' }, data: { now: { weather: '晴', temp: 28 }, updatedAt: Date.now() } })
    const w = parseWeatherRaw(raw)
    expect(w.now.weather).toBe('晴')
  })
  it('过期(>6h) → null', () => {
    const raw = JSON.stringify({ data: { now: { weather: '晴', temp: 28 }, updatedAt: Date.now() - 7 * 3600 * 1000 } })
    expect(parseWeatherRaw(raw)).toBeNull()
  })
})

describe('buildSystemHint', () => {
  it('无数据 → 只 base，不含"当前天气"', () => {
    const hint = buildSystemHint(null)
    expect(hint).toContain('你是 Z宝')
    expect(hint).not.toContain('当前天气')
  })
  it('有数据 → 注入天气', () => {
    const w = { city: { city: '广州' }, now: { weather: '晴', temp: 28, aqiName: '优' }, alarms: [] }
    const hint = buildSystemHint(w)
    expect(hint).toContain('广州')
    expect(hint).toContain('28°')
    expect(hint).toContain('晴')
    expect(hint).toContain('空气优')
  })
  it('有预警 → 注入预警', () => {
    const w = { city: { city: '广州' }, now: { weather: '暴雨', temp: 25 }, alarms: [{ title: '暴雨红色预警' }] }
    expect(buildSystemHint(w)).toContain('暴雨红色预警')
  })

  it('在放歌 → 注入"正在听"（含歌手）', () => {
    const hint = buildSystemHint(null, { playing: true, title: '晴天', artist: '周杰伦' })
    expect(hint).toContain('用户正在听：晴天 - 周杰伦')
  })
  it('在放歌但无歌手 → 只注歌名', () => {
    expect(buildSystemHint(null, { playing: true, title: '晴天', artist: '' })).toContain('用户正在听：晴天')
  })
  it('没在放歌 → 不注入"正在听"', () => {
    expect(buildSystemHint(null, { playing: false, title: '晴天', artist: '周杰伦' })).not.toContain('用户正在听')
    expect(buildSystemHint(null)).not.toContain('用户正在听')
  })
  it('天气 + 音乐同时注入', () => {
    const w = { city: { city: '广州' }, now: { weather: '晴', temp: 28 }, alarms: [] }
    const hint = buildSystemHint(w, { playing: true, title: '晴天', artist: '周杰伦' })
    expect(hint).toContain('广州')
    expect(hint).toContain('用户正在听：晴天 - 周杰伦')
  })
})
