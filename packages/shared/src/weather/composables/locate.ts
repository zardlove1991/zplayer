// packages/shared/src/weather/composables/locate.ts
// IP 自动定位（mobile + desktop 共享）。
// 定位为近似值（各库可能不一致），调用方自行决定是直接应用还是弹窗确认。
import { useHttpClient } from '../../core/http'
import { CITY_LIST, matchCity } from '../data/city-list'
import type { WeatherCity } from '../types'

/** 定位城市：先 myip.ipip.net（HTTPS 文本接口），失败再降级 ip-api.com。
 *  - myip.ipip.net：https，如 "当前 IP：x 来自于：中国 江苏 扬州 联通"
 *  - ip-api.com：免费版仅 HTTP。统一走 shared HttpClient（桌面端由平台网络桥兜底
 *    CORS/明文，P1 Task 5 起 no direct electronAPI in shared），失败静默返回 null。
 */
export async function locateCity(): Promise<WeatherCity | null> {
  // 1) myip.ipip.net
  try {
    const resp = await fetch('https://myip.ipip.net', { signal: AbortSignal.timeout(6000) })
    if (resp.ok) {
      const text = await resp.text()
      const m = text.match(/来自于：中国\s+(\S+)\s+(\S+)/)
      if (m) {
        const hit = matchCity(m[1], m[2]) || matchCity(m[1], m[1])
        if (hit) return hit
      }
    }
  }
  catch { /* 继续降级 */ }

  // 2) ip-api.com（HTTP，免费版 HTTPS 返回 403）——统一 shared HttpClient
  try {
    const response = await useHttpClient().request({
      url: 'http://ip-api.com/json/?lang=zh-CN&fields=status,regionName,city',
      method: 'GET',
      timeout: 6000,
    })
    const statusCode = response.statusCode
    const body = typeof response.data === 'string' ? JSON.parse(response.data) : response.data
    if (statusCode !== 200 || body?.status !== 'success') return null
    const region = String(body.regionName || '')
    const cityName = String(body.city || '')
    let hit = matchCity(region, cityName)
    if (!hit) hit = matchCity(region, region)
    if (!hit) {
      const province = CITY_LIST.find((p) => region.includes(p.name) || p.name.includes(region.replace(/省|市/, '')))
      if (province && province.cities.length) hit = { province: province.name, city: province.cities[0] }
    }
    if (hit) return hit
  }
  catch { /* 定位失败 */ }

  return null
}
