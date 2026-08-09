// packages/shared/src/weather/data/city-list.ts
// 内置城市列表：来源中国天气网（weather.com.cn）list3 接口（34 省级 / 368 城市），
// 仅用于城市选择器与定位匹配，与具体天气数据源解耦。
import cityListRaw from './city-list.json'
import type { WeatherCity } from '../types'

export interface ProvinceCities {
  name: string
  cities: string[]
}

export const CITY_LIST: ProvinceCities[] = cityListRaw as ProvinceCities[]

/** 按省份/城市名精确查找 */
export function findCity(province: string, city: string): WeatherCity | null {
  const p = CITY_LIST.find((item) => item.name === province)
  if (p && p.cities.includes(city)) return { province, city }
  // 允许省份名模糊匹配（如定位返回的 “广东省” vs 列表 “广东”）
  const fuzzyP = CITY_LIST.find((item) => item.name.includes(province) || province.includes(item.name))
  if (fuzzyP && fuzzyP.cities.includes(city)) return { province: fuzzyP.name, city }
  return null
}

/** 宽松匹配（定位反查用）：城市名包含即可，优先精确 */
export function matchCity(provinceName: string, cityName: string): WeatherCity | null {
  if (!cityName) return null
  const exact = findCity(provinceName || '', cityName)
  if (exact) return exact
  for (const p of CITY_LIST) {
    const hit = p.cities.find((c) => c.includes(cityName) || cityName.includes(c))
    if (hit) return { province: p.name, city: hit }
  }
  return null
}
