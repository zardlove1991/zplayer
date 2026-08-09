// packages/shared/src/weather/adapters/tencent.ts
// 腾讯天气适配器（wis.qq.com/weather/common，天气.qq.com 同源数据）。
//
// 选型原因（2026-08 实测）：
// - 免费、无需 API Key、无需 Referer、HTTPS 直连（APP 端无 ATS/明文限制问题）
// - 数据全：实时（以当前小时预报近似）+ 48h 逐小时 + 7 天 + 生活指数 + 预警 + 尾号限行 + 日出日落
// - 覆盖中国大陆 + 港澳台（province + city 两级参数）
// - 注意：这是腾讯网页版内部接口（非官方开放 API），字段以实测为准，解析做了容错。
import type { HttpClient } from '@zplayer/shared/core'
import { useHttpClient } from '@zplayer/shared/core'
import type {
  IWeatherAdapter, WeatherAlarm, WeatherCity, WeatherDaily, WeatherData, WeatherHourly, WeatherIndex, WeatherNow,
} from '../types'

const WEATHER_TYPES = 'forecast_1h|forecast_24h|index|alarm|limit|tips|rise'

interface TencentIndexItem {
  name?: string
  info?: string
  detail?: string
}

interface TencentHourlyItem {
  degree?: string
  weather?: string
  weather_code?: string
  wind_direction?: string
  wind_power?: string
  /** YYYYMMDDHHmmss */
  update_time?: string
}

interface TencentDailyItem {
  time?: string
  day_weather?: string
  day_weather_code?: string
  night_weather?: string
  night_weather_code?: string
  max_degree?: string
  min_degree?: string
  day_wind_direction?: string
  day_wind_power?: string
  aqi?: number | string
  aqi_name?: string
}

interface TencentAlarmItem {
  title?: string
  level?: string
  type?: string
  text?: string
  // 实测腾讯 alarm 字段（2026-08-09 南京样本）：没有 title/text，真实字段是
  // type_name / level_name / detail / city / info / update_time / url
  type_name?: string
  level_name?: string
  detail?: string
  city?: string
}

