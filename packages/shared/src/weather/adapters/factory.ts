// packages/shared/src/weather/adapters/factory.ts
// 天气适配器注册中心。懒注册：避免模块顶层 new adapter 时 setPlatformHttp 尚未注入。
import type { IWeatherAdapter } from '../types'
import { TencentWeatherAdapter } from './tencent'

let cached: IWeatherAdapter | null = null

export function getWeatherAdapter(id = 'tencent'): IWeatherAdapter {
  if (!cached)
    cached = new TencentWeatherAdapter()
  if (cached.id !== id)
    throw new Error(`未知天气数据源: ${id}`)
  return cached
}

export interface WeatherProvider {
  id: string
  name: string
}

export function getWeatherProviders(): WeatherProvider[] {
  return [{ id: 'tencent', name: '腾讯天气' }]
}