interface TencentResponse {
  status?: number
  message?: string
  data?: {
    forecast_1h?: Record<string, TencentHourlyItem>
    forecast_24h?: Record<string, TencentDailyItem>
    index?: Record<string, TencentIndexItem | string>
    alarm?: TencentAlarmItem[]
    limit?: { tail_number?: string; time?: string }
    rise?: Record<string, { sunrise?: string; sunset?: string; time?: string }>
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** YYYYMMDDHHmmss → Date（按东八区解释，避免依赖运行设备时区） */
function parseTencentTime(s: string | undefined): Date | null {
  if (!s || !/^\d{14}$/.test(s)) return null
  const y = Number(s.slice(0, 4))
  const mo = Number(s.slice(4, 6))
  const d = Number(s.slice(6, 8))
  const h = Number(s.slice(8, 10))
  const mi = Number(s.slice(10, 12))
  const sec = Number(s.slice(12, 14))
  return new Date(Date.UTC(y, mo - 1, d, h - 8, mi, sec)) // UTC 中减去 8 小时 = 东八区
}

/** 今天日期 YYYY-MM-DD（按东八区墙钟时间，与 parseTencentTime 对齐） */
function todayStr(): string {
  const now = new Date(Date.now() + 8 * 3600 * 1000)
  return `${now.getUTCFullYear()}-${pad2(now.getUTCMonth() + 1)}-${pad2(now.getUTCDate())}`
}

function toNumber(v: string | number | undefined): number | null {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function toHourLabel(d: Date | null): string {
  if (!d) return ''
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
}

export class TencentWeatherAdapter implements IWeatherAdapter {
  readonly id = 'tencent'
  readonly name = '腾讯天气'

  private http: HttpClient

  constructor(http?: HttpClient) {
    this.http = http ?? useHttpClient()
  }

  async fetchWeather(city: WeatherCity): Promise<WeatherData> {
    const resp = await this.http.get<TencentResponse>('https://wis.qq.com/weather/common', {
      params: {
        source: 'xw',
        weather_type: WEATHER_TYPES,
        province: city.province,
        city: city.city,
      },
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49',
      },
    })

    if (resp?.status !== 200 || !resp.data) {
      throw new Error(`腾讯天气接口异常：${resp?.message || '未知错误'}`)
    }
    const data = resp.data

    const dailyRaw = Object.values(data.forecast_24h || {}).sort((a, b) =>
      (a.time || '').localeCompare(b.time || ''),
    )
    const hourlyRaw = Object.values(data.forecast_1h || {}).sort((a, b) =>
      (a.update_time || '').localeCompare(b.update_time || ''),
    )

    if (!dailyRaw.length && !hourlyRaw.length) {
      throw new Error(`未获取到 ${city.city} 的天气数据，请确认城市名称`)
    }

    // 实时：当前小时预报近似；空气质量取今天 daily 的 aqi。
    // 关键坑：腾讯返回的 forecast_24h 键 0 可能是昨天（实测广州 key0 = 昨天），
    // 必须按日期 >= 今天过滤，不能直接取数组第 0 项当今天。
    const firstHour = hourlyRaw[0]
    const futureDays = dailyRaw.filter((d) => (d.time || '') >= todayStr())
    const todayDaily = futureDays[0] ?? null
    const now: WeatherNow = {
      temp: toNumber(firstHour?.degree ?? todayDaily?.max_degree) ?? 0,
      weather: firstHour?.weather || todayDaily?.day_weather || '',
      weatherCode: firstHour?.weather_code || todayDaily?.day_weather_code || '',
      windDir: firstHour?.wind_direction || todayDaily?.day_wind_direction || '',
      windScale: firstHour?.wind_power || todayDaily?.day_wind_power || '',
      humidity: null,
      pressure: null,
      visibility: null,
      aqi: toNumber(todayDaily?.aqi),
      aqiName: todayDaily?.aqi_name || '',
    }

    const riseByDate = new Map<string, { sunrise: string, sunset: string }>()
    for (const item of Object.values(data.rise || {})) {
      if (!item?.time) continue
      const key = `${item.time.slice(0, 4)}-${item.time.slice(4, 6)}-${item.time.slice(6, 8)}`
      riseByDate.set(key, { sunrise: item.sunrise || '', sunset: item.sunset || '' })
    }

    const daily: WeatherDaily[] = futureDays.slice(0, 7).map((item) => {
      const date = item.time || ''
      const rise = riseByDate.get(date)
      return {
        date,
        dayWeather: item.day_weather || '',
        dayCode: item.day_weather_code || '',
        nightWeather: item.night_weather || '',
        nightCode: item.night_weather_code || '',
        tempMax: toNumber(item.max_degree) ?? 0,
        tempMin: toNumber(item.min_degree) ?? 0,
        windDir: item.day_wind_direction || '',
        windScale: item.day_wind_power || '',
        aqi: toNumber(item.aqi),
        aqiName: item.aqi_name || '',
        sunrise: rise?.sunrise || '',
        sunset: rise?.sunset || '',
      }
    })

    // 逐小时：保留从当前小时开始的 24 条，避免展示过期小时
    const nowTs = Date.now()
    const hourly: WeatherHourly[] = hourlyRaw
      .map((item) => {
        const d = parseTencentTime(item.update_time)
        return {
          _ts: d ? d.getTime() : 0,
          time: toHourLabel(d),
          temp: toNumber(item.degree) ?? 0,
          weather: item.weather || '',
          code: item.weather_code || '',
          windDir: item.wind_direction || '',
          windScale: item.wind_power || '',
        }
      })
      .filter((h) => h.time && h._ts >= nowTs - 60 * 60 * 1000)
      .slice(0, 24)
      .map(({ _ts: _omit, ...rest }) => rest)

    const indices: WeatherIndex[] = []
    for (const [key, value] of Object.entries(data.index || {})) {
      if (key === 'time' || typeof value === 'string') continue
      const item = value as TencentIndexItem
      if (!item?.name) continue
      indices.push({
        key,
        name: item.name,
        level: item.info || '',
        detail: item.detail || '',
      })
    }

    const alarms: WeatherAlarm[] = (Array.isArray(data.alarm) ? data.alarm : [])
      .map((item) => {
        const title = item.title || (item.type_name ? `${item.type_name}${item.level_name || ''}预警` : '')
        const level = item.level || item.level_name || ''
        const type = item.type || item.type_name || ''
        const text = item.text || item.detail || ''
        return { title, level, type, text }
      })
      .filter((a) => a.title || a.text)

    return {
      city,
      now,
      daily,
      hourly,
      indices,
      alarms,
      tailNumber: data.limit?.tail_number || '',
      updatedAt: Date.now(),
    }
  }
}
